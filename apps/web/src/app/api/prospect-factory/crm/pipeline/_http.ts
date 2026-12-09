import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAdminActorId } from "@/lib/admin-auth";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { SalesPipelineConflictError, SalesPipelineInputError } from "@/lib/sales-pipeline-db";

export const noStore = { "Cache-Control": "no-store" };
export const pipelineIdSchema = z.string().uuid();
export type PipelineContext = { params: Promise<{ id: string }> };

export function authorizePipeline(request: NextRequest, mutation = false) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return { error: auth };
  if (mutation) { const error = validateProspectCrmMutation(request); if (error) return { error }; }
  return { actor: { actorId: getAdminActorId(request), actorRole: auth.role } };
}

export async function pipelineBody(request: NextRequest): Promise<unknown> {
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > 65_536) throw new SalesPipelineInputError("body", "Corps de requête trop volumineux.");
  try { return JSON.parse(text); } catch { throw new SalesPipelineInputError("body", "Corps JSON invalide."); }
}

export function pipelineError(error: unknown): NextResponse {
  if (error instanceof SalesPipelineConflictError) return crmError(error.message, 409, "VERSION_CONFLICT");
  if (error instanceof SalesPipelineInputError) return NextResponse.json({ error: error.message, field: error.field, code: "INVALID_PIPELINE" }, { status: 422, headers: noStore });
  if (error instanceof z.ZodError) return NextResponse.json({ error: "Données de l’affaire invalides.", issues: error.issues, code: "INVALID_PIPELINE" }, { status: 422, headers: noStore });
  console.error("Sales pipeline failed", error instanceof Error ? error.name : "UnknownError");
  return crmError("Le pipeline commercial n’est pas disponible. Réessayez dans un instant.", 503, "PIPELINE_FAILED");
}
