import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { callAiConfiguration, callAiRequestSchema, runCallAssistant } from "@/lib/cold-call-ai";
import { getCallSession } from "@/lib/cold-call-db";
import { callFailure, callId, callJson, readCallJson } from "../../_http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 100;
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request, 2048);
  if (invalid) return invalid;
  let id: string;
  try { id = await callId(context); } catch (error) { return callFailure(error); }
  const session = getCallSession(id);
  if (!session) return callJson({ error: "Session introuvable." }, 404);
  let body;
  try {
    body = callAiRequestSchema.parse(await readCallJson(request, 2048));
  } catch (error) { return callFailure(error); }
  if (session.revision !== body.expectedRevision) return callJson({ error: "La session a changé ; rechargez avant de réessayer.", code: "REVISION_CONFLICT", current: session }, 409);
  if (!(body.mode === "rules" && (body.action === "suggest" || body.action === "review")) && !callAiConfiguration().configured) return callJson({ error: callAiConfiguration().message, code: "AI_NOT_CONFIGURED" }, 503);
  try {
    return NextResponse.json(await runCallAssistant(id, body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Service IA indisponible.", code: "AI_UNAVAILABLE" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
