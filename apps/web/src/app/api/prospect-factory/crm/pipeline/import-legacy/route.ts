import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { importLegacySalesDeal } from "@/lib/sales-pipeline-db";
import { authorizePipeline, noStore, pipelineBody, pipelineError } from "../_http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const schema = z.object({ accountId: z.string().uuid(), expectedVersion: z.number().int().positive(), idempotencyKey: z.string().trim().min(8).max(160) }).strict();
export async function POST(request: NextRequest) {
  const auth = authorizePipeline(request, true); if (auth.error) return auth.error;
  try { return NextResponse.json({ deal: importLegacySalesDeal(schema.parse(await pipelineBody(request)), auth.actor) }, { headers: noStore }); }
  catch (error) { return pipelineError(error); }
}
