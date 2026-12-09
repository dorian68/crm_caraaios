import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { createSourcingRunSchema } from "@/lib/prospect-sourcing-contract";
import { createSourcingRun, getSourcingRun, hasPendingSourcingWork, listSourcingRuns, SourcingError } from "@/lib/prospect-sourcing-service";
import { startPipelineWorker } from "@/lib/b2b-orchestrator-worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const historyPage = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  after: z.string().uuid().optional(),
}).strict();

export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const query = historyPage.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return crmError("Pagination de l’historique invalide.", 422, "SOURCING_INVALID_PAGE");
  try {
    const before = query.data.after ? getSourcingRun(query.data.after) : undefined;
    if (hasPendingSourcingWork()) startPipelineWorker(request.nextUrl.origin);
    return NextResponse.json(listSourcingRuns(query.data.limit, before), { headers });
  } catch (error) {
    if (error instanceof SourcingError) return crmError(error.message, error.status, error.code);
    return crmError("Impossible de lire l’historique de sourcing.", 503, "SOURCING_UNAVAILABLE");
  }
}

export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  const parsed = createSourcingRunSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return crmError(parsed.error.issues.map((issue) => issue.message).join(" "), 422, "SOURCING_INVALID_REQUEST");
  }
  try {
    const run = createSourcingRun(parsed.data);
    if (run.state === "running") startPipelineWorker(request.nextUrl.origin);
    return NextResponse.json({ run }, { status: 201, headers });
  } catch (error) {
    if (error instanceof SourcingError) return crmError(error.message, error.status, error.code);
    return crmError("Impossible de lancer la recherche de sociétés.", 503, "SOURCING_UNAVAILABLE");
  }
}
