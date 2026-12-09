import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { generateAutomaticCommercialAsset } from "@/lib/commercial-generation-service";
import { generationFailure } from "../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 20000); if (invalid) return invalid;
  try { return NextResponse.json(await generateAutomaticCommercialAsset(await request.json()), { status: 201, headers: { "Cache-Control": "no-store" } }); } catch (error) { return generationFailure(error); }
}
