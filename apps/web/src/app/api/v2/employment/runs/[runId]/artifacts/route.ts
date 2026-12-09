import { NextRequest } from "next/server";
import { z } from "zod";
import { generateEmploymentArtifacts, persistArtifacts } from "@/lib/guad-employment-service";
import { getMatchResults, getProfile, getRun, getProductSpec, logAudit, updateRun } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

const artifactInputSchema = z.object({ resultId: z.string().min(1).max(180).optional() }).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  const operation = `artifact.generate:${runId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  const run = await getRun(context, runId);
  if (!run) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou expiré", 404);
  if (!["ready", "ready_with_abstentions"].includes(run.status)) return employmentError(context, "APPROVAL_REQUIRED", "Le run doit être prêt avant génération", 409);
  const profile = await getProfile(context, run.candidateProfileId);
  const spec = await getProductSpec(context, run.productSpecId);
  const parsedInput = artifactInputSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsedInput.success) return employmentError(context, "DOCUMENT_INVALID", parsedInput.error.issues[0]?.message ?? "Payload d’artifact invalide", 422);
  const resultId = parsedInput.data.resultId;
  const results = await getMatchResults(context, runId);
  const result = resultId ? results.find((item) => item.id === resultId) : results[0];
  if (!profile || !spec || !result) return employmentError(context, "INSUFFICIENT_EVIDENCE", "Aucun résultat exploitable pour générer les artifacts", 422);
  const artifacts = await persistArtifacts(context, generateEmploymentArtifacts(context, run, profile, result));
  const updated = await updateRun(context, { ...run, status: run.status, currentStep: "artifacts_ready", completedSteps: [...new Set([...run.completedSteps, "artifacts_generation"])], artifactIds: artifacts.map((item) => item.id), updatedAt: new Date().toISOString() });
  await logAudit(context, { runId, action: "employment.artifacts.generated", resourceType: "match_run", resourceId: runId, metadata: { artifactCount: artifacts.length, draftOnly: true } });
  return rememberIdempotent(context, operation, replay.key, { run: updated, artifacts, draftOnly: true }, 201, replay.fingerprint);
}
