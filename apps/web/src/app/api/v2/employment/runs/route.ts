import { NextRequest } from "next/server";
import { z } from "zod";
import { MatchRunSchema } from "@/lib/guad-employment-contracts";
import { executeEmploymentRun } from "@/lib/guad-employment-service";
import { createRun, getMatchResults, getProductSpec, getProfile } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const runInputSchema = z.object({ productSpecId: z.string().min(1).max(180) }).strict();

export async function POST(request: NextRequest) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const replay = await replayIdempotent(context, request, "run.create");
  if (replay.response) return replay.response;
  const idempotencyKey = replay.key;
  if (!idempotencyKey) return employmentError(context, "DOCUMENT_INVALID", "L’en-tête Idempotency-Key est obligatoire", 400);
  let body: z.infer<typeof runInputSchema>;
  try { body = runInputSchema.parse(await request.json()); }
  catch (error) { return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "productSpecId obligatoire", 422); }
  const spec = await getProductSpec(context, body.productSpecId);
  if (!spec) return employmentError(context, "TENANT_SCOPE_VIOLATION", "ProductSpec introuvable ou hors scope", 404);
  const profile = await getProfile(context, spec.candidateProfileId);
  if (!profile) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Profil introuvable ou expiré", 404);
  if (profile.confirmationStatus !== "confirmed") return employmentError(context, "PROFILE_NOT_CONFIRMED", "Profil non confirmé", 409);
  const candidateRun = MatchRunSchema.parse({ id: `run-pending-${Date.now()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, productSpecId: spec.id, candidateProfileId: profile.id, candidateProfileVersion: profile.version, status: "received", currentStep: "received", completedSteps: [], activeTools: [], resultIds: [], artifactIds: [], sourceSnapshotIds: [], idempotencyKey, attempt: 0, budgetsUsed: { sourceCalls: 0, latencyMs: 0, artifactRetries: 0 }, errorCode: null, errorMessage: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), retentionDeadline: new Date(Date.now() + spec.retentionPolicy.runDays * 24 * 60 * 60 * 1000).toISOString() });
  const created = await createRun(context, candidateRun, idempotencyKey, replay.fingerprint);
  if (created.conflict) return employmentError(context, "IDEMPOTENCY_CONFLICT", "Cette Idempotency-Key désigne déjà un autre run", 409);
  if (!created.run) return employmentError(context, "SOURCE_UNAVAILABLE", "Run indisponible", 500);
  if (!created.created) return rememberIdempotent(context, "run.create", replay.key, { run: created.run, results: await getMatchResults(context, created.run.id), replayed: true }, 200, replay.fingerprint);
  const executed = await executeEmploymentRun(context, created.run, spec, profile);
  return rememberIdempotent(context, "run.create", replay.key, { run: executed.run, results: executed.results, nextStep: executed.run.status === "ready" || executed.run.status === "ready_with_abstentions" ? "generate_artifacts" : "retry" }, 201, replay.fingerprint);
}
