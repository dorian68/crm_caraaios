import { NextRequest } from "next/server";
import { z } from "zod";
import { getRun, getShortlist, logAudit, saveShortlistEntry } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext, rememberIdempotent, replayIdempotent, zodError } from "@/lib/guad-employment-http";

const shortlistSchema = z.object({ resultId: z.string().min(1).max(160), status: z.enum(["saved", "rejected"]), reason: z.string().trim().max(500).nullable().optional() }).strict();

export async function GET(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  if (!await getRun(context, runId)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou hors scope", 404);
  return employmentJson(context, { entries: await getShortlist(context, runId) });
}

export async function POST(request: NextRequest, contextParam: { params: Promise<{ runId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { runId } = await contextParam.params;
  const operation = `shortlist.upsert:${runId}`;
  const replay = await replayIdempotent(context, request, operation);
  if (replay.response) return replay.response;
  if (!await getRun(context, runId)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou hors scope", 404);
  try {
    const input = shortlistSchema.parse(await request.json());
    const entry = await saveShortlistEntry(context, runId, input.resultId, input.status, input.reason ?? null);
    if (!entry) return employmentError(context, "INSUFFICIENT_EVIDENCE", "Résultat de matching introuvable dans ce run", 404);
    await logAudit(context, { runId, action: `employment.match.${input.status}`, resourceType: "match_result", resourceId: input.resultId, metadata: { shortlistStatus: input.status } });
    return rememberIdempotent(context, operation, replay.key, { entry }, 201, replay.fingerprint);
  } catch (error) {
    return zodError(context, error) ?? employmentError(context, "DOCUMENT_INVALID", "Décision de shortlist invalide", 422);
  }
}
