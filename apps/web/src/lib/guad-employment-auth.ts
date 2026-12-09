import "server-only";

import { createPublicKey, timingSafeEqual, verify as verifySignature, type JsonWebKey, type KeyObject } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { NextRequest } from "next/server";
import { getWorkspaceContext } from "@/lib/workspace-http";

export const EMPLOYMENT_IDENTITY_COOKIE = "guad_employment_identity";

export type EmploymentAuthMode = "anonymous_workspace" | "signed_assertion";

export type EmploymentContext = {
  tenantId: string;
  workspaceId: string;
  userId: string;
  workspaceToken: string;
  isAnonymous: boolean;
  isNew: boolean;
  authMethod: "anonymous_workspace" | "signed_assertion";
  sessionId: string | null;
  roles: string[];
  scopes: string[];
};

export type EmploymentIdentity = {
  tenantId: string;
  workspaceId: string;
  userId: string;
  sessionId: string;
  issuer: string;
  audience: string[];
  issuedAt: number;
  expiresAt: number;
  roles: string[];
  scopes: string[];
  keyId: string;
};

export type EmploymentContextFailure = {
  ok: false;
  code: "AUTHENTICATION_REQUIRED" | "IDENTITY_ASSERTION_INVALID" | "IDENTITY_PROVIDER_UNAVAILABLE";
  status: 401 | 503;
  message: string;
};

export type EmploymentContextResolution = { ok: true; context: EmploymentContext } | EmploymentContextFailure;

type AuthEnvironment = Record<string, string | undefined>;
type VerificationKey = { algorithm: "RS256" | "EdDSA"; key: KeyObject };
type VerifierConfig = {
  issuer: string;
  audience: string;
  maximumLifetimeSeconds: number;
  clockSkewSeconds: number;
  keys: Map<string, VerificationKey>;
};

const runtimeEnv = (process as unknown as { env: AuthEnvironment }).env;
const SAFE_SCOPE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,159}$/;
const SAFE_LIST_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const MAX_ASSERTION_BYTES = 8 * 1024;
const MAX_JWKS_BYTES = 128 * 1024;

export class EmploymentIdentityError extends Error {
  constructor(public readonly reason: string) {
    super("Employment identity assertion rejected");
    this.name = "EmploymentIdentityError";
  }
}

class EmploymentIdentityConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmploymentIdentityConfigurationError";
  }
}

function boundedInteger(value: string | undefined, fallback: number, minimum: number, maximum: number, label: string) {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) throw new EmploymentIdentityConfigurationError(`${label} is outside its allowed range`);
  return parsed;
}

export function employmentAuthMode(environment: AuthEnvironment = runtimeEnv): EmploymentAuthMode {
  const value = environment.EMPLOYMENT_AUTH_MODE?.trim() || "anonymous_workspace";
  if (value !== "anonymous_workspace" && value !== "signed_assertion") throw new EmploymentIdentityConfigurationError("EMPLOYMENT_AUTH_MODE is invalid");
  return value;
}

