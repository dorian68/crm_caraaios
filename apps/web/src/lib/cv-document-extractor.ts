import "server-only";

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export const CV_MAX_BYTES = 8 * 1024 * 1024;
export const CV_MAX_TEXT_CHARS = 50_000;
export const CV_MAX_PAGES = 30;
export const CV_MAX_ZIP_ENTRIES = 500;
export const CV_MAX_UNCOMPRESSED_BYTES = 24 * 1024 * 1024;
export const CV_MAX_COMPRESSION_RATIO = 100;
export const CV_PARSE_TIMEOUT_MS = 8_000;

export type CvDocumentKind = "text" | "rtf" | "pdf" | "docx";
export type CvRedaction = { category: string; start: number; end: number };

export type CvExtractedDocument = {
  text: string;
  /** Sanitized source bytes. Never serialize, log or pass to matching/LLM stages. */
  securedBytes: Uint8Array;
  kind: CvDocumentKind;
  fileName: string | null;
  documentHash: string;
  pageCount: number | null;
  characterCount: number;
  warnings: string[];
  redactions: CvRedaction[];
  security: {
    signatureValidated: true;
    binaryParserIsolation: "process" | "not_applicable";
    malwareScan: "passed" | "not_configured";
    contentDisarm: "passed" | "not_configured" | "not_applicable";
  };
};

export class CvDocumentError extends Error {
  readonly code: "unsupported_type" | "type_mismatch" | "too_large" | "invalid_file" | "encrypted_file" | "decompression_limit" | "security_scan_failed" | "parser_timeout" | "empty" | "too_many_pages" | "extraction_failed" | "unexpected_field" | "ambiguous";

  constructor(code: CvDocumentError["code"], message: string) {
    super(message);
    this.name = "CvDocumentError";
    this.code = code;
  }
}

const runtime = process as unknown as { cwd(): string; execPath: string; env: Record<string, string | undefined> };

function normalizedName(fileName: string | null | undefined) {
  return (fileName ?? "").trim().toLocaleLowerCase("fr");
}

function kindFromName(fileName: string | null | undefined): CvDocumentKind | null {
  const name = normalizedName(fileName);
  if (/\.(txt|md)$/.test(name)) return "text";
  if (/\.rtf$/.test(name)) return "rtf";
  if (/\.pdf$/.test(name)) return "pdf";
  if (/\.docx$/.test(name)) return "docx";
  return null;
}

function kindFromMime(mimeType: string | null | undefined): CvDocumentKind | null {
  const mime = (mimeType ?? "").split(";", 1)[0]?.trim().toLocaleLowerCase();
  if (mime === "text/plain" || mime === "text/markdown") return "text";
  if (mime === "application/rtf" || mime === "text/rtf") return "rtf";
  if (mime === "application/pdf") return "pdf";
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  return null;
}

function resolveKind(fileName: string | null | undefined, mimeType: string | null | undefined) {
  const byName = kindFromName(fileName);
  const byMime = kindFromMime(mimeType);
  const name = normalizedName(fileName);
  const mime = (mimeType ?? "").split(";", 1)[0]?.trim().toLocaleLowerCase();
  if (name && /\.[a-z0-9]{1,8}$/i.test(name) && !byName) throw new CvDocumentError("unsupported_type", "Extension non supportée. Utilisez PDF, DOCX, TXT, MD ou RTF.");
  if (mime && mime !== "application/octet-stream" && !byMime) throw new CvDocumentError("unsupported_type", "Type MIME non supporté.");
  if (byName && byMime && byName !== byMime) throw new CvDocumentError("type_mismatch", "L’extension et le type MIME du fichier ne correspondent pas.");
  const kind = byName ?? byMime;
  if (!kind) throw new CvDocumentError("unsupported_type", "Format non supporté. Utilisez PDF, DOCX, TXT, MD ou RTF.");
  return kind;
}

function isPdf(bytes: Uint8Array) {
  return bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
}

