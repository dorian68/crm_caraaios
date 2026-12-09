import { NextRequest } from "next/server";
import { z } from "zod";
import { getMatchResults, getRun, logAudit } from "@/lib/guad-employment-repository";
import { employmentError, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const feedbackSchema = z.object({ resultId: z.string().min(1).max(180), label: z.enum(["useful", "not_relevant", "wrong_company", "unsupported_claim"]) }).strict();

export async function POST(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  const operation = `match.feedback:${runId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  const run = await getRun(context, runId);
  if (!run) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou hors scope", 404);
  let body: z.infer<typeof feedbackSchema>;
  try { body = feedbackSchema.parse(await request.json()); }
  catch (error) { return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Feedback invalide", 422); }
  if (!(await getMatchResults(context, runId)).some((result) => result.id === body.resultId)) return employmentError(context, "INSUFFICIENT_EVIDENCE", "Résultat introuvable dans ce run", 404);
  await logAudit(context, { runId, action: "employment.match.feedback", resourceType: "match_result", resourceId: body.resultId, metadata: { label: body.label } });
  return rememberIdempotent(context, operation, replay.key, { accepted: true, runId, resultId: body.resultId, label: body.label }, 200, replay.fingerprint);
}
