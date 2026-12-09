import { NextRequest } from "next/server";
import { z } from "zod";
import { getApprovals, getArtifact, logAudit, saveApproval, saveArtifact } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const approvalSchema = z.object({ status: z.enum(["approved", "rejected"]), reason: z.string().max(500).optional().nullable() }).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ artifactId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { artifactId } = await contextParam.params;
  const operation = `artifact.approve:${artifactId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  const artifact = await getArtifact(context, artifactId);
  if (!artifact) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Artifact introuvable ou hors scope", 404);
  try {
    const input = approvalSchema.parse(await request.json());
    const updated = await saveArtifact(context, { ...artifact, approvalStatus: input.status, updatedAt: new Date().toISOString() });
    if (!updated) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Artifact hors scope", 403);
    const approval = await saveApproval(context, artifact.id, input.status, input.reason ?? null);
    await logAudit(context, { runId: artifact.runId, action: `employment.artifact.${input.status}`, resourceType: "generated_artifact", resourceId: artifact.id, metadata: { approval: input.status } });
    return rememberIdempotent(context, operation, replay.key, { artifact: updated, approval }, 200, replay.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Approbation invalide", 422);
  }
}

export async function GET(request: NextRequest, contextParam: { params: Promise<{ artifactId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { artifactId } = await contextParam.params;
  if (!await getArtifact(context, artifactId)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Artifact introuvable ou hors scope", 404);
  return employmentJson(context, { approvals: await getApprovals(context, artifactId) });
}
