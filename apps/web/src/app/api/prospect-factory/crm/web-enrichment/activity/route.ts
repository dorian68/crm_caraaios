import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, crmError } from "@/lib/prospect-factory-crm-http";
import { listWebEnrichmentActivity } from "@/lib/prospect-web-enrichment";
import { webEnrichmentInProgress } from "@/lib/prospect-web-enrichment-contract";
import { startWebEnrichmentWorker } from "@/lib/prospect-web-worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;

  try {
    const activity = listWebEnrichmentActivity();
    if (activity.some(run => webEnrichmentInProgress(run.state))) startWebEnrichmentWorker();
    return NextResponse.json({ activity }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return crmError("Le suivi des recherches est temporairement indisponible.", 503, "WEB_ENRICHMENT_ACTIVITY_UNAVAILABLE");
  }
}
