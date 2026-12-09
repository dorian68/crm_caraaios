import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { attachWorkspaceCookie } from "@/lib/workspace-http";
import type { EmploymentErrorCode } from "@/lib/guad-employment-contracts";
import { consumeEmploymentRateLimit, getIdempotentResponse, saveIdempotentResponse, type EmploymentContext } from "@/lib/guad-employment-repository";
import { resolveEmploymentContext } from "@/lib/guad-employment-auth";
import { employmentRequestFingerprint } from "@/lib/guad-employment-security";

export function employmentRequestContext(request: NextRequest): { ok: true; context: EmploymentContext } | { ok: false; response: NextResponse } {
  const resolution = resolveEmploymentContext(request);
  if (resolution.ok) return resolution;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  });
  if (resolution.status === 401) headers.set("WWW-Authenticate", 'Bearer realm="guad-employment", error="invalid_token"');
  return {
    ok: false,
    response: NextResponse.json({ error: { code: resolution.code, message: resolution.message, details: null } }, { status: resolution.status, headers })
  };
}

export function employmentJson(context: EmploymentContext, body: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "private, no-store");
  if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
  return attachWorkspaceCookie(NextResponse.json(body, { ...init, headers }), { workspaceId: context.workspaceId, token: context.workspaceToken, isNew: context.isNew });
}

export function employmentBinary(context: EmploymentContext, body: Uint8Array, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has("Cache-Control")) headers.set("Cache-Control", "private, no-store");
  if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
  if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "no-referrer");
  const payload = Buffer.from(body);
  return attachWorkspaceCookie(new NextResponse(payload, { ...init, headers }), { workspaceId: context.workspaceId, token: context.workspaceToken, isNew: context.isNew });
}

export function employmentError(context: EmploymentContext, code: EmploymentErrorCode, message: string, status = 400, details?: unknown, headers?: HeadersInit) {
  return employmentJson(context, { error: { code, message, details: details ?? null } }, { status, headers });
}

export function zodError(context: EmploymentContext, error: unknown) {
  if (error instanceof z.ZodError) return employmentError(context, "DOCUMENT_INVALID", error.issues[0]?.message ?? "Payload invalide", 422);
  return null;
}

export function parseIdempotency(request: Request) {
  const value = request.headers.get("idempotency-key")?.trim();
  return value && value.length <= 180 && /^[A-Za-z0-9._:-]+$/.test(value) ? value : null;
}

function writePolicyViolation(request: Request) {
  const fetchSite = request.headers.get("sec-fetch-site")?.toLocaleLowerCase("en-US");
  if (fetchSite === "cross-site") return "Les écritures cross-site sont refusées.";
  const origin = request.headers.get("origin");
  if (!origin) return null;
  try {
    const originUrl = new URL(origin);
    const allowedOrigins = ((process as unknown as { env: Record<string, string | undefined> }).env.EMPLOYMENT_ALLOWED_ORIGINS ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    if (allowedOrigins.length) {
      if (!allowedOrigins.includes(originUrl.origin)) return "L’origine de la requête ne correspond pas à GUAD.";
    } else {
      const requestHost = request.headers.get("host")?.toLocaleLowerCase("en-US") ?? new URL(request.url).host.toLocaleLowerCase("en-US");
      if (originUrl.host.toLocaleLowerCase("en-US") !== requestHost) return "L’origine de la requête ne correspond pas à GUAD.";
      const forwardedProtocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLocaleLowerCase("en-US");
      if (forwardedProtocol && `${forwardedProtocol}:` !== originUrl.protocol) return "Le protocole de l’origine ne correspond pas à GUAD.";
    }
  } catch {
    return "L’origine de la requête est invalide.";
  }
  return null;
}

function operationRateLimit(operation: string) {
  if (operation === "profile.import") return { limit: 12, windowMs: 60_000 };
  if (operation.startsWith("artifact.generate") || operation === "run.create") return { limit: 20, windowMs: 60_000 };
  return { limit: 60, windowMs: 60_000 };
}

export async function replayIdempotent(context: EmploymentContext, request: Request, operation: string) {
  const violation = writePolicyViolation(request);
  if (violation) return { key: null, fingerprint: null, response: employmentError(context, "REQUEST_POLICY_VIOLATION", violation, 403) };
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  const maximumBytes = operation === "profile.import" ? 12 * 1024 * 1024 : 1024 * 1024;
  if (Number.isFinite(contentLength) && contentLength > maximumBytes) return { key: null, fingerprint: null, response: employmentError(context, "DOCUMENT_INVALID", "Payload trop volumineux", 413, { maximumBytes }) };
  const key = parseIdempotency(request);
  let fingerprint: string;
  try { fingerprint = await employmentRequestFingerprint(request); }
  catch { return { key, fingerprint: null, response: employmentError(context, "DOCUMENT_INVALID", "Payload impossible à normaliser", 422) }; }
  if (key) {
    const replay = await getIdempotentResponse(context, operation, key, fingerprint);
    if (replay?.conflict) return { key, fingerprint, response: employmentError(context, "IDEMPOTENCY_CONFLICT", "Cette Idempotency-Key a déjà été utilisée avec un autre payload", 409) };
    if (replay?.body) return { key, fingerprint, response: employmentJson(context, { ...replay.body, replayed: true }, { status: replay.status }) };
  }
  const policy = operationRateLimit(operation);
  const rate = await consumeEmploymentRateLimit(context, operation, policy.limit, policy.windowMs);
  if (!rate.allowed) return { key, fingerprint, response: employmentError(context, "RATE_LIMITED", "Trop de requêtes pour cette opération", 429, { limit: rate.limit, resetAt: rate.resetAt }, { "Retry-After": String(rate.retryAfterSeconds), "X-RateLimit-Limit": String(rate.limit), "X-RateLimit-Remaining": String(rate.remaining), "X-RateLimit-Reset": rate.resetAt }) };
  return { key, fingerprint, response: null };
}

export async function rememberIdempotent(context: EmploymentContext, operation: string, key: string | null, body: Record<string, unknown>, status: number, fingerprint: string | null) {
  if (key && fingerprint) await saveIdempotentResponse(context, operation, key, fingerprint, body, status);
  return employmentJson(context, body, { status });
}