function parseJwks(environment: AuthEnvironment) {
  const inline = environment.EMPLOYMENT_IDENTITY_JWKS_JSON?.trim();
  const path = environment.EMPLOYMENT_IDENTITY_JWKS_PATH?.trim();
  if (inline && path) throw new EmploymentIdentityConfigurationError("Configure one JWKS source, not two");
  let serialized: string;
  if (path) {
    const stats = statSync(path);
    if (!stats.isFile() || stats.size < 2 || stats.size > MAX_JWKS_BYTES) throw new EmploymentIdentityConfigurationError("The JWKS file is invalid or too large");
    serialized = readFileSync(path, "utf8");
  } else if (inline && Buffer.byteLength(inline, "utf8") <= MAX_JWKS_BYTES) {
    serialized = inline;
  } else {
    throw new EmploymentIdentityConfigurationError("A bounded JWKS snapshot is required");
  }

  let parsed: unknown;
  try { parsed = JSON.parse(serialized); }
  catch { throw new EmploymentIdentityConfigurationError("The JWKS snapshot is not valid JSON"); }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { keys?: unknown }).keys)) throw new EmploymentIdentityConfigurationError("The JWKS snapshot has no keys array");
  const rawKeys = (parsed as { keys: unknown[] }).keys;
  if (rawKeys.length < 1 || rawKeys.length > 8) throw new EmploymentIdentityConfigurationError("The JWKS snapshot must contain between one and eight keys");

  const keys = new Map<string, VerificationKey>();
  for (const raw of rawKeys) {
    if (!raw || typeof raw !== "object") throw new EmploymentIdentityConfigurationError("A JWKS key is invalid");
    const jwk = raw as Record<string, unknown>;
    const kid = typeof jwk.kid === "string" ? jwk.kid : "";
    const alg = jwk.alg;
    if (!SAFE_LIST_VALUE.test(kid) || keys.has(kid)) throw new EmploymentIdentityConfigurationError("Every JWKS key requires a unique safe kid");
    if (jwk.use !== undefined && jwk.use !== "sig") throw new EmploymentIdentityConfigurationError("Only signature keys are accepted");
    if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes("verify")) throw new EmploymentIdentityConfigurationError("A JWKS key cannot verify signatures");
    if (alg !== "RS256" && alg !== "EdDSA") throw new EmploymentIdentityConfigurationError("Only RS256 and EdDSA identity keys are accepted");
    if ((alg === "RS256" && jwk.kty !== "RSA") || (alg === "EdDSA" && (jwk.kty !== "OKP" || jwk.crv !== "Ed25519"))) throw new EmploymentIdentityConfigurationError("The JWKS key type does not match its algorithm");
    try { keys.set(kid, { algorithm: alg, key: createPublicKey({ key: jwk as JsonWebKey, format: "jwk" }) }); }
    catch { throw new EmploymentIdentityConfigurationError("A JWKS public key cannot be imported"); }
  }
  return keys;
}

function verifierConfig(environment: AuthEnvironment): VerifierConfig {
  const issuer = environment.EMPLOYMENT_IDENTITY_ISSUER?.trim() ?? "";
  const audience = environment.EMPLOYMENT_IDENTITY_AUDIENCE?.trim() ?? "";
  if (!issuer || issuer.length > 300) throw new EmploymentIdentityConfigurationError("EMPLOYMENT_IDENTITY_ISSUER is required");
  if (!SAFE_SCOPE_ID.test(audience)) throw new EmploymentIdentityConfigurationError("EMPLOYMENT_IDENTITY_AUDIENCE is invalid");
  return {
    issuer,
    audience,
    maximumLifetimeSeconds: boundedInteger(environment.EMPLOYMENT_IDENTITY_MAX_TTL_SECONDS, 300, 30, 900, "EMPLOYMENT_IDENTITY_MAX_TTL_SECONDS"),
    clockSkewSeconds: boundedInteger(environment.EMPLOYMENT_IDENTITY_CLOCK_SKEW_SECONDS, 30, 0, 120, "EMPLOYMENT_IDENTITY_CLOCK_SKEW_SECONDS"),
    keys: parseJwks(environment)
  };
}

function parseSegment(segment: string, label: string) {
  if (!segment || !BASE64URL.test(segment)) throw new EmploymentIdentityError(`${label}_encoding`);
  try {
    const value = JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new EmploymentIdentityError(`${label}_shape`);
    return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof EmploymentIdentityError) throw error;
    throw new EmploymentIdentityError(`${label}_json`);
  }
}

function safeIdentifier(value: unknown, label: string) {
  if (typeof value !== "string" || !SAFE_SCOPE_ID.test(value)) throw new EmploymentIdentityError(label);
  return value;
}

function safeList(value: unknown, label: string, maximum: number) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > maximum || value.some((item) => typeof item !== "string" || !SAFE_LIST_VALUE.test(item))) throw new EmploymentIdentityError(label);
  return [...new Set(value as string[])];
}

