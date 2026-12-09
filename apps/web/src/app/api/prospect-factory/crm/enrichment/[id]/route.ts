import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  authorizeProspectCrm,
  validateProspectCrmMutation,
} from "@/lib/prospect-factory-crm-http";
import { controlPipelineJob, getPipelineJob, withLiveMatchingPreparations } from "@/lib/b2b-orchestrator-db";
import { startPipelineWorker } from "@/lib/b2b-orchestrator-worker";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, c: Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const job = getPipelineJob((await c.params).id);
  return job
    ? NextResponse.json({ job: withLiveMatchingPreparations(job) }, { headers: { "Cache-Control": "no-store" } })
    : NextResponse.json({ error: "Lot introuvable." }, { status: 404 });
}
export async function PATCH(request: NextRequest, c: Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  const input = z
    .object({
      action: z.enum(["pause", "resume", "cancel", "retry"]),
      evidenceRetryIds: z.array(z.string().uuid()).min(1).max(100).optional(),
    })
    .strict()
    .refine((value) => value.action === "retry" || !value.evidenceRetryIds)
    .safeParse(await request.json().catch(() => null));
  if (!input.success)
    return NextResponse.json({ error: "Action invalide." }, { status: 422 });
  try {
    const job = controlPipelineJob((await c.params).id, input.data.action,input.data.evidenceRetryIds);
    if (["resume", "retry"].includes(input.data.action)) startPipelineWorker(request.nextUrl.origin);
    return NextResponse.json({ job: withLiveMatchingPreparations(job) });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Action indisponible." },
      { status: 409 },
    );
  }
}
