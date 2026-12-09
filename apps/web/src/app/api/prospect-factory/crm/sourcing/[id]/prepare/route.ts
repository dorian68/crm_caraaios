import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { hasPendingPipelineWork, PipelineError } from "@/lib/b2b-orchestrator-db";
import { startPipelineWorker } from "@/lib/b2b-orchestrator-worker";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { sourcingPreparationSchema } from "@/lib/prospect-sourcing-preparation-contract";
import { getSourcingPreparation, prepareSourcingRun } from "@/lib/prospect-sourcing-preparation";
import { SourcingError } from "@/lib/prospect-sourcing-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const idSchema = z.string().uuid();

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const id = idSchema.safeParse((await context.params).id);
  const preparationId = idSchema.safeParse(request.nextUrl.searchParams.get("preparationId"));
  if (!id.success || !preparationId.success) return crmError("Préparation introuvable.", 404, "SOURCING_PREPARATION_NOT_FOUND");
  try {
    return NextResponse.json({ preparation: getSourcingPreparation(id.data, preparationId.data) }, { headers });
  } catch (error) {
    if (error instanceof SourcingError) return crmError(error.message, error.status, error.code);
    return crmError("Impossible de lire la préparation.", 503, "SOURCING_PREPARATION_UNAVAILABLE");
  }
}

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  const id = idSchema.safeParse((await context.params).id);
  if (!id.success) return crmError("Recherche introuvable.", 404, "SOURCING_NOT_FOUND");
  const parsed = sourcingPreparationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return crmError(parsed.error.issues.map((issue) => issue.message).join(" "), 422, "SOURCING_INVALID_PREPARATION");
  }
  try {
    const preparation = prepareSourcingRun(id.data, parsed.data);
    if (preparation.counts.enqueued && hasPendingPipelineWork()) startPipelineWorker(request.nextUrl.origin);
    return NextResponse.json({ preparation }, {
      status: preparation.state === "pending" ? 202 : 200,
      headers,
    });
  } catch (error) {
    if (error instanceof SourcingError) return crmError(error.message, error.status, error.code);
    if (error instanceof PipelineError) return crmError(error.message, error.status, "SOURCING_PIPELINE_ERROR");
    return crmError("Impossible de poursuivre la préparation. Réessayez avec la même clé pour reprendre.", 503, "SOURCING_PREPARATION_UNAVAILABLE");
  }
}
