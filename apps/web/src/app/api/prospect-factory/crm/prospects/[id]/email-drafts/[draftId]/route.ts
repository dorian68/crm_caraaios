import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { crmIdSchema } from "@/app/api/prospect-factory/crm/_schemas";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import {
  appendProspectEmailDraftVersion,
  ProspectCrmInputError,
  ProspectEmailDraftVersionConflictError
} from "@/lib/prospect-factory-crm-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string; draftId: string }> };

const emailContentSchema = z.object({
  subject: z.string().trim().min(1).max(2_000),
  body: z.string().max(200_000),
  contactId: crmIdSchema.nullable().optional()
}).strict();
const appendSchema = z.object({
  expectedVersion: z.number().int().min(1),
  ...emailContentSchema.shape
}).strict();
const restoreSchema = z.object({
  expectedVersion: z.number().int().min(1),
  restoreVersion: z.number().int().min(1)
}).strict();

export async function PATCH(request: NextRequest, context: RouteContext) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalidMutation = validateProspectCrmMutation(request, 900_000);
  if (invalidMutation) return invalidMutation;
  const params = await context.params;
  const id = crmIdSchema.safeParse(params.id);
  const draftId = crmIdSchema.safeParse(params.draftId);
  if (!id.success || !draftId.success) return crmError("Identifiant de brouillon invalide.", 400, "INVALID_EMAIL_DRAFT_ID");
  const body = await request.json().catch(() => null);
  const parsed = appendSchema.safeParse(body);
  const restore = restoreSchema.safeParse(body);
  if (!parsed.success && !restore.success) return crmError("La nouvelle version de l’e-mail est invalide.", 422, "INVALID_EMAIL_DRAFT_VERSION");

  try {
    const draft = parsed.success
      ? appendProspectEmailDraftVersion(id.data, draftId.data, {
          expectedVersion: parsed.data.expectedVersion,
          content: parsed.data
        })
      : appendProspectEmailDraftVersion(id.data, draftId.data, {
          expectedVersion: restore.data!.expectedVersion,
          restoreVersion: restore.data!.restoreVersion
        });
    if (!draft) return crmError("Brouillon introuvable pour cette entreprise.", 404, "EMAIL_DRAFT_NOT_FOUND");
    return NextResponse.json({ draft }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ProspectEmailDraftVersionConflictError) {
      return NextResponse.json({
        error: "Ce brouillon a été modifié dans une autre fenêtre. Rechargez son historique avant d’enregistrer.",
        code: "EMAIL_DRAFT_VERSION_CONFLICT",
        currentVersion: error.currentVersion
      }, { status: 409, headers: { "Cache-Control": "no-store" } });
    }
    if (error instanceof ProspectCrmInputError) return crmError(error.message, 422, "INVALID_EMAIL_DRAFT_VERSION");
    console.error("Prospect CRM email draft version append failed", error instanceof Error ? error.name : "UnknownError");
    return crmError("La nouvelle version de l’e-mail n’a pas pu être enregistrée.", 503, "CRM_EMAIL_DRAFT_VERSION_FAILED");
  }
}
