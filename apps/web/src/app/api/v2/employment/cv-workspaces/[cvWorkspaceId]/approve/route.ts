import { NextRequest } from "next/server";
import { z } from "zod";
import { createVariantRevision, workspaceWithActiveVariant } from "@/lib/guad-cv-boost-service";
import { getCvWorkspaceBundle, getProfile, logAudit, saveCvVariantRevision } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const approvalSchema = z.object({ expectedVariantId: z.string().min(1).max(160) }).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId } = await contextParam.params;
  const operation = `cv-workspace.approve:${cvWorkspaceId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = approvalSchema.parse(await request.json());
    const bundle = await getCvWorkspaceBundle(context, cvWorkspaceId);
    if (!bundle || !bundle.activeVariant) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable", 404);
    if (bundle.activeVariant.id !== input.expectedVariantId) return employmentError(context, "VERSION_CONFLICT", "Une version plus récente est active", 409, { activeVariantId: bundle.activeVariant.id });
    const profile = await getProfile(context, bundle.workspace.candidateProfileId);
    if (!profile || profile.version !== bundle.workspace.candidateProfileVersion || profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Le profil maître lié n’est plus confirmé", 409);
    const openSuggestions = bundle.suggestions.filter((suggestion) => suggestion.status === "open");
    if (openSuggestions.length) return employmentError(context, "APPROVAL_REQUIRED", "Décidez chaque suggestion avant de valider cette version", 409, { openSuggestionIds: openSuggestions.map((suggestion) => suggestion.id) });
    if (!bundle.activeVariant.document.contact.confirmed || (!bundle.activeVariant.document.contact.email && !bundle.activeVariant.document.contact.phone)) return employmentError(context, "APPROVAL_REQUIRED", "Choisissez un nom et au moins un moyen de contact avant la validation", 409);
    const revision = createVariantRevision({ context, workspace: bundle.workspace, current: bundle.activeVariant, profile, document: bundle.activeVariant.document, suggestions: bundle.suggestions, changeSummary: "Version vérifiée et approuvée pour export.", approvalStatus: "approved" });
    const workspace = workspaceWithActiveVariant(bundle.workspace, revision);
    const saved = await saveCvVariantRevision(context, workspace, revision, bundle.suggestions, input.expectedVariantId);
    if (saved.status === "version_conflict") return employmentError(context, "VERSION_CONFLICT", "Une autre modification a été enregistrée", 409);
    if (saved.status !== "saved") return employmentError(context, "TENANT_SCOPE_VIOLATION", "Approbation hors scope", 403);
    await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.cv_variant.approved", resourceType: "cv_variant", resourceId: revision.id, metadata: { resultingVersion: revision.version, integrityStatus: revision.assessment.integrityStatus } });
    return rememberIdempotent(context, operation, idempotency.key, { workspace, activeVariant: revision, variants: [...bundle.variants, revision], suggestions: bundle.suggestions, exports: bundle.exports }, 201, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "INTEGRITY_FAILED") return employmentError(context, "INTEGRITY_FAILED", "Corrigez les erreurs d’intégrité avant d’approuver cette version", 409);
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Approbation invalide", 422);
  }
}
