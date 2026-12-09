import { NextRequest, NextResponse } from "next/server";
import {
  authorizeProspectCrm,
  validateProspectCrmMutation,
} from "@/lib/prospect-factory-crm-http";
import { advancePipeline } from "@/lib/b2b-orchestrator-service";
import { hasPendingPipelineWork } from "@/lib/b2b-orchestrator-db";
import { advancePendingSourcing, hasPendingSourcingWork } from "@/lib/prospect-sourcing-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  try {
    const pipeline = await advancePipeline();
    const worked = pipeline.worked || advancePendingSourcing();
    return NextResponse.json({
      ...pipeline, worked,
      pending: hasPendingPipelineWork() || hasPendingSourcingWork(),
    });
  } catch {
    return NextResponse.json(
      {
        error:
          "L’étape n’a pas pu être avancée. Les checkpoints ont été conservés.",
      },
      { status: 503 },
    );
  }
}