function isZip(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function stripRtf(value: string) {
  return value
    .replace(/\\par[d]?/gi, "\n")
    .replace(/\\'[0-9a-f]{2}/gi, "")
    .replace(/\\[a-z]+-?\d* ?/gi, "")
    .replace(/[{}]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clampText(value: string) {
  return value.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim().slice(0, CV_MAX_TEXT_CHARS);
}

function validateMagic(kind: CvDocumentKind, bytes: Uint8Array) {
  if (kind === "pdf" && !isPdf(bytes)) throw new CvDocumentError("invalid_file", "Le fichier ne semble pas être un PDF valide.");
  if (kind === "docx" && !isZip(bytes)) throw new CvDocumentError("invalid_file", "Le fichier ne semble pas être un DOCX valide.");
  if (kind === "rtf" && !new TextDecoder("ascii").decode(bytes.slice(0, 16)).trimStart().startsWith("{\\rtf")) throw new CvDocumentError("invalid_file", "Le fichier ne semble pas être un RTF valide.");
  if (kind === "text") {
    const sample = bytes.slice(0, Math.min(bytes.length, 4_096));
    const suspicious = [...sample].filter((value) => value === 0 || (value < 9 || (value > 13 && value < 32))).length;
    if (sample.length > 0 && suspicious / sample.length > 0.02) throw new CvDocumentError("invalid_file", "Le fichier texte contient des données binaires inattendues.");
  }
}

function inspectDocxArchive(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocd = 22;
  let eocd = -1;
  for (let index = bytes.length - minEocd; index >= Math.max(0, bytes.length - 65_557); index -= 1) {
    if (view.getUint32(index, true) === 0x06054b50) { eocd = index; break; }
  }
  if (eocd < 0 || eocd + minEocd > bytes.length) throw new CvDocumentError("invalid_file", "Le conteneur DOCX est incomplet.");
  const disk = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const entries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || centralDisk !== 0 || entries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) throw new CvDocumentError("invalid_file", "Les archives DOCX multi-volumes ou ZIP64 ne sont pas acceptées.");
  if (entries === 0 || entries > CV_MAX_ZIP_ENTRIES || centralSize > 2 * 1024 * 1024) throw new CvDocumentError("decompression_limit", "Le DOCX contient trop d’éléments compressés.");
  if (centralOffset + centralSize > eocd || centralOffset < 0) throw new CvDocumentError("invalid_file", "L’index du DOCX est incohérent.");
  let cursor = centralOffset;
  let totalCompressed = 0;
  let totalUncompressed = 0;
  let hasContentTypes = false;
  let hasDocument = false;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  for (let entry = 0; entry < entries; entry += 1) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50) throw new CvDocumentError("invalid_file", "L’index central du DOCX est invalide.");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressed = view.getUint32(cursor + 20, true);
    const uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    if ((flags & 0x1) !== 0) throw new CvDocumentError("encrypted_file", "Les DOCX chiffrés ou protégés ne sont pas acceptés.");
    if (![0, 8].includes(method)) throw new CvDocumentError("invalid_file", "Le DOCX utilise une compression non autorisée.");
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > eocd) throw new CvDocumentError("invalid_file", "Une entrée du DOCX dépasse les limites du fichier.");
    const name = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength)).replace(/\\/g, "/");
    if (name.startsWith("/") || /^[a-z]:/i.test(name) || name.split("/").includes("..")) throw new CvDocumentError("invalid_file", "Le DOCX contient un chemin d’archive dangereux.");
    hasContentTypes ||= name === "[Content_Types].xml";
    hasDocument ||= name === "word/document.xml";
    totalCompressed += compressed;
    totalUncompressed += uncompressed;
    if (uncompressed > 12 * 1024 * 1024 || totalUncompressed > CV_MAX_UNCOMPRESSED_BYTES) throw new CvDocumentError("decompression_limit", "Le contenu décompressé du DOCX dépasse la limite autorisée.");
    cursor = next;
  }
  if (!hasContentTypes || !hasDocument) throw new CvDocumentError("invalid_file", "L’archive ne contient pas la structure minimale d’un DOCX.");
  if (totalUncompressed > 0 && (totalCompressed === 0 || totalUncompressed / totalCompressed > CV_MAX_COMPRESSION_RATIO)) throw new CvDocumentError("decompression_limit", "Le ratio de compression du DOCX est anormal.");
}

