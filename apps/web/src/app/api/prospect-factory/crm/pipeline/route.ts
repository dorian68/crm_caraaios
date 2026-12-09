import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSalesDeal, getSalesPipeline } from "@/lib/sales-pipeline-db";
import { SALES_STAGES } from "@/lib/sales-pipeline-contract";
import { authorizePipeline, noStore, pipelineBody, pipelineError } from "./_http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const filterSchema = z.object({
  from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(),
  owner: z.string().trim().min(1).max(240).optional(), offerId: z.string().trim().min(1).max(120).optional(),
  accountId: z.string().uuid().optional(), stage: z.enum(SALES_STAGES).optional()
}).strict();

export async function GET(request: NextRequest) {
  const auth = authorizePipeline(request); if (auth.error) return auth.error;
  try {
    const entries = Object.fromEntries(request.nextUrl.searchParams);
    const filters = filterSchema.parse(entries);
    return NextResponse.json(getSalesPipeline(filters), { headers: noStore });
  } catch (error) { return pipelineError(error); }
}

export async function POST(request: NextRequest) {
  const auth = authorizePipeline(request, true); if (auth.error) return auth.error;
  try {
    const body = await pipelineBody(request);
    return NextResponse.json({ deal: createSalesDeal(body as Parameters<typeof createSalesDeal>[0], auth.actor) }, { status: 201, headers: noStore });
  } catch (error) { return pipelineError(error); }
}
