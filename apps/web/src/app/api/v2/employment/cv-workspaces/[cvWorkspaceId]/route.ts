import { NextRequest } from "next/server";
import { deleteCvWorkspace, getCvWorkspaceBundle, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext, rememberIdempotent, replayIdempotent } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const { cvWorkspaceId } = await contextParam.params;
  const bundle = await getCvWorkspaceBundle(authentication.context, cvWorkspaceId);
  if (!bundle) return employmentError(authentication.context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable ou expiré", 404);
  return employmentJson(authentication.context, bundle);
}

export async function DELETE(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId } = await contextParam.params;
  const operation = `cv-workspace.delete:${cvWorkspaceId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  if (!await deleteCvWorkspace(context, cvWorkspaceId)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable", 404);
  await logAudit(context, { runId: null, action: "employment.cv_workspace.deleted", resourceType: "privacy_tombstone", resourceId: null, metadata: { cascade: true } });
  return rememberIdempotent(context, operation, idempotency.key, { deleted: true }, 200, idempotency.fingerprint);
}
