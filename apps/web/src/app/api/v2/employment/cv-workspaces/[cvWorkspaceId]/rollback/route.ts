import { NextRequest } from "next/server";
import { z } from "zod";
import { createVariantRevision, workspaceWithActiveVariant } from "@/lib/guad-cv-boost-service";
import { getCvWorkspaceBundle, getProfile, logAudit, saveCvVariantRevision } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const rollbackSchema = z.object({
  targetVariantId: z.string().min(1).max(160),
  expectedVariantId: z.string().min(1).max(160)
}).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId } = await contextParam.params;
  const operation = `cv-workspace.rollback:${cvWorkspaceId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = rollbackSchema.parse(await request.json());
    const bundle = await getCvWorkspaceBundle(context, cvWorkspaceId);
    if (!bundle || !bundle.activeVariant) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable", 404);
    if (bundle.activeVariant.id !== input.expectedVariantId) return employmentError(context, "VERSION_CONFLICT", "Une version plus récente est active", 409, { activeVariantId: bundle.activeVariant.id });
    const target = bundle.variants.find((variant) => variant.id === input.targetVariantId);
    if (!target) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Version à restaurer introuvable", 404);
    const profile = await getProfile(context, bundle.workspace.candidateProfileId);
    if (!profile || profile.version !== bundle.workspace.candidateProfileVersion || profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Le profil maître lié n’est plus confirmé", 409);
    const decisions = new Map(target.suggestionDecisions.map((decision) => [decision.suggestionId, decision]));
    const restoredSuggestions = bundle.suggestions.map((suggestion) => {
      const decision = decisions.get(suggestion.id);
      return decision ? { ...suggestion, status: decision.status, proposed: decision.proposed, decidedAt: decision.status === "open" ? null : new Date().toISOString() } : suggestion;
    });
    const revision = createVariantRevision({ context, workspace: bundle.workspace, current: bundle.activeVariant, profile, document: target.document, suggestions: restoredSuggestions, changeSummary: `Restauration de la version ${target.version}.`, rollbackOfVariantId: target.id });
    const persistedSuggestions = restoredSuggestions.map((suggestion) => ({ ...suggestion, appliedVariantId: revision.id }));
    const workspace = workspaceWithActiveVariant(bundle.workspace, revision);
    const saved = await saveCvVariantRevision(context, workspace, revision, persistedSuggestions, input.expectedVariantId);
    if (saved.status === "version_conflict") return employmentError(context, "VERSION_CONFLICT", "Une autre modification a été enregistrée", 409);
    if (saved.status !== "saved") return employmentError(context, "TENANT_SCOPE_VIOLATION", "Restauration hors scope", 403);
    await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.cv_variant.restored", resourceType: "cv_variant", resourceId: revision.id, metadata: { restoredVersion: target.version, resultingVersion: revision.version } });
    return rememberIdempotent(context, operation, idempotency.key, { workspace, activeVariant: revision, variants: [...bundle.variants, revision], suggestions: persistedSuggestions, exports: bundle.exports }, 201, idempotency.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Restauration invalide", 422);
  }
}
