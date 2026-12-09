import "server-only";
import { NextRequest, NextResponse } from "next/server";
import { adminForbidden, getAdminAuth, getAdminActorId, hasAdminRole } from "./admin-auth";
import { foncierIngestionEnabled, foncierUiEnabled } from "./foncier-flags";
import { FoncierDataError } from "./foncier-db";
import { FoncierConflict } from "./foncier-private-db";
import { consumePublicRateLimit } from "./public-rate-limit";

export const foncierResponse = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
export function foncierGate(request: NextRequest, options: { admin?: boolean; mutation?: boolean; ingestion?: boolean } = {}) {
  if (!foncierUiEnabled()) return foncierResponse({ error: "Module foncier désactivé.", code: "FONCIER_DISABLED" }, 404);
  if (options.admin) {
    const auth = getAdminAuth(request);
    if (!auth) return foncierResponse({ error: "Session administrateur requise.", code: "AUTH_REQUIRED" }, 401);
    if (!hasAdminRole(auth.role, ["SUPER_ADMIN", "DATA_ADMIN"])) return adminForbidden("Import foncier réservé aux administrateurs de données.");
  }
  if (options.ingestion && !foncierIngestionEnabled()) return foncierResponse({ error: "Les tâches d’import foncier sont désactivées.", code: "INGESTION_DISABLED" }, 403);
  if (!consumePublicRateLimit(request, options.mutation ? "foncier-write" : "foncier-read")) return foncierResponse({ error: "Trop de requêtes. Réessayez dans une minute.", code: "RATE_LIMITED" }, 429);
  if (options.mutation) {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return foncierResponse({ error: "Un corps JSON est requis.", code: "JSON_REQUIRED" }, 415);
    const origin = request.headers.get("origin");
    if (origin) { try { if (new URL(origin).host !== (request.headers.get("host") || request.nextUrl.host)) return foncierResponse({ error: "Origine refusée.", code: "ORIGIN_REJECTED" }, 403); } catch { return foncierResponse({ error: "Origine invalide.", code: "ORIGIN_REJECTED" }, 403); } }
  }
  return null;
}
export async function foncierBody(request: NextRequest, maximumBytes = 32768): Promise<unknown> {
  if (!request.body) throw new FoncierDataError("Corps JSON manquant.", "INVALID_JSON", 400);
  const reader = request.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
  while (true) {
    const item = await reader.read(); if (item.done) break;
    length += item.value.byteLength;
    if (length > maximumBytes) { await reader.cancel(); throw new FoncierDataError("Corps de requête trop volumineux.", "PAYLOAD_TOO_LARGE", 413); }
    chunks.push(item.value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new FoncierDataError("Corps JSON invalide.", "INVALID_JSON", 400); }
}
export function foncierError(error: unknown) {
  if (error instanceof FoncierConflict) return foncierResponse({ error: error.message, code: error.code, current: error.current }, error.status);
  if (error instanceof FoncierDataError) return foncierResponse({ error: error.message, code: error.code }, error.status);
  return foncierResponse({ error: "Les données foncières sont temporairement indisponibles.", code: "FONCIER_UNAVAILABLE" }, 503);
}
export function foncierAdminActor(request: NextRequest) { return getAdminActorId(request) || "admin"; }
