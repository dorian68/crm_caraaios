import { NextRequest } from "next/server";
import { z } from "zod";
import { buildProductSpec } from "@/lib/guad-employment-service";
import { createProductSpec, getProfile } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const specInputSchema = z.object({ profileId: z.string().min(1).max(160), scenario: z.enum(["employment", "spontaneous_application", "freelance", "training_orientation"]).default("employment"), targetRoles: z.array(z.string().max(180)).max(30).optional(), communes: z.array(z.string().max(120)).max(40).optional(), radiusKm: z.number().min(0).max(250).nullable().optional(), requestedOutputs: z.array(z.enum(["tailored_cv", "outreach_draft", "seven_day_plan"])).min(1).max(3).optional(), maxCandidates: z.number().int().min(1).max(30).optional() }).strict();

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const operation = "product-spec.create";
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  try {
    const input = specInputSchema.parse(await request.json());
    const profile = await getProfile(context, input.profileId);
    if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
    if (profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Confirmez le profil avant de créer une ProductSpec", 409);
    const built = buildProductSpec(context, profile, input);
    return rememberIdempotent(context, operation, replay.key, { productSpec: await createProductSpec(context, built.spec) }, 201, replay.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "ProductSpec invalide", 422);
  }
}
