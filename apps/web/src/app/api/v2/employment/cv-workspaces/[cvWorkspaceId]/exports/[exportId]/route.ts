import { NextRequest } from "next/server";
import { cvDocumentToText } from "@/lib/guad-cv-boost-service";
import { renderCvDocx } from "@/lib/cv-docx-export";
import { getCvWorkspaceBundle, getProfile, logAudit } from "@/lib/guad-employment-repository";
import { employmentBinary, employmentError, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string; exportId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId, exportId } = await contextParam.params;
  const bundle = await getCvWorkspaceBundle(context, cvWorkspaceId);
  const cvExport = bundle?.exports.find((item) => item.id === exportId);
  if (!bundle || !cvExport) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Export introuvable", 404);
  if (Date.parse(cvExport.expiresAt) <= Date.now()) return employmentError(context, "RETENTION_EXPIRED", "Ce lien d’export a expiré", 410);
  if (cvExport.format === "pdf") return employmentError(context, "DOCUMENT_INVALID", "Cet export utilise l’aperçu PDF", 409);
  const variant = bundle.variants.find((item) => item.id === cvExport.variantId);
  if (!variant || variant.approvalStatus !== "approved" || variant.assessment.integrityStatus !== "pass") return employmentError(context, "APPROVAL_REQUIRED", "Version exportable introuvable", 409);
  const profile = await getProfile(context, cvExport.candidateProfileId);
  if (!profile || profile.version !== cvExport.candidateProfileVersion || profile.id !== bundle.workspace.candidateProfileId) return employmentError(context, "VERSION_CONFLICT", "Le profil confirmé lié à cet export n’est plus disponible", 409);
  await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.cv_export.downloaded", resourceType: "cv_export", resourceId: cvExport.id, metadata: { format: cvExport.format, variantVersion: variant.version } });
  if (cvExport.format === "docx") {
    return employmentBinary(context, await renderCvDocx(variant.document), { status: 200, headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": `attachment; filename="guad-cv-boost-v${variant.version}.docx"` } });
  }
  return employmentBinary(context, new TextEncoder().encode(cvDocumentToText(variant.document)), { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="guad-cv-boost-v${variant.version}.txt"` } });
}
