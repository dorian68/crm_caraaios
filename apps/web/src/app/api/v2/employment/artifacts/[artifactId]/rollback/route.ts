import { NextRequest } from "next/server";
import { createRollbackArtifact } from "@/lib/guad-employment-service";
import { getArtifact, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

export async function POST(request: NextRequest, contextParam: { params: Promise<{ artifactId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { artifactId } = await contextParam.params;
  const operation = `artifact.rollback:${artifactId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  const target = await getArtifact(context, artifactId);
  if (!target) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Version d’artifact introuvable ou hors scope", 404);
  const artifact = await createRollbackArtifact(context, target);
  if (!artifact) return employmentError(context, "DOCUMENT_INVALID", "Cette version est déjà la version courante", 409);
  await logAudit(context, { runId: artifact.runId, action: "employment.artifact.rolled_back", resourceType: "generated_artifact", resourceId: artifact.id, metadata: { targetArtifactId: target.id, targetVersion: target.version, newVersion: artifact.version } });
  return rememberIdempotent(context, operation, replay.key, { artifact, rolledBackFrom: target.id }, 201, replay.fingerprint);
}
