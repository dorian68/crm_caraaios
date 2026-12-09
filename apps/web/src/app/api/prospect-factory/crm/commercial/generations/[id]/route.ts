import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { commercialGenerationHistory, CommercialGenerationError, getCommercialGeneration } from "@/lib/commercial-generation-db";
import { updateCommercialAsset } from "@/lib/commercial-generation-service";
import { generationFailure } from "../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  try {
    const id = z.string().uuid().parse((await context.params).id), raw = request.nextUrl.searchParams.get("version"), version = raw ? z.coerce.number().int().min(1).parse(raw) : undefined;
    const asset = getCommercialGeneration(id, version); if (!asset) throw new CommercialGenerationError("Ce contenu est introuvable.", 404);
    return NextResponse.json({ asset, versions: commercialGenerationHistory(id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return generationFailure(error); }
}
export async function PATCH(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 100000); if (invalid) return invalid;
  try { return NextResponse.json({ asset: updateCommercialAsset(z.string().uuid().parse((await context.params).id), await request.json()) }, { headers: { "Cache-Control": "no-store" } }); } catch (error) { return generationFailure(error); }
}
