import { NextRequest } from "next/server";
import { z } from "zod";
import { createCvBoostWorkspace } from "@/lib/guad-cv-boost-service";
import { createCvWorkspaceBundle, getMatchResults, getProfile, getRun, listCvWorkspaces, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const createSchema = z.object({
  candidateProfileId: z.string().min(1).max(160),
  productSpecId: z.string().min(1).max(160).nullable().optional(),
  matchRunId: z.string().min(1).max(160).nullable().optional(),
  matchResultId: z.string().min(1).max(160).nullable().optional(),
  manualTarget: z.object({
    roleLabel: z.string().trim().min(2).max(180),
    companyName: z.string().trim().max(240).nullable().optional(),
    sourceUrl: z.string().url().max(2_000).nullable().optional(),
    sourceText: z.string().trim().min(20).max(20_000)
  }).strict().nullable().optional()
}).strict()
  .refine((value) => !value.matchResultId || Boolean(value.matchRunId), { message: "matchRunId est requis avec matchResultId" })
  .refine((value) => !(value.matchResultId && value.manualTarget), { message: "Choisissez une cible GUAD ou une annonce fournie, pas les deux" });

export async function GET(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const workspaces = await listCvWorkspaces(authentication.context);
  return employmentJson(authentication.context, { workspaces });
}

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const operation = "cv-workspace.create";
  const idempotency = await replayIdempotent(context, request, operation);
  if (idempotency.response) return idempotency.response;
  try {
    const input = createSchema.parse(await request.json());
    const profile = await getProfile(context, input.candidateProfileId);
    if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
    if (profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Confirmez votre parcours avant de créer une variante", 409);
    const run = input.matchRunId ? await getRun(context, input.matchRunId) : null;
    if (input.matchRunId && (!run || run.candidateProfileId !== profile.id || run.candidateProfileVersion !== profile.version)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou incompatible avec ce profil", 404);
    const result = input.matchResultId && run ? (await getMatchResults(context, run.id)).find((item) => item.id === input.matchResultId) ?? null : null;
    if (input.matchResultId && !result) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Résultat de marché introuvable", 404);
    const created = createCvBoostWorkspace(context, profile, { productSpecId: input.productSpecId ?? run?.productSpecId ?? null, matchRunId: run?.id ?? null, result, manualTarget: input.manualTarget ?? null });
    const saved = await createCvWorkspaceBundle(context, created.workspace, created.variant, created.suggestions);
    if (!saved) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Le workspace n’a pas pu être créé dans ce scope", 403);
    await logAudit(context, { runId: run?.id ?? null, action: "employment.cv_workspace.created", resourceType: "cv_workspace", resourceId: created.workspace.id, metadata: { schemaVersion: "cv-boost-workspace-v1", profileVersion: profile.version, targetType: created.workspace.target.type } });
    return rememberIdempotent(context, operation, idempotency.key, { workspace: saved.workspace, activeVariant: saved.variant, variants: [saved.variant], suggestions: saved.suggestions, exports: [] }, 201, idempotency.fingerprint);
  } catch (error) {
    if (error instanceof Error && error.message === "PROFILE_NOT_CONFIRMED") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Confirmez votre parcours avant de créer une variante", 409);
    if (error instanceof Error && error.message === "TENANT_SCOPE_VIOLATION") return employmentError(context, "TENANT_SCOPE_VIOLATION", "Données hors scope", 403);
    if (error instanceof Error && error.message === "JOB_DESCRIPTION_TOO_SHORT") return employmentError(context, "DOCUMENT_INVALID", "Le contenu de l’annonce est trop court pour être analysé", 422);
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Création du workspace invalide", 422);
  }
}
