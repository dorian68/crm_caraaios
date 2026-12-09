import "server-only";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const MAX_BYTES = 2 * 1024 * 1024;
const TOTAL_TIMEOUT_MS = 8_000;
const NATIVE_TIMEOUT_MS = 2_000;
const ENDPOINTS = new Map([
  ["recherche-entreprises.api.gouv.fr", "/search"],
  ["data.economie.gouv.fr", "/api/explore/v2.1/catalog/datasets/decp-2022-marches-valides/records"]
]);
type PythonRequest = { url: string; timeoutMs: number; maxBytes: number };
type PythonResponse = { status: number; headers: Record<string, string>; bodyBase64: string };
type Dependencies = { nativeFetch?: typeof fetch; pythonRunner?: (request: PythonRequest, signal: AbortSignal) => Promise<PythonResponse>; nativeTimeoutMs?: number; totalTimeoutMs?: number };

class OfficialDataPolicyError extends Error {}
function abortError() { return new DOMException("Lecture annulée", "AbortError"); }
function validate(input: RequestInfo | URL, init?: RequestInit) {
  const request = typeof Request !== "undefined" && input instanceof Request ? input : null;
  const url = new URL(request ? request.url : String(input));
  if (url.protocol !== "https:" || url.username || url.password || url.hash || (url.port && url.port !== "443")
    || ENDPOINTS.get(url.hostname) !== url.pathname || url.href.length > 16_000) throw new OfficialDataPolicyError("Adresse de données publiques non autorisée");
  if ((init?.method ?? request?.method ?? "GET").toUpperCase() !== "GET" || init?.body != null || request?.body != null) throw new OfficialDataPolicyError("Lecture GET uniquement");
  return { url, signal: init?.signal ?? request?.signal };
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw abortError();
  return new Promise<T>((resolvePromise, reject) => {
    const aborted = () => reject(abortError());
    signal.addEventListener("abort", aborted, { once: true });
    promise.then(resolvePromise, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

async function nativeBody(response: Response): Promise<Response> {
  if (response.redirected) throw new OfficialDataPolicyError("Redirection de données publiques refusée");
  if (Number(response.headers.get("content-length")) > MAX_BYTES) { await response.body?.cancel(); throw new OfficialDataPolicyError("Réponse publique trop volumineuse"); }
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) {
    try {
      for (;;) {
        const item = await reader.read(); if (item.done) break;
        length += item.value.byteLength;
        if (length > MAX_BYTES) { await reader.cancel(); throw new OfficialDataPolicyError("Réponse publique trop volumineuse"); }
        chunks.push(item.value);
      }
    } finally { reader.releaseLock(); }
  }
  const bytes = new Uint8Array(length); let position = 0;
  for (const chunk of chunks) { bytes.set(chunk, position); position += chunk.byteLength; }
  const headers = new Headers();
  for (const name of ["content-type", "retry-after"]) { const value = response.headers.get(name); if (value) headers.set(name, value); }
  headers.set("Cache-Control", "no-store");
  headers.set("X-Guad-Public-Data-Transport", "native");
  return new Response([204, 205, 304].includes(response.status) ? null : bytes, { status: response.status, statusText: response.statusText, headers });
}

function pythonScript() {
  const candidates = [resolve(process.cwd(), "scripts/fetch_public_data.py"), resolve(process.cwd(), "../../scripts/fetch_public_data.py")];
  const script = candidates.find(existsSync);
  if (!script) throw new Error("Le lecteur Python des données officielles est indisponible");
  return script;
}

function runPython(request: PythonRequest, signal: AbortSignal): Promise<PythonResponse> {
  return new Promise((resolvePromise, reject) => {
    const allowed = new Set(["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "SSL_CERT_FILE", "SSL_CERT_DIR"]);
    const environment: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toUpperCase()))), NODE_ENV: process.env.NODE_ENV ?? "production" };
    const child = execFile(process.env.PUBLIC_DATA_PYTHON_EXECUTABLE ?? "python", ["-I", "-X", "utf8", pythonScript()], {
      encoding: "utf8", windowsHide: true, timeout: Math.max(1, Math.floor(request.timeoutMs)), signal, maxBuffer: 3 * 1024 * 1024, env: environment
    }, (error, stdout) => {
      if (error) { reject(signal.aborted ? abortError() : new Error("La lecture des données officielles est indisponible")); return; }
      try { resolvePromise(JSON.parse(stdout) as PythonResponse); } catch { reject(new Error("Réponse du lecteur officiel invalide")); }
    });
    child.stdin?.on("error", () => { /* The process callback reports a failed/aborted child without exposing its input. */ });
    child.stdin?.end(JSON.stringify(request));
  });
}

function pythonResponse(envelope: PythonResponse): Response {
  if (!envelope || !Number.isInteger(envelope.status) || envelope.status < 200 || envelope.status > 599 || typeof envelope.bodyBase64 !== "string"
    || envelope.bodyBase64.length > Math.ceil(MAX_BYTES / 3) * 4 || envelope.bodyBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(envelope.bodyBase64)) throw new Error("Réponse du lecteur officiel invalide");
  const body = Buffer.from(envelope.bodyBase64, "base64");
  if (body.byteLength > MAX_BYTES) throw new OfficialDataPolicyError("Réponse publique trop volumineuse");
  const headers = new Headers({ "Cache-Control": "no-store", "X-Guad-Public-Data-Transport": "python" });
  for (const name of ["content-type", "retry-after"]) {
    const value = envelope.headers?.[name]; if (typeof value === "string" && value.length <= 500 && !/[\r\n]/.test(value)) headers.set(name, value);
  }
  return new Response([204, 205, 304].includes(envelope.status) ? null : body, { status: envelope.status, headers });
}

/** Public GET only. Native networking gets 2 s; the isolated Python reader receives the remainder of the same 8-second budget. */
export function createOfficialPublicDataFetcher(dependencies: Dependencies = {}): typeof fetch {
  return async (input, init) => {
    const { url, signal: callerSignal } = validate(input, init);
    if (callerSignal?.aborted) throw abortError();
    const totalMs = Math.max(1, Math.min(TOTAL_TIMEOUT_MS, dependencies.totalTimeoutMs ?? TOTAL_TIMEOUT_MS));
    const started = performance.now(), totalController = new AbortController(), nativeController = new AbortController();
    const totalTimer = setTimeout(() => totalController.abort(), totalMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, totalController.signal]) : totalController.signal;
    const nativeSignal = AbortSignal.any([signal, nativeController.signal]);
    const nativeTimer = setTimeout(() => nativeController.abort(), Math.min(totalMs, NATIVE_TIMEOUT_MS, dependencies.nativeTimeoutMs ?? NATIVE_TIMEOUT_MS));
    try {
      try {
        const response = await abortable((dependencies.nativeFetch ?? fetch)(url, { method: "GET", cache: "no-store", redirect: "error", signal: nativeSignal,
          headers: { Accept: "application/json", "User-Agent": "Guadeloupe-Entreprises-PublicData/1.0" } }).then(nativeBody), nativeSignal);
        return response;
      } catch (error) {
        if (error instanceof OfficialDataPolicyError) throw error;
        if (signal.aborted) throw abortError();
      } finally { clearTimeout(nativeTimer); nativeController.abort(); }
      const remaining = Math.floor(totalMs - (performance.now() - started));
      if (remaining <= 0 || signal.aborted) throw abortError();
      const envelope = await abortable((dependencies.pythonRunner ?? runPython)({ url: url.href, timeoutMs: remaining, maxBytes: MAX_BYTES }, signal), signal);
      return pythonResponse(envelope);
    } finally { clearTimeout(nativeTimer); clearTimeout(totalTimer); }
  };
}

export const fetchOfficialPublicData: typeof fetch = createOfficialPublicDataFetcher();
