import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { addProspectFromMap, getProspectByFrenchIdentity } from "@/lib/prospect-factory-crm-db";
import { mapProspectCrmHref, mapProspectInputSchema } from "@/lib/map-prospect-contract";
import { MapProspectSourceError, resolveMapProspect } from "@/lib/map-prospect-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
function result(prospect: ReturnType<typeof getProspectByFrenchIdentity>, created = false) {
  return NextResponse.json({ prospect, created, href: prospect ? mapProspectCrmHref(prospect.id) : null }, { status: created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
}
export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const parsed = mapProspectInputSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return crmError("Identité d’établissement invalide.", 422, "INVALID_MAP_IDENTITY");
  return result(getProspectByFrenchIdentity(parsed.data.siren));
}
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 2_048);
  if (invalid) return invalid;
  const parsed = mapProspectInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return crmError("Identité d’établissement invalide.", 422, "INVALID_MAP_IDENTITY");
  try {
    const existing = getProspectByFrenchIdentity(parsed.data.siren);
    if (existing) return result(existing);
    const resolved = await resolveMapProspect(parsed.data, request.signal);
    const added = addProspectFromMap(resolved.siren, resolved.siret, resolved.input, auth.role, resolved.source);
    return result(added.prospect, added.created);
  } catch (error) {
    if (error instanceof MapProspectSourceError) return crmError(error.message, error.status, "MAP_SOURCE_UNAVAILABLE");
    console.error("Map CRM import failed", error instanceof Error ? error.name : "UnknownError");
    return crmError("Ce prospect n’a pas pu être ajouté au CRM. Réessayez.", 503, "MAP_CRM_IMPORT_FAILED");
  }
}