function builtInMalwareCheck(bytes: Uint8Array) {
  const sample = new TextDecoder("latin1").decode(bytes);
  if (sample.includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")) throw new CvDocumentError("security_scan_failed", "Le fichier a été refusé par le contrôle de sécurité.");
}

function validateHookUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new CvDocumentError("security_scan_failed", "URL de contrôle de sécurité invalide."); }
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new CvDocumentError("security_scan_failed", "Le contrôle de sécurité doit utiliser HTTPS.");
  const allowlist = (runtime.env.CV_SECURITY_ALLOWED_HOSTS ?? "").split(",").map((item) => item.trim().toLocaleLowerCase()).filter(Boolean);
  if (!local && !allowlist.includes(url.hostname.toLocaleLowerCase())) throw new CvDocumentError("security_scan_failed", "L’hôte du contrôle de sécurité n’est pas autorisé.");
  if (url.username || url.password) throw new CvDocumentError("security_scan_failed", "Les identifiants ne doivent pas être placés dans l’URL du contrôle.");
  return url;
}

async function invokeSecurityHook(urlValue: string, bytes: Uint8Array, kind: CvDocumentKind, capability: "malware" | "cdr") {
  const url = validateHookUrl(urlValue);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-GUAD-CV-Kind": kind,
        "X-GUAD-Capability": capability,
        "X-Content-SHA256": createHash("sha256").update(bytes).digest("hex")
      },
      body: Buffer.from(bytes)
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > 12 * 1024 * 1024) throw new Error("response too large");
    const payload = JSON.parse(await response.text()) as { status?: string; sanitizedBase64?: string };
    if (payload.status === "malicious" || payload.status === "rejected") throw new CvDocumentError("security_scan_failed", "Le fichier a été refusé par le contrôle de sécurité.");
    if (!['clean', 'sanitized'].includes(payload.status ?? "")) throw new Error("invalid scanner response");
    if (payload.status === "sanitized") {
      if (!payload.sanitizedBase64) throw new Error("missing sanitized content");
      const sanitized = new Uint8Array(Buffer.from(payload.sanitizedBase64, "base64"));
      if (sanitized.byteLength === 0 || sanitized.byteLength > CV_MAX_BYTES) throw new Error("invalid sanitized size");
      return sanitized;
    }
    return bytes;
  } catch (error) {
    if (error instanceof CvDocumentError) throw error;
    throw new CvDocumentError("security_scan_failed", "Le contrôle de sécurité du CV est indisponible.");
  } finally {
    clearTimeout(timeout);
  }
}

async function applySecurityHooks(bytes: Uint8Array, kind: CvDocumentKind) {
  builtInMalwareCheck(bytes);
  const required = runtime.env.CV_SECURITY_HOOKS_REQUIRED === "true";
  const malwareUrl = runtime.env.CV_MALWARE_SCAN_URL?.trim();
  const cdrUrl = runtime.env.CV_CDR_URL?.trim();
  if (required && !malwareUrl) throw new CvDocumentError("security_scan_failed", "Le contrôle antimalware obligatoire n’est pas configuré.");
  if (required && (kind === "pdf" || kind === "docx") && !cdrUrl) throw new CvDocumentError("security_scan_failed", "Le service de désarmement obligatoire n’est pas configuré.");
  let secured = malwareUrl ? await invokeSecurityHook(malwareUrl, bytes, kind, "malware") : bytes;
  if (cdrUrl && (kind === "pdf" || kind === "docx")) secured = await invokeSecurityHook(cdrUrl, secured, kind, "cdr");
  return { bytes: secured, malwareScan: malwareUrl ? "passed" as const : "not_configured" as const, contentDisarm: kind === "pdf" || kind === "docx" ? (cdrUrl ? "passed" as const : "not_configured" as const) : "not_applicable" as const };
}