function scopesFromClaims(payload: Record<string, unknown>) {
  if (payload.scope !== undefined && payload.scp !== undefined) throw new EmploymentIdentityError("scope_ambiguous");
  if (typeof payload.scope === "string") return safeList(payload.scope.split(/\s+/).filter(Boolean), "scope", 50);
  return safeList(payload.scp, "scope", 50);
}

function audienceFromClaim(value: unknown) {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.length > 0 && value.length <= 10 && value.every((item) => typeof item === "string")) return [...new Set(value as string[])];
  throw new EmploymentIdentityError("audience");
}

function numericDate(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new EmploymentIdentityError(label);
  return value;
}

export function verifyEmploymentIdentityAssertion(assertion: string, environment: AuthEnvironment = runtimeEnv, nowMilliseconds = Date.now()): EmploymentIdentity {
  if (!assertion || Buffer.byteLength(assertion, "utf8") > MAX_ASSERTION_BYTES) throw new EmploymentIdentityError("assertion_size");
  const segments = assertion.split(".");
  if (segments.length !== 3) throw new EmploymentIdentityError("compact_shape");
  const [encodedHeader, encodedPayload, encodedSignature] = segments;
  const header = parseSegment(encodedHeader, "header");
  const payload = parseSegment(encodedPayload, "payload");
  if (["jku", "x5u", "jwk", "crit", "b64"].some((field) => field in header)) throw new EmploymentIdentityError("remote_or_critical_key_material");
  if (header.typ !== "JWT" || (header.alg !== "RS256" && header.alg !== "EdDSA")) throw new EmploymentIdentityError("header_algorithm");
  const keyId = safeIdentifier(header.kid, "key_id");
  if (!encodedSignature || !BASE64URL.test(encodedSignature)) throw new EmploymentIdentityError("signature_encoding");

  let config: VerifierConfig;
  try { config = verifierConfig(environment); }
  catch (error) {
    if (error instanceof EmploymentIdentityConfigurationError) throw error;
    throw new EmploymentIdentityConfigurationError("Identity verifier configuration cannot be loaded");
  }
  const verificationKey = config.keys.get(keyId);
  if (!verificationKey || verificationKey.algorithm !== header.alg) throw new EmploymentIdentityError("unknown_or_mismatched_key");
  const signingInput = Buffer.from(`${encodedHeader}.${encodedPayload}`, "ascii");
  const signature = Buffer.from(encodedSignature, "base64url");
  const verified = verifySignature(verificationKey.algorithm === "RS256" ? "RSA-SHA256" : null, signingInput, verificationKey.key, signature);
  if (!verified) throw new EmploymentIdentityError("signature");

  const issuer = typeof payload.iss === "string" ? payload.iss : "";
  const audience = audienceFromClaim(payload.aud);
  if (issuer !== config.issuer || !audience.includes(config.audience)) throw new EmploymentIdentityError("issuer_or_audience");
  const issuedAt = numericDate(payload.iat, "issued_at");
  const expiresAt = numericDate(payload.exp, "expires_at");
  const notBefore = payload.nbf === undefined ? issuedAt : numericDate(payload.nbf, "not_before");
  const nowSeconds = Math.floor(nowMilliseconds / 1000);
  if (issuedAt > nowSeconds + config.clockSkewSeconds || notBefore > nowSeconds + config.clockSkewSeconds) throw new EmploymentIdentityError("not_yet_valid");
  if (expiresAt <= nowSeconds - config.clockSkewSeconds) throw new EmploymentIdentityError("expired");
  if (expiresAt <= issuedAt || expiresAt - issuedAt > config.maximumLifetimeSeconds) throw new EmploymentIdentityError("lifetime");
  if (nowSeconds - issuedAt > config.maximumLifetimeSeconds + config.clockSkewSeconds) throw new EmploymentIdentityError("too_old");

  return {
    tenantId: safeIdentifier(payload.tenant_id, "tenant_id"),
    workspaceId: safeIdentifier(payload.workspace_id, "workspace_id"),
    userId: safeIdentifier(payload.sub, "subject"),
    sessionId: safeIdentifier(payload.jti, "session_id"),
    issuer,
    audience,
    issuedAt,
    expiresAt,
    roles: safeList(payload.roles, "roles", 20),
    scopes: scopesFromClaims(payload),
    keyId
  };
}

