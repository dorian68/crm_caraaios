import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { applyCommercialAsset } from "@/lib/commercial-generation-service";
import { generationFailure } from "../../_http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request); if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request); if (invalid) return invalid;
  try { const body = z.object({ expectedVersion: z.number().int().min(1), approveSelectedBlocks: z.boolean().optional() }).strict().parse(await request.json()); return NextResponse.json(applyCommercialAsset(z.string().uuid().parse((await context.params).id), body.expectedVersion, auth.role, { approveSelectedBlocks: body.approveSelectedBlocks }), { headers: { "Cache-Control": "no-store" } }); } catch (error) { return generationFailure(error); }
}
