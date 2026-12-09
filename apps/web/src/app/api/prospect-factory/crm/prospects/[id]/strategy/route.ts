import { NextRequest, NextResponse } from "next/server";
import { crmIdSchema } from "@/app/api/prospect-factory/crm/_schemas";
import { authorizeProspectCrm, crmError } from "@/lib/prospect-factory-crm-http";
import { getProspect, listProspectStrategyActivities } from "@/lib/prospect-factory-crm-db";
import { assembleProspectStrategies } from "@/lib/prospect-strategy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const id = crmIdSchema.safeParse((await context.params).id);
  if (!id.success) return crmError("Identifiant de prospect invalide.", 400, "INVALID_PROSPECT_ID");
  try {
    if (!getProspect(id.data)) return crmError("Prospect suivi introuvable.", 404, "TRACKED_PROSPECT_NOT_FOUND");
    return NextResponse.json({ reports: assembleProspectStrategies(listProspectStrategyActivities(id.data)) }, {
      headers: { "Cache-Control": "no-store" }
    });
  } catch (error) {
    console.error("Prospect strategy read failed", error instanceof Error ? error.name : "UnknownError");
    return crmError("Les analyses stratégiques n’ont pas pu être chargées.", 503, "CRM_STRATEGY_READ_FAILED");
  }
}
