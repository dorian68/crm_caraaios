import { NextRequest } from "next/server";
import { getApprovals, getArtifact, getArtifactVersions } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest, contextParam: { params: Promise<{ artifactId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { artifactId } = await contextParam.params;
  const artifact = await getArtifact(context, artifactId);
  if (!artifact) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Artifact introuvable ou hors scope", 404);
  const versions = (await getArtifactVersions(context, artifact.lineageId)).map((item) => ({ id: item.id, version: item.version, parentArtifactId: item.parentArtifactId, rollbackOfArtifactId: item.rollbackOfArtifactId, approvalStatus: item.approvalStatus, createdAt: item.createdAt }));
  return employmentJson(context, { artifact, versions, approvals: await getApprovals(context, artifact.id), preview: { type: artifact.type, content: artifact.content, version: artifact.previewVersion, printable: artifact.type === "tailored_cv" } });
}
