import { NextRequest } from "next/server";
import { cancelEmploymentRun } from "@/lib/guad-employment-service";
import { getMatchResults, getRun, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

const terminalStatuses = new Set(["ready", "ready_with_abstentions", "failed_with_reason", "deleted"]);

export async function POST(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  const operation = `run.cancel:${runId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  const run = await getRun(context, runId);
  if (!run) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou hors scope", 404);
  if (run.status === "cancelled") return rememberIdempotent(context, operation, replay.key, { run, results: await getMatchResults(context, runId), cancelled: true }, 200, replay.fingerprint);
  if (terminalStatuses.has(run.status)) return employmentError(context, "RUN_NOT_CANCELLABLE", "Ce run est déjà dans un état terminal et ne peut plus être annulé", 409, { status: run.status });
  const cancelled = await cancelEmploymentRun(context, run);
  if (!cancelled) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Le run n’a pas pu être annulé dans ce scope", 403);
  await logAudit(context, { runId, action: "employment.run.cancelled", resourceType: "match_run", resourceId: runId, metadata: { previousStatus: run.status } });
  return rememberIdempotent(context, operation, replay.key, { run: cancelled, results: await getMatchResults(context, runId), cancelled: true }, 200, replay.fingerprint);
}
