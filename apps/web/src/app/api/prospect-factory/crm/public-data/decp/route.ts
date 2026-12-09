import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, crmError } from "@/lib/prospect-factory-crm-http";
import { getDecpRuntimeConfig } from "@/lib/decp-provider";
import { getDecpPilotComparison } from "@/lib/business-intelligence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) { auth.headers.set("Cache-Control", "no-store"); return auth; }
  const parameters = request.nextUrl.searchParams;
  const sirens = parameters.getAll("siren");
  if (sirens.length !== 1 || !/^\d{9}$/.test(sirens[0]) || [...parameters.keys()].some((key) => key !== "siren")) {
    return crmError("Renseignez un SIREN de 9 chiffres.", 422, "INVALID_DECP_QUERY");
  }
  if (getDecpRuntimeConfig().mode === "off") return crmError("La consultation des marchés publics n’est pas activée.", 409, "DECP_DISABLED");
  try {
    const comparison = await getDecpPilotComparison(sirens[0]);
    if (getDecpRuntimeConfig().mode === "off") return crmError("La consultation des marchés publics a été désactivée. Réessayez après son activation.", 409, "DECP_DISABLED");
    const unavailable = comparison.modern.status === "unavailable" || comparison.modern.data?.sourceStatus === "unavailable";
    return NextResponse.json({ comparison, ...(unavailable ? { error: "Les marchés récents ne peuvent pas être vérifiés pour le moment. Réessayez.", code: "DECP_UNAVAILABLE" } : {}) }, {
      status: unavailable ? 503 : 200, headers: { "Cache-Control": "no-store" }
    });
  } catch {
    if (getDecpRuntimeConfig().mode === "off") return crmError("La consultation des marchés publics n’est pas activée.", 409, "DECP_DISABLED");
    return crmError("Les marchés publics n’ont pas pu être consultés. Réessayez.", 503, "DECP_UNAVAILABLE");
  }
}
