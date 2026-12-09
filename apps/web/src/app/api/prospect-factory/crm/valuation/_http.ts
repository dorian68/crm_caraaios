import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminActorId } from "@/lib/admin-auth";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { ProspectValuationConflictError, ProspectValuationInputError, ProspectValuationNotFoundError } from "@/lib/prospect-valuation-db";
export const noStore = { "Cache-Control": "no-store" };
export function authorizeValuation(request: NextRequest, mutation = false) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return { error: auth };
  if (mutation) { const error = validateProspectCrmMutation(request, 131_072); if (error) return { error }; }
  return { actor: { actorId: getAdminActorId(request), actorRole: auth.role } };
}
export async function valuationBody(request: NextRequest): Promise<unknown> {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > 131_072) throw new ProspectValuationInputError("body", "Corps de requête trop volumineux.");
  try { return JSON.parse(text); } catch { throw new ProspectValuationInputError("body", "Corps JSON invalide."); }
}
export function valuationError(error: unknown): NextResponse {
  if (error instanceof ProspectValuationNotFoundError) return crmError(error.message, 404, "PROSPECT_NOT_FOUND");
  if (error instanceof ProspectValuationConflictError) return crmError(error.message, 409, "VALUATION_VERSION_CONFLICT");
  if (error instanceof ProspectValuationInputError) return NextResponse.json({ error: error.message, field: error.field, code: "INVALID_VALUATION" }, { status: 422, headers: noStore });
  if (error instanceof z.ZodError) return NextResponse.json({ error: "Hypothèses de valorisation invalides.", issues: error.issues, code: "INVALID_VALUATION" }, { status: 422, headers: noStore });
  console.error("Prospect valuation failed", error instanceof Error ? error.name : "UnknownError");
  return crmError("La valorisation des prospects n’est pas disponible. Réessayez dans un instant.", 503, "VALUATION_FAILED");
}
