import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { applyCvSuggestionDecision, confirmedCandidateClaims, createVariantRevision, workspaceWithActiveVariant } from "@/lib/guad-cv-boost-service";
import { CandidateProfileSchema, CvSuggestionSchema } from "@/lib/guad-employment-contracts";
import { getCvWorkspaceBundle, getProfile, logAudit, saveCvVariantRevision, updateProfile } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const decisionSchema = z.object({
  action: z.enum(["accept", "modify", "reject", "ignore", "continue_without_metric", "confirm_clarification"]),
  expectedVariantId: z.string().min(1).max(160),
  text: z.string().trim().min(1).max(2_000).optional()
}).strict().refine((value) => !["modify", "confirm_clarification"].includes(value.action) || Boolean(value.text), { message: "Cette action requiert un texte" });

export async function POST(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string; suggestionId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId, suggestionId } = await contextParam.params;
  const operation = `cv-suggestion.decide:${cvWorkspaceId}:${suggestionId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = decisionSchema.parse(await request.json());
    const bundle = await getCvWorkspaceBundle(context, cvWorkspaceId);
    if (!bundle || !bundle.activeVariant) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable", 404);
    if (bundle.activeVariant.id !== input.expectedVariantId) return employmentError(context, "VERSION_CONFLICT", "Une version plus récente est active. Rechargez avant de décider.", 409, { activeVariantId: bundle.activeVariant.id });
    const profile = await getProfile(context, bundle.workspace.candidateProfileId);
    if (!profile || profile.version !== bundle.workspace.candidateProfileVersion || profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Le profil maître doit être confirmé dans la version liée à cet atelier", 409);
    const suggestion = bundle.suggestions.find((item) => item.id === suggestionId);
    if (!suggestion) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Suggestion introuvable", 404);
    let profileForRevision = profile;
    let suggestionForDecision = suggestion;
    const actionForDecision: "accept" | "modify" | "reject" | "ignore" | "continue_without_metric" = input.action === "confirm_clarification" ? "modify" : input.action;
    let workspaceForRevision = bundle.workspace;
    if (input.action === "confirm_clarification") {
      if (!suggestion.requiresClarification || !input.text) return employmentError(context, "SUGGESTION_NOT_APPLICABLE", "Cette suggestion n’attend pas de précision", 409);
      const claimId = `claim-user-${createHash("sha256").update(`${profile.id}:${suggestion.id}:${input.text}`).digest("hex").slice(0, 24)}`;
      const claim = { id: claimId, type: "achievement" as const, label: "Précision confirmée par l’utilisateur", value: input.text, sourceDocumentRef: "user-confirmation", sourceSpan: { start: 0, end: 0, page: null, section: "cv-boost-clarification" }, status: "confirmed" as const, confidence: 1 };
      const nextProfile = CandidateProfileSchema.parse({ ...profile, attestedClaims: [...profile.attestedClaims.filter((item) => item.id !== claimId), claim], confirmationStatus: "confirmed" });
      const persistedProfile = await updateProfile(context, nextProfile);
      if (!persistedProfile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Précision hors scope", 403);
      profileForRevision = persistedProfile;
      workspaceForRevision = { ...bundle.workspace, candidateProfileVersion: persistedProfile.version };
      suggestionForDecision = CvSuggestionSchema.parse({ ...suggestion, candidateClaimIds: [...new Set([...suggestion.candidateClaimIds, claimId])], proposed: input.text, applicable: true, requiresClarification: false, clarificationPrompt: null });
    }
    const decision = applyCvSuggestionDecision(bundle.activeVariant.document, suggestionForDecision, actionForDecision, confirmedCandidateClaims(profileForRevision), input.text);
    const decidedSuggestions = bundle.suggestions.map((item) => item.id === suggestionId ? decision.suggestion : item);
    const revision = createVariantRevision({ context, workspace: workspaceForRevision, current: bundle.activeVariant, profile: profileForRevision, document: decision.document, suggestions: decidedSuggestions, changeSummary: decision.changed ? `Suggestion « ${suggestion.title} » appliquée.` : `Suggestion « ${suggestion.title} » écartée sans modifier le document.` });
    const persistedSuggestions = decidedSuggestions.map((item) => item.id === suggestionId ? { ...item, appliedVariantId: revision.id } : item);
    const workspace = workspaceWithActiveVariant(workspaceForRevision, revision);
    const saved = await saveCvVariantRevision(context, workspace, revision, persistedSuggestions, input.expectedVariantId);
    if (saved.status === "version_conflict") return employmentError(context, "VERSION_CONFLICT", "Une autre modification a été enregistrée. Rechargez l’atelier.", 409);
    if (saved.status !== "saved" || !saved.bundle) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Décision hors scope", 403);
    await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.cv_suggestion.decided", resourceType: "cv_suggestion", resourceId: suggestion.id, metadata: { decision: input.action, resultingVersion: revision.version, claimCount: suggestion.candidateClaimIds.length } });
    return rememberIdempotent(context, operation, idempotency.key, { workspace, activeVariant: revision, variants: [...bundle.variants, revision], suggestions: persistedSuggestions, exports: bundle.exports }, 200, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "SUGGESTION_NOT_APPLICABLE") return employmentError(context, "SUGGESTION_NOT_APPLICABLE", "Cette suggestion nécessite d’abord une précision confirmée ou une cible non ambiguë", 409);
    if (error instanceof Error && error.message === "SUGGESTION_ALREADY_DECIDED") return employmentError(context, "VERSION_CONFLICT", "Cette suggestion a déjà reçu une décision", 409);
    if (error instanceof Error && error.message === "UNSUPPORTED_SUGGESTION_EDIT") return employmentError(context, "INTEGRITY_FAILED", "La modification contient une information qui n’est pas couverte par les faits confirmés", 422);
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Décision de suggestion invalide", 422);
  }
}
