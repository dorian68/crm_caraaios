import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { crmIdSchema } from "@/app/api/prospect-factory/crm/_schemas";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import {
  createProspectEmailDraft,
  getProspect,
  listProspectEmailDrafts,
  ProspectCrmInputError
} from "@/lib/prospect-factory-crm-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const emailContentSchema = z.object({
  subject: z.string().trim().min(1).max(2_000),
  body: z.string().max(200_000),
  contactId: crmIdSchema.nullable().optional()
}).strict();

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const id = crmIdSchema.safeParse((await context.params).id);
  if (!id.success) return crmError("Identifiant de prospect invalide.", 400, "INVALID_PROSPECT_ID");

  try {
    if (!getProspect(id.data)) return crmError("Prospect suivi introuvable.", 404, "TRACKED_PROSPECT_NOT_FOUND");
    return NextResponse.json({ drafts: listProspectEmailDrafts(id.data) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Prospect CRM email drafts list failed", error instanceof Error ? error.name : "UnknownError");
    return crmError("Les brouillons d’e-mail n’ont pas pu être chargés.", 503, "CRM_EMAIL_DRAFTS_LIST_FAILED");
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalidMutation = validateProspectCrmMutation(request, 900_000);
  if (invalidMutation) return invalidMutation;
  const id = crmIdSchema.safeParse((await context.params).id);
  if (!id.success) return crmError("Identifiant de prospect invalide.", 400, "INVALID_PROSPECT_ID");
  const parsed = emailContentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return crmError("Le brouillon d’e-mail est invalide.", 422, "INVALID_EMAIL_DRAFT");

  try {
    const draft = createProspectEmailDraft(id.data, parsed.data);
    if (!draft) return crmError("Prospect suivi introuvable.", 404, "TRACKED_PROSPECT_NOT_FOUND");
    return NextResponse.json({ draft }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ProspectCrmInputError) return crmError(error.message, 422, "INVALID_EMAIL_DRAFT");
    console.error("Prospect CRM email draft create failed", error instanceof Error ? error.name : "UnknownError");
    return crmError("Le brouillon d’e-mail n’a pas pu être enregistré.", 503, "CRM_EMAIL_DRAFT_CREATE_FAILED");
  }
}
