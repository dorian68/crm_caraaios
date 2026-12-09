import { NextRequest } from "next/server";
import { z } from "zod";
import { confirmCandidateProfile, buildProductSpec } from "@/lib/guad-employment-service";
import { createProductSpec, getProfile, logAudit, updateProfile } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const confirmSchema = z.object({
  scenario: z.enum(["employment", "spontaneous_application", "freelance", "training_orientation"]).default("employment"),
  targetRoles: z.array(z.string().trim().max(180)).max(30).optional().default([]),
  communes: z.array(z.string().trim().max(120)).max(40).optional().default([]),
  radiusKm: z.number().min(0).max(250).nullable().optional(),
  workModes: z.array(z.string().max(80)).max(10).optional().default([]),
  contractTypes: z.array(z.string().max(80)).max(10).optional().default([]),
  targetSectors: z.array(z.string().max(120)).max(30).optional().default([]),
  requestedOutputs: z.array(z.enum(["tailored_cv", "outreach_draft", "seven_day_plan"])).min(1).max(3).optional().default(["tailored_cv", "outreach_draft", "seven_day_plan"]),
  maxCandidates: z.number().int().min(1).max(30).optional().default(12)
}).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ profileId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { profileId } = await contextParam.params;
  const operation = `profile.confirm:${profileId}`;
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  const profile = await getProfile(context, profileId);
  if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  if (profile.confirmationStatus === "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Profil déjà confirmé : utilisez sa version courante", 409);
  try {
    const input = confirmSchema.parse(await request.json().catch(() => ({})));
    const confirmed = confirmCandidateProfile(profile, input);
    const updated = await updateProfile(context, confirmed);
    if (!updated) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil hors scope", 403);
    const built = buildProductSpec(context, updated, input);
    const spec = await createProductSpec(context, built.spec);
    await logAudit(context, { runId: null, action: "employment.profile.confirmed", resourceType: "candidate_profile", resourceId: profileId, metadata: { profileVersion: updated.version, specId: spec.id, scenario: spec.scenario } });
    return rememberIdempotent(context, operation, idempotency.key, { profile: updated, productSpec: spec, nextStep: "create_match_run" }, 201, idempotency.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Confirmation de profil invalide", 422);
  }
}