function parserWorkerPath() {
  const candidates = [resolve(runtime.cwd(), "scripts", "cv-parser-worker.mjs"), resolve(runtime.cwd(), "apps", "web", "scripts", "cv-parser-worker.mjs")];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

async function extractBinaryInSandbox(kind: "pdf" | "docx", bytes: Uint8Array) {
  const workerPath = parserWorkerPath();
  if (!workerPath) throw new CvDocumentError("extraction_failed", "Le parseur isolé de CV est indisponible.");
  return new Promise<{ text: string; pageCount: number | null; warnings: string[] }>((resolvePromise, reject) => {
    const child = spawn(runtime.execPath, ["--max-old-space-size=160", workerPath], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
      env: { NODE_ENV: "production" }
    });
    let settled = false;
    let output = "";
    const finish = (error?: CvDocumentError, value?: { text: string; pageCount: number | null; warnings: string[] }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolvePromise(value as { text: string; pageCount: number | null; warnings: string[] });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new CvDocumentError("parser_timeout", "L’analyse du document a dépassé le délai autorisé."));
    }, CV_PARSE_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.length > 250_000) {
        child.kill();
        finish(new CvDocumentError("extraction_failed", "Le parseur a produit une sortie anormale."));
      }
    });
    child.on("error", () => finish(new CvDocumentError("extraction_failed", "Le parseur isolé n’a pas pu démarrer.")));
    child.on("close", (code) => {
      if (settled) return;
      if (code !== 0) return finish(new CvDocumentError("extraction_failed", kind === "pdf" ? "Le texte du PDF n’a pas pu être extrait." : "Le texte du DOCX n’a pas pu être extrait."));
      try {
        const result = JSON.parse(output) as { ok?: boolean; text?: string; pageCount?: number | null; warnings?: string[]; errorCode?: string; failureStage?: string };
        if (result.errorCode === "too_many_pages") return finish(new CvDocumentError("too_many_pages", `Le PDF dépasse la limite de ${CV_MAX_PAGES} pages.`));
        if (!result.ok || typeof result.text !== "string") return finish(new CvDocumentError("extraction_failed", `${kind === "pdf" ? "Le texte du PDF" : "Le texte du DOCX"} n’a pas pu être extrait${result.failureStage ? ` (étape ${result.failureStage})` : ""}.`));
        finish(undefined, { text: result.text, pageCount: typeof result.pageCount === "number" ? result.pageCount : null, warnings: Array.isArray(result.warnings) ? result.warnings.filter((item): item is string => typeof item === "string").slice(0, 5) : [] });
      } catch {
        finish(new CvDocumentError("extraction_failed", "La réponse du parseur isolé est invalide."));
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify({ kind, bytesBase64: Buffer.from(bytes).toString("base64"), maxPages: CV_MAX_PAGES, maxTextChars: CV_MAX_TEXT_CHARS + 5_000 }));
  });
}

