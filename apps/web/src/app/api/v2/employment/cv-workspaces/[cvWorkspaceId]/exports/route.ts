import { NextRequest } from "next/server";
import { z } from "zod";
import { buildCvIntegrityReport, prepareCvExport } from "@/lib/guad-cv-boost-service";
import { getCvWorkspaceBundle, getProfile, logAudit, saveCvExportRecord } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const exportSchema = z.object({ expectedVariantId: z.string().min(1).max(160), format: z.enum(["pdf", "docx", "text"]), layoutChecked: z.boolean() }).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId } = await contextParam.params;
  const operation = `cv-workspace.export:${cvWorkspaceId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = exportSchema.parse(await request.json());
    const bundle = await getCvWorkspaceBundle(context, cvWorkspaceId);
    if (!bundle || !bundle.activeVariant) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable", 404);
    if (bundle.activeVariant.id !== input.expectedVariantId) return employmentError(context, "VERSION_CONFLICT", "Une version plus récente est active", 409, { activeVariantId: bundle.activeVariant.id });
    if (bundle.activeVariant.approvalStatus !== "approved") return employmentError(context, "APPROVAL_REQUIRED", "Validez la version avant de l’exporter", 409);
    const profile = await getProfile(context, bundle.workspace.candidateProfileId);
    if (!profile || profile.version !== bundle.workspace.candidateProfileVersion) return employmentError(context, "VERSION_CONFLICT", "Le profil confirmé utilisé par cette variante n’est plus disponible", 409);
    const prepared = prepareCvExport(context, bundle.workspace, bundle.activeVariant, profile, input.format, { layoutChecked: input.layoutChecked });
    const saved = await saveCvExportRecord(context, prepared);
    if (!saved) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Export hors scope", 403);
    const integrityReport = buildCvIntegrityReport(bundle.workspace, bundle.activeVariant, profile, { layoutChecked: input.format === "pdf" ? input.layoutChecked : true, format: input.format });
    const body = { export: saved, integrityReport, printUrl: input.format === "pdf" ? `/emploi/cv/${cvWorkspaceId}/impression?variant=${bundle.activeVariant.id}` : null, downloadUrl: input.format !== "pdf" ? `/api/v2/employment/cv-workspaces/${cvWorkspaceId}/exports/${saved.id}` : null };
    await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.cv_export.prepared", resourceType: "cv_export", resourceId: saved.id, metadata: { format: input.format, variantVersion: bundle.activeVariant.version } });
    return rememberIdempotent(context, operation, idempotency.key, body, 201, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "INTEGRITY_FAILED") return employmentError(context, "INTEGRITY_FAILED", "Le document ne passe pas les contrôles d’intégrité", 409);
    if (error instanceof Error && error.message === "VERSION_CONFLICT") return employmentError(context, "VERSION_CONFLICT", "La version du profil ne correspond plus à cette variante", 409);
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Préparation d’export invalide", 422);
  }
}
