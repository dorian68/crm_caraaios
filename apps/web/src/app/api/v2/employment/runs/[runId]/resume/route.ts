import { NextRequest } from "next/server";
import { resumeEmploymentRun } from "@/lib/guad-employment-service";
import { getProductSpec, getProfile, getRun, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

export async function POST(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  const operation = `run.resume:${runId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  const run = await getRun(context, runId);
  if (!run) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou hors scope", 404);
  if (!["retryable_error", "queued_retry"].includes(run.status)) return employmentError(context, "DOCUMENT_INVALID", "Ce run n’est pas dans un état reprenable", 409);
  const spec = await getProductSpec(context, run.productSpecId);
  const profile = await getProfile(context, run.candidateProfileId);
  if (!spec || !profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Dépendance du run introuvable ou hors scope", 404);
  if (profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Le profil doit rester confirmé pour reprendre le run", 409);
  const resumed = await resumeEmploymentRun(context, run, spec, profile);
  if (!resumed) return employmentError(context, "SOURCE_UNAVAILABLE", "La reprise n’a pas pu être persistée", 500);
  if (resumed.exhausted) return employmentError(context, "BUDGET_EXHAUSTED", "Le budget de reprise est épuisé", 429, { run: resumed.run });
  await logAudit(context, { runId, action: "employment.run.resumed", resourceType: "match_run", resourceId: runId, metadata: { attempt: resumed.run.attempt, resultCount: resumed.results.length } });
  return rememberIdempotent(context, operation, replay.key, { run: resumed.run, results: resumed.results, resumed: true }, 200, replay.fingerprint);
}
