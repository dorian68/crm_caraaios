import { NextRequest } from "next/server";
import { getArtifactsForRun, getMatchResults, getRun, getRunSteps, getShortlist, getSourceSnapshots } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  const run = await getRun(context, runId);
  if (!run) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou expiré", 404);
  const [steps, results, sourceSnapshots, artifacts, shortlist] = await Promise.all([getRunSteps(context, runId), getMatchResults(context, runId), getSourceSnapshots(context, runId), getArtifactsForRun(context, runId), getShortlist(context, runId)]);
  return employmentJson(context, { run, steps, results, sourceSnapshots, artifacts, shortlist });
}
