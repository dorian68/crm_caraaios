import { NextRequest, NextResponse } from "next/server";
import {
  authorizeProspectCrm,
  validateProspectCrmMutation,
} from "@/lib/prospect-factory-crm-http";
import {
  createPipelineJob,
  hasPendingPipelineWork,
  listPipelineJobs,
  PipelineError,
  withLiveMatchingPreparations,
} from "@/lib/b2b-orchestrator-db";
import { createPipelineJobSchema } from "@/lib/b2b-orchestrator-contract";
import { pipelineSettings } from "@/lib/b2b-orchestrator-service";
import { startPipelineWorker } from "@/lib/b2b-orchestrator-worker";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  if (hasPendingPipelineWork()) startPipelineWorker(request.nextUrl.origin);
  return NextResponse.json(
    {
      jobs: listPipelineJobs().map(withLiveMatchingPreparations).map((job) => ({
        ...job,
        items: job.items.map((item) => ({ ...item, research: null })),
      })),
      settings: pipelineSettings(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 250000);
  if (invalid) return invalid;
  const parsed = createPipelineJobSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success)
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join(" ") },
      { status: 422 },
    );
  try {
    const job = createPipelineJob(parsed.data);
    startPipelineWorker(request.nextUrl.origin);
    return NextResponse.json({ job }, { status: 201 });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Impossible de créer le lot." },
      { status: e instanceof PipelineError ? e.status : 503 },
    );
  }
}
