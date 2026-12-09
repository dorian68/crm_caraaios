import { NextRequest, NextResponse } from "next/server";
import { crmError } from "@/lib/prospect-factory-crm-http";
import { addSalesPipelineActivity } from "@/lib/sales-pipeline-db";
import { authorizePipeline, noStore, pipelineBody, pipelineError, pipelineIdSchema, type PipelineContext } from "../../_http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: NextRequest, context: PipelineContext) {
  const auth = authorizePipeline(request, true); if (auth.error) return auth.error;
  try {
    const id = pipelineIdSchema.parse((await context.params).id); const body = await pipelineBody(request);
    const deal = addSalesPipelineActivity(id, body as Parameters<typeof addSalesPipelineActivity>[1], auth.actor);
    return deal ? NextResponse.json({ deal }, { headers: noStore }) : crmError("Affaire introuvable.", 404, "DEAL_NOT_FOUND");
  } catch (error) { return pipelineError(error); }
}
