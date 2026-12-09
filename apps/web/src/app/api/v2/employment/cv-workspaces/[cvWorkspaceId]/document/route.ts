import { NextRequest } from "next/server";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { CvDocumentSchema } from "@/lib/guad-employment-contracts";
import { confirmedCandidateClaims, createVariantRevision, validateCvSuggestionEdit, workspaceWithActiveVariant } from "@/lib/guad-cv-boost-service";
import { getCvWorkspaceBundle, getProfile, logAudit, saveCvVariantRevision } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const changeSchema = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("toggle_section"), expectedVariantId: z.string().min(1).max(160), sectionId: z.string().min(1).max(160), included: z.boolean() }).strict(),
  z.object({ operation: z.literal("move_section"), expectedVariantId: z.string().min(1).max(160), sectionId: z.string().min(1).max(160), direction: z.enum(["up", "down"]) }).strict(),
  z.object({
    operation: z.literal("update_section"),
    expectedVariantId: z.string().min(1).max(160),
    sectionId: z.string().min(1).max(160),
    title: z.string().trim().min(1).max(180),
    placement: z.enum(["main", "sidebar"]).nullable().optional(),
    lines: z.array(z.object({ id: z.string().min(1).max(160), text: z.string().trim().min(1).max(2_000), emphasis: z.enum(["normal", "strong", "muted"]) }).strict()).min(1).max(100)
  }).strict(),
  z.object({
    operation: z.literal("add_claim_section"),
    expectedVariantId: z.string().min(1).max(160),
    type: z.enum(["summary", "experience", "skills", "tools", "languages", "education", "projects", "other"]),
    title: z.string().trim().min(1).max(180),
    claimIds: z.array(z.string().min(1).max(160)).min(1).max(20)
  }).strict(),
  z.object({ operation: z.literal("set_page"), expectedVariantId: z.string().min(1).max(160), theme: z.enum(["professional", "timeline", "minimal", "editorial", "essential", "modern", "classic"]), accent: z.enum(["navy", "forest", "slate", "burgundy"]).optional(), density: z.enum(["comfortable", "compact"]), fontScale: z.number().min(0.85).max(1.2) }).strict(),
  z.object({ operation: z.literal("set_contact"), expectedVariantId: z.string().min(1).max(160), displayName: z.string().trim().min(2).max(180), email: z.string().email().max(320).nullable(), phone: z.string().trim().max(80).nullable(), location: z.string().trim().max(180).nullable() }).strict()
]).refine((value) => value.operation !== "set_contact" || Boolean(value.email || value.phone), { message: "Une adresse e-mail ou un téléphone est requis" });

