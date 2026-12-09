import { NextRequest } from "next/server";
import { exportProfileData, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest, contextParam: { params: Promise<{ profileId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { profileId } = await contextParam.params;
  const data = await exportProfileData(context, profileId);
  if (!data) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  await logAudit(context, { runId: null, action: "employment.profile.exported", resourceType: "candidate_profile", resourceId: profileId, metadata: { sourceDocumentIncluded: false } });
  return employmentJson(context, data);
}
