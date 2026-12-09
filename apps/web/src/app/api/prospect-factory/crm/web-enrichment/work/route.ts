import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { workNextWebEnrichment } from "@/lib/prospect-web-enrichment";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 480;
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request); if (invalid) return invalid;
  return NextResponse.json(await workNextWebEnrichment(), { headers: { "Cache-Control": "no-store" } });
}
