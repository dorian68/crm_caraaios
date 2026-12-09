import { NextRequest } from "next/server";
import { getMatchResults, getRun } from "@/lib/guad-employment-repository";
import { employmentError, employmentJson, employmentRequestContext } from "@/lib/guad-employment-http";

export async function GET(request: NextRequest, contextParam: { params: Promise<{ companyId: string }> }) {
  const authentication = employmentRequestContext(request);
  if (!authentication.ok) return authentication.response;
  const context = authentication.context;
  const { companyId } = await contextParam.params;
  const runId = new URL(request.url).searchParams.get("runId");
  if (!runId) return employmentError(context, "DOCUMENT_INVALID", "runId obligatoire pour borner les preuves", 422);
  if (!await getRun(context, runId)) return employmentError(context, "TENANT_SCOPE_VIOLATION", "Run introuvable ou hors scope", 404);
  const results = (await getMatchResults(context, runId)).filter((result) => result.companyId === companyId);
  if (!results.length) return employmentError(context, "INSUFFICIENT_EVIDENCE", "Entreprise absente de ce run", 404);
  const result = results[0];
  return employmentJson(context, { companyId, runId, companyName: result.companyName, activityStatus: result.activityStatus, evidence: result.evidence, signals: result.signals, unknowns: result.unknowns, contradictions: result.contradictions });
}
