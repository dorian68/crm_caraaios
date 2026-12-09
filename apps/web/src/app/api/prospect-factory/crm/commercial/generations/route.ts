import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { listCommercialGenerations } from "@/lib/commercial-generation-db";
import { generateCommercialAsset } from "@/lib/commercial-generation-service";
import { commercialGenerationSettings } from "@/lib/commercial-generation-model";
import type { CommercialAssetSummary } from "@/lib/commercial-generation-contract";
import { generationFailure } from "./_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 210;
export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  try {
    const assets: CommercialAssetSummary[] = listCommercialGenerations().map(({ id, version, title, channel, state, updatedAt }) => ({ id, version, title, channel, state, updatedAt }));
    return NextResponse.json({ assets, settings: commercialGenerationSettings() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return generationFailure(error); }
}
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 100000); if (invalid) return invalid;
  try { return NextResponse.json(await generateCommercialAsset(await request.json()), { status: 201, headers: { "Cache-Control": "no-store" } }); } catch (error) { return generationFailure(error); }
}