export async function PATCH(request: NextRequest, contextParam: { params: Promise<{ cvWorkspaceId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { cvWorkspaceId } = await contextParam.params;
  const operation = `cv-workspace.document:${cvWorkspaceId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = changeSchema.parse(await request.json());
    const bundle = await getCvWorkspaceBundle(context, cvWorkspaceId);
    if (!bundle || !bundle.activeVariant) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Workspace CV introuvable", 404);
    if (bundle.activeVariant.id !== input.expectedVariantId) return employmentError(context, "VERSION_CONFLICT", "Une version plus récente est active", 409, { activeVariantId: bundle.activeVariant.id });
    const profile = await getProfile(context, bundle.workspace.candidateProfileId);
    if (!profile || profile.version !== bundle.workspace.candidateProfileVersion || profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Le profil maître lié n’est plus confirmé", 409);
    let document = bundle.activeVariant.document;
    let summary = "Mise en page structurée mise à jour.";
    if (input.operation === "toggle_section") {
      document = CvDocumentSchema.parse({ ...document, sections: document.sections.map((section) => section.id === input.sectionId ? { ...section, included: input.included } : section) });
      summary = `${input.included ? "Réactivation" : "Masquage"} d’une section.`;
    } else if (input.operation === "move_section") {
      const ordered = [...document.sections].sort((left, right) => left.order - right.order);
      const index = ordered.findIndex((section) => section.id === input.sectionId);
      const targetIndex = input.direction === "up" ? index - 1 : index + 1;
      if (index >= 0 && targetIndex >= 0 && targetIndex < ordered.length) [ordered[index], ordered[targetIndex]] = [ordered[targetIndex], ordered[index]];
      document = CvDocumentSchema.parse({ ...document, sections: ordered.map((section, order) => ({ ...section, order })) });
      summary = "Ordre des sections mis à jour.";
    } else if (input.operation === "update_section") {
      const section = document.sections.find((item) => item.id === input.sectionId);
      if (!section) return employmentError(context, "DOCUMENT_INVALID", "Section introuvable", 422);
      if (section.type === "experience" && input.title !== section.title) return employmentError(context, "DOCUMENT_INVALID", "L’intitulé d’une expérience confirmée ne peut pas être remplacé", 422);
      const existingLines = new Map(section.lines.map((line) => [line.id, line]));
      if (new Set(input.lines.map((line) => line.id)).size !== input.lines.length || input.lines.some((line) => !existingLines.has(line.id))) {
        return employmentError(context, "DOCUMENT_INVALID", "Une ligne modifiée ne correspond pas au document actif", 422);
      }
      const claimIndex = new Map(confirmedCandidateClaims(profile).map((claim) => [claim.id, claim]));
      const lines = input.lines.map((line) => {
        const existing = existingLines.get(line.id)!;
        const claims = existing.candidateClaimIds.map((claimId) => claimIndex.get(claimId)).filter((claim): claim is NonNullable<typeof claim> => Boolean(claim));
        if (!claims.length || !validateCvSuggestionEdit(line.text, claims)) throw new Error("UNSUPPORTED_DOCUMENT_EDIT");
        return { ...existing, text: line.text, emphasis: line.emphasis };
      });
      document = CvDocumentSchema.parse({ ...document, sections: document.sections.map((item) => item.id === section.id ? { ...item, title: input.title, placement: input.placement === undefined ? item.placement : input.placement, lines } : item) });
      summary = `Contenu de la section « ${input.title} » mis à jour.`;
    } else if (input.operation === "add_claim_section") {
      const claimIndex = new Map(confirmedCandidateClaims(profile).map((claim) => [claim.id, claim]));
      const claims = [...new Set(input.claimIds)].map((claimId) => claimIndex.get(claimId)).filter((claim): claim is NonNullable<typeof claim> => Boolean(claim));
      if (claims.length !== new Set(input.claimIds).size) return employmentError(context, "DOCUMENT_INVALID", "Un fait choisi n’est pas confirmé", 422);
      const sectionId = `section-user-${randomUUID()}`;
      document = CvDocumentSchema.parse({
        ...document,
        sections: [...document.sections, {
          id: sectionId,
          type: input.type,
          title: input.title,
          included: true,
          order: document.sections.length,
          candidateClaimIds: claims.map((claim) => claim.id),
          lines: claims.map((claim, index) => ({ id: `${sectionId}-line-${index + 1}`, text: claim.value, candidateClaimIds: [claim.id], emphasis: "normal" as const }))
        }]
      });
      summary = `Section « ${input.title} » ajoutée depuis des faits confirmés.`;
    } else if (input.operation === "set_page") {
      document = CvDocumentSchema.parse({ ...document, page: { ...document.page, theme: input.theme, accent: input.accent ?? document.page.accent, density: input.density, fontScale: input.fontScale } });
    } else {
      document = CvDocumentSchema.parse({ ...document, displayName: input.displayName, contact: { ...document.contact, email: input.email, phone: input.phone, location: input.location, confirmed: true } });
      summary = "Coordonnées choisies et confirmées.";
    }
    const revision = createVariantRevision({ context, workspace: bundle.workspace, current: bundle.activeVariant, profile, document, suggestions: bundle.suggestions, changeSummary: summary });
    const workspace = workspaceWithActiveVariant(bundle.workspace, revision);
    const saved = await saveCvVariantRevision(context, workspace, revision, bundle.suggestions, input.expectedVariantId);
    if (saved.status === "version_conflict") return employmentError(context, "VERSION_CONFLICT", "Une autre modification a été enregistrée", 409);
    if (saved.status !== "saved") return employmentError(context, "TENANT_SCOPE_VIOLATION", "Modification hors scope", 403);
    await logAudit(context, { runId: bundle.workspace.matchRunId, action: "employment.cv_document.changed", resourceType: "cv_variant", resourceId: revision.id, metadata: { operation: input.operation, resultingVersion: revision.version } });
    return rememberIdempotent(context, operation, idempotency.key, { workspace, activeVariant: revision, variants: [...bundle.variants, revision], suggestions: bundle.suggestions, exports: bundle.exports }, 200, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "UNSUPPORTED_DOCUMENT_EDIT") return employmentError(context, "DOCUMENT_INVALID", "La reformulation introduit un élément absent des faits confirmés", 422);
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Modification structurée invalide", 422);
  }
}