function sameAssertion(left: string, right: string) {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function assertionFromRequest(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  let bearer: string | null = null;
  if (authorization) {
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization);
    if (!match) throw new EmploymentIdentityError("authorization_header");
    bearer = match[1];
  }
  const cookie = request.cookies.get(EMPLOYMENT_IDENTITY_COOKIE)?.value ?? null;
  if (bearer && cookie && !sameAssertion(bearer, cookie)) throw new EmploymentIdentityError("conflicting_assertions");
  return bearer ?? cookie;
}

export function resolveEmploymentContext(request: NextRequest, environment: AuthEnvironment = runtimeEnv, nowMilliseconds = Date.now()): EmploymentContextResolution {
  let mode: EmploymentAuthMode;
  try { mode = employmentAuthMode(environment); }
  catch {
    return { ok: false, code: "IDENTITY_PROVIDER_UNAVAILABLE", status: 503, message: "La configuration d’identité Employment est indisponible." };
  }
  if (mode === "anonymous_workspace") {
    const workspace = getWorkspaceContext(request);
    return {
      ok: true,
      context: {
        tenantId: `anonymous:${workspace.workspaceId}`,
        workspaceId: workspace.workspaceId,
        userId: "anonymous",
        workspaceToken: workspace.token,
        isAnonymous: true,
        isNew: workspace.isNew,
        authMethod: "anonymous_workspace",
        sessionId: null,
        roles: [],
        scopes: []
      }
    };
  }

  let assertion: string | null;
  try { assertion = assertionFromRequest(request); }
  catch {
    return { ok: false, code: "IDENTITY_ASSERTION_INVALID", status: 401, message: "La session Employment est invalide." };
  }
  if (!assertion) return { ok: false, code: "AUTHENTICATION_REQUIRED", status: 401, message: "Une session authentifiée est requise pour les données CV." };
  try {
    const identity = verifyEmploymentIdentityAssertion(assertion, environment, nowMilliseconds);
    return {
      ok: true,
      context: {
        tenantId: identity.tenantId,
        workspaceId: identity.workspaceId,
        userId: identity.userId,
        workspaceToken: "",
        isAnonymous: false,
        isNew: false,
        authMethod: "signed_assertion",
        sessionId: identity.sessionId,
        roles: identity.roles,
        scopes: identity.scopes
      }
    };
  } catch (error) {
    if (error instanceof EmploymentIdentityConfigurationError) return { ok: false, code: "IDENTITY_PROVIDER_UNAVAILABLE", status: 503, message: "La configuration d’identité Employment est indisponible." };
    return { ok: false, code: "IDENTITY_ASSERTION_INVALID", status: 401, message: "La session Employment est invalide ou expirée." };
  }
}

export function employmentAuthenticationStatus(environment: AuthEnvironment = runtimeEnv) {
  try {
    const mode = employmentAuthMode(environment);
    if (mode === "anonymous_workspace") {
      const preview = environment.GUAD_INSECURE_LOCAL_PREVIEW === "1";
      const development = environment.NODE_ENV !== "production";
      return { available: true, releaseReady: false, mode, detail: preview ? "anonymous_preview" : development ? "anonymous_development" : "anonymous_legacy" } as const;
    }
    const config = verifierConfig(environment);
    return { available: true, releaseReady: true, mode, detail: `signed_assertion:${config.keys.size}_keys` } as const;
  } catch {
    return { available: false, releaseReady: false, mode: "signed_assertion" as const, detail: "invalid_configuration" };
  }
}
