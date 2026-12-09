import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { getPublicDataPilotMode, listPublicDataCandidates } from "@/lib/public-data-pilot";
import { applyPublicData, previewPublicData, PUBLIC_DATA_FIELDS, PublicDataCrmError, suggestPublicDataIdentities, undoPublicData } from "@/lib/public-data-crm";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const querySchema = z.object({ source: z.enum(["tourism", "dila"]).optional(), q: z.string().max(200).optional(), offset: z.coerce.number().int().min(0).max(1_000_000).optional() }).strict();
const candidateId = z.string().min(1).max(200), siret = z.string().regex(/^\d{14}$/).optional();
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("suggest"), candidateId }).strict(),
  z.object({ action: z.literal("preview"), candidateId, siret }).strict(),
  z.object({ action: z.literal("apply"), candidateId, siret, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), identityConfirmed: z.literal(true), expectedVersion: z.number().int().min(1).nullable(), fields: z.array(z.enum(PUBLIC_DATA_FIELDS)).min(1).max(3) }).strict(),
  z.object({ action: z.literal("undo"), receiptId: z.string().uuid(), expectedVersion: z.number().int().min(1) }).strict()
]);
const result = (body: unknown) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return crmError("Filtres invalides.", 422, "INVALID_PUBLIC_DATA_QUERY");
  return result({ ...listPublicDataCandidates({ source: parsed.data.source, query: parsed.data.q, offset: parsed.data.offset }), modes: { tourism: getPublicDataPilotMode("tourism"), dila: getPublicDataPilotMode("dila") } });
}
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 8_192); if (invalid) return invalid;
  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return crmError("La sélection ou l’identité est invalide.", 422, "INVALID_PUBLIC_DATA_ACTION");
  try {
    const input = parsed.data;
    if (input.action === "suggest") return result(await suggestPublicDataIdentities(input.candidateId));
    if (input.action === "preview") return result(await previewPublicData(input.candidateId, input.siret));
    if (input.action === "undo") return result(undoPublicData(input.receiptId, input.expectedVersion, auth.role));
    return result(await applyPublicData(input, auth.role));
  } catch (error) {
    if (error instanceof PublicDataCrmError) return crmError(error.message, error.status, "PUBLIC_DATA_REVIEW_REQUIRED");
    console.error("Public data operation failed", error instanceof Error ? error.name : "UnknownError");
    return crmError("Les données publiques n’ont pas pu être vérifiées. Réessayez.", 503, "PUBLIC_DATA_UNAVAILABLE");
  }
}
