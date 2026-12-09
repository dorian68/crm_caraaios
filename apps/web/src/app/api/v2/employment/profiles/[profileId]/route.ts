import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { getProfile, updateProfile, exportProfileData, deleteProfileData, logAudit } from "@/lib/guad-employment-repository";
import { deleteEmploymentDocument, EmploymentDocumentStoreError } from "@/lib/guad-employment-document-store";
import { employmentError, employmentJson, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const patchSchema = z.object({
  confirmedSkillIds: z.array(z.string().max(160)).max(100).optional(),
  confirmedSkills: z.array(z.string().trim().min(1).max(180)).max(100).optional(),
  experienceClaims: z.array(z.string().trim().min(1).max(500)).max(80).optional(),
  languages: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
  excludedSkillIds: z.array(z.string().max(160)).max(100).optional(),
  targetRoles: z.array(z.string().trim().max(180)).max(30).optional(),
  communes: z.array(z.string().trim().max(120)).max(40).optional(),
  radiusKm: z.number().min(0).max(250).nullable().optional(),
  workModes: z.array(z.string().max(80)).max(10).optional(),
  contractTypes: z.array(z.string().max(80)).max(10).optional(),
  targetSectors: z.array(z.string().max(120)).max(30).optional(),
  mobility: z.string().max(240).nullable().optional(),
  availability: z.string().max(120).nullable().optional()
}).strict();

export async function GET(request: NextRequest, contextParam: { params: Promise<{ profileId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { profileId } = await contextParam.params;
  const profile = await getProfile(context, profileId);
  if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  return employmentJson(context, { profile });
}

export async function PATCH(request: NextRequest, contextParam: { params: Promise<{ profileId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { profileId } = await contextParam.params;
  const operation = `profile.patch:${profileId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  const profile = await getProfile(context, profileId);
  if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  if (profile.confirmationStatus === "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Le profil confirmé doit être révisé via une nouvelle version", 409);
  try {
    const input = patchSchema.parse(await request.json());
    const confirmedIds = new Set(input.confirmedSkillIds ?? []);
    const excludedIds = new Set(input.excludedSkillIds ?? []);
    const unconfirmed = profile.unconfirmedSkills.filter((item) => !confirmedIds.has(item.id) && !excludedIds.has(item.id));
    const confirmedFromDocument = [...profile.confirmedSkills, ...profile.unconfirmedSkills.filter((item) => confirmedIds.has(item.id)).map((item) => ({ ...item, status: "confirmed" as const }))];
    const knownLabels = new Set([...confirmedFromDocument, ...profile.unconfirmedSkills, ...profile.excludedSkills].map((item) => item.label.toLocaleLowerCase("fr")));
    const userConfirmed = (input.confirmedSkills ?? []).filter((label) => !knownLabels.has(label.toLocaleLowerCase("fr"))).map((label) => ({ id: `skill-user-${createHash("sha256").update(`${profile.id}:${label.toLocaleLowerCase("fr")}`).digest("hex").slice(0, 24)}`, type: "skill" as const, label, value: label, sourceDocumentRef: "user-confirmation", sourceSpan: { start: 0, end: 0, page: null, section: "user-confirmation" }, status: "confirmed" as const, confidence: 1 }));
    const confirmed = [...confirmedFromDocument, ...userConfirmed];
    const excluded = [...profile.excludedSkills, ...profile.unconfirmedSkills.filter((item) => excludedIds.has(item.id)).map((item) => ({ ...item, status: "excluded" as const }))];
    const experiences = input.experienceClaims ? input.experienceClaims.map((value, index) => ({ id: `experience-user-${createHash("sha256").update(`${profile.id}:${index}:${value}`).digest("hex").slice(0, 24)}`, title: value.slice(0, 180), employer: null, period: value.match(/(?:19|20)\d{2}[^.;|]{0,24}/)?.[0]?.trim() ?? null, achievements: [], claims: [{ id: `experience-claim-user-${createHash("sha256").update(`${profile.id}:${value}`).digest("hex").slice(0, 24)}`, type: "experience" as const, label: "Expérience attestée", value, sourceDocumentRef: "user-confirmation", sourceSpan: { start: 0, end: 0, page: null, section: "user-confirmation" }, status: "unconfirmed" as const, confidence: 1 }], status: "unconfirmed" as const })) : profile.experiences;
    const languages = input.languages ? input.languages.map((value) => ({ id: `language-user-${createHash("sha256").update(`${profile.id}:${value.toLocaleLowerCase("fr")}`).digest("hex").slice(0, 24)}`, type: "language" as const, label: "Langue attestée", value, sourceDocumentRef: "user-confirmation", sourceSpan: { start: 0, end: 0, page: null, section: "user-confirmation" }, status: "unconfirmed" as const, confidence: 1 })) : profile.languages;
    const updated = await updateProfile(context, { ...profile, confirmedSkills: confirmed, unconfirmedSkills: unconfirmed, excludedSkills: excluded, experiences, languages, preferences: { ...profile.preferences, targetRoles: input.targetRoles ?? profile.preferences.targetRoles, communes: input.communes ?? profile.preferences.communes, radiusKm: input.radiusKm ?? profile.preferences.radiusKm, workModes: input.workModes ?? profile.preferences.workModes, contractTypes: input.contractTypes ?? profile.preferences.contractTypes, targetSectors: input.targetSectors ?? profile.preferences.targetSectors }, constraints: { ...profile.constraints, mobility: input.mobility ?? profile.constraints.mobility, availability: input.availability ?? profile.constraints.availability } });
    if (!updated) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil hors scope", 403);
    await logAudit(context, { runId: null, action: "employment.profile.updated", resourceType: "candidate_profile", resourceId: profileId, metadata: { version: updated.version, userConfirmedSkillCount: userConfirmed.length } });
    return rememberIdempotent(context, operation, idempotency.key, { profile: updated }, 200, idempotency.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Correction de profil invalide", 422);
  }
}

export async function DELETE(request: NextRequest, contextParam: { params: Promise<{ profileId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { profileId } = await contextParam.params;
  const operation = "profile.delete";
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  const profile = await getProfile(context, profileId);
  if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou déjà supprimé", 404);
  let sourceDocumentDeleted = false;
  try {
    sourceDocumentDeleted = deleteEmploymentDocument(context, profile.sourceDocumentRef);
  } catch (error) {
    if (error instanceof EmploymentDocumentStoreError) return employmentError(context, "SOURCE_UNAVAILABLE", "La suppression du document CV privé n’a pas abouti", 503);
    throw error;
  }
  if (!await deleteProfileData(context, profileId)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou déjà supprimé", 404);
  await logAudit(context, { runId: null, action: "employment.profile.deleted", resourceType: "privacy_tombstone", resourceId: null, metadata: { cascade: true, sourceDocumentDeleted } });
  return rememberIdempotent(context, operation, idempotency.key, { deleted: true, profileId }, 200, idempotency.fingerprint);
}

export async function exportProfile(request: NextRequest, profileId: string) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const data = await exportProfileData(context, profileId);
  if (!data) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  return employmentJson(context, data);
}