function findRedactions(text: string) {
  const matches: CvRedaction[] = [];
  const add = (category: string, pattern: RegExp) => {
    for (const match of text.matchAll(pattern)) if (typeof match.index === "number") matches.push({ category, start: match.index, end: match.index + match[0].length });
  };
  add("email", /[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g);
  add("phone", /(?:\+33|0)[ .-]?(?:\d[ .-]?){9,}/g);
  add("date_of_birth", /(?:date de naissance|né(?:e)? le|naissance)\s*[:\-]?\s*[^\n,;]{2,40}/gi);
  add("age", /(?:âge|age|âgé(?:e)? de)\s*[:\-]?\s*\d{1,3}\s*ans?/gi);
  add("place_of_birth", /(?:lieu de naissance|né(?:e)? à)\s*[:\-]?\s*[^\n,;]{2,60}/gi);
  add("nationality", /(?:nationalité|nationality)\s*[:\-]?\s*[^\n,;]{2,60}/gi);
  add("family_status", /(?:situation familiale|état civil|marié(?:e)?|célibataire|nombre d’enfants?|enfants? à charge)[^\n.;]{0,60}/gi);
  add("health", /(?:handicap|invalidité|état de santé|maladie)[^\n.;]{0,80}/gi);
  add("religion", /(?:religion|confession)\s*[:\-]?\s*[^\n,;]{2,60}/gi);
  add("exact_address", /^(?:adresse\s*[:\-]?\s*)?\d{1,4}(?:\s*,)?\s+(?:rue|avenue|av\.?|boulevard|bd\.?|chemin|impasse|route|lotissement|résidence)\b[^\n]{2,120}$/gim);
  add("exact_address", /\b\d{5}\s+[A-ZÀ-ÖØ-Ý][A-Za-zÀ-ÿ' -]{2,60}\b/g);
  const firstLines = [...text.matchAll(/^([^\n]{2,100})$/gm)].slice(0, 5);
  for (const line of firstLines) {
    const value = line[1]?.trim() ?? "";
    const words = value.split(/\s+/);
    if (words.length >= 2 && words.length <= 5 && words.every((word) => /^[A-ZÀ-ÖØ-Ý][A-Za-zÀ-ÿ'’-]+$/.test(word)) && !/(curriculum|vitae|cv|profil|résumé|resume)/i.test(value) && typeof line.index === "number") {
      const start = line.index + (line[0]?.indexOf(value) ?? 0);
      matches.push({ category: "name", start, end: start + value.length });
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      add("name", new RegExp(escaped, "gi"));
      break;
    }
  }
  return matches.sort((a, b) => a.start - b.start || b.end - a.end).filter((item, index, all) => !all.slice(0, index).some((previous) => previous.start <= item.start && previous.end >= item.end));
}

export function minimizeCvText(value: string) {
  const text = clampText(value);
  const redactions = findRedactions(text);
  // Regex offsets and CandidateClaim source spans use UTF-16 code-unit indices.
  // split("") preserves that coordinate system while keeping every newline and byte-range length stable.
  const characters = text.split("");
  for (const redaction of redactions) for (let index = redaction.start; index < redaction.end; index += 1) if (characters[index] !== "\n") characters[index] = " ";
  return { text: characters.join(""), redactions };
}

export async function extractCvDocument(input: { bytes: Uint8Array; fileName?: string | null; mimeType?: string | null }): Promise<CvExtractedDocument> {
  if (input.bytes.byteLength === 0) throw new CvDocumentError("empty", "Le fichier est vide.");
  if (input.bytes.byteLength > CV_MAX_BYTES) throw new CvDocumentError("too_large", `Le fichier dépasse la limite de ${Math.round(CV_MAX_BYTES / 1024 / 1024)} Mo.`);
  const kind = resolveKind(input.fileName, input.mimeType);
  validateMagic(kind, input.bytes);
  if (kind === "docx") inspectDocxArchive(input.bytes);
  const documentHash = createHash("sha256").update(input.bytes).digest("hex");
  const secured = await applySecurityHooks(input.bytes, kind);
  validateMagic(kind, secured.bytes);
  if (kind === "docx") inspectDocxArchive(secured.bytes);

  let text = "";
  let pageCount: number | null = null;
  let warnings: string[] = [];
  if (kind === "text") text = new TextDecoder("utf-8", { fatal: false }).decode(secured.bytes);
  else if (kind === "rtf") text = stripRtf(new TextDecoder("utf-8", { fatal: false }).decode(secured.bytes));
  else ({ text, pageCount, warnings } = await extractBinaryInSandbox(kind, secured.bytes));

  const minimized = minimizeCvText(text);
  if (!minimized.text.trim() || minimized.text.trim().length < 40) throw new CvDocumentError("empty", "Le document ne contient pas assez de texte exploitable après minimisation.");
  if (secured.malwareScan === "not_configured") warnings.push("Contrôle antimalware externe non configuré pour cet environnement.");
  if (secured.contentDisarm === "not_configured") warnings.push("Désarmement de contenu externe non configuré pour cet environnement.");
  return {
    text: minimized.text,
    securedBytes: new Uint8Array(secured.bytes),
    kind,
    fileName: input.fileName ?? null,
    documentHash,
    pageCount,
    characterCount: minimized.text.length,
    warnings: [...new Set(warnings)].slice(0, 8),
    redactions: minimized.redactions,
    security: { signatureValidated: true, binaryParserIsolation: kind === "pdf" || kind === "docx" ? "process" : "not_applicable", malwareScan: secured.malwareScan, contentDisarm: secured.contentDisarm }
  };
}

export async function extractCvFormData(formData: FormData) {
  const unexpected = [...new Set([...formData.keys()].filter((key) => key !== "text" && key !== "file"))];
  if (unexpected.length) throw new CvDocumentError("unexpected_field", `Champ d’import non autorisé : ${unexpected[0]}`);
  if (formData.getAll("text").length > 1 || formData.getAll("file").length > 1) throw new CvDocumentError("ambiguous", "Un seul document peut être importé par requête.");
  const text = typeof formData.get("text") === "string" ? String(formData.get("text")) : "";
  const file = formData.get("file");
  if (file instanceof File && file.size > 0 && text.trim()) throw new CvDocumentError("ambiguous", "Choisissez soit un fichier, soit un CV collé, pas les deux.");
  if (file instanceof File && file.size > 0) {
    return extractCvDocument({ bytes: new Uint8Array(await file.arrayBuffer()), fileName: file.name, mimeType: file.type });
  }
  if (text.trim()) return extractCvDocument({ bytes: new TextEncoder().encode(text), fileName: "cv.txt", mimeType: "text/plain" });
  throw new CvDocumentError("empty", "Ajoutez un fichier ou collez le texte du CV.");
}
