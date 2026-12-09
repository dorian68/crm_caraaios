import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { EmailReviewError, ensureEmailDeliveryActivity, findEmailDelivery, getEmailReviewCard, updateEmailReview, selectEmailSourceVariant, linkEmailSourceContact } from "@/lib/prospect-email-review-db";
import { refreshEmailSchedule, scheduleReviewedEmail } from "@/lib/prospect-email-schedule";
import { findEmailSchedule } from "@/lib/prospect-email-schedule-db";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const keySchema = z.string().regex(/^(outreach|copywriting|source):[0-9a-f-]{36}$/i);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const content = z.object({subject:z.string().max(2000),body:z.string().max(200000),recipientEmail:z.string().max(320),reviewNote:z.string().max(2000).optional()}).strict();
const updateSchema = z.discriminatedUnion("action",[
  z.object({expectedRevision:revision,action:z.enum(["review","ready","edit"]),content:content.optional()}).strict(),
  z.object({expectedRevision:revision,action:z.literal("variant"),variant:z.enum(["P4","P5","confirm_identity"])}).strict(),
  z.object({expectedRevision:revision,action:z.literal("link_contact"),contactId:z.string().uuid()}).strict()
]);
const gmailIdentifier=z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const correctedAddressRetry=z.object({originalDeliveryId:z.string().uuid(),dsnActivityId:z.string().uuid(),correctionActivityId:z.string().uuid()}).strict();
const sendSchema = z.object({expectedRevision:revision,scheduledAt:z.string().datetime().optional(),deliveryAt:z.string().datetime().optional(),replyToMessageId:gmailIdentifier.optional(),replyThreadId:gmailIdentifier.optional(),gmailDraftId:gmailIdentifier.optional(),action:z.literal("repair_activity").optional(),correctedAddressRetry:correctedAddressRetry.optional()}).strict()
  .refine(input=>!(input.scheduledAt && input.deliveryAt) && !(input.action && (input.deliveryAt || input.replyThreadId || input.replyToMessageId || input.gmailDraftId)) && Boolean(input.replyToMessageId)===Boolean(input.replyThreadId) && Boolean(input.replyThreadId)===Boolean(input.gmailDraftId),"Utilisez une seule date et fournissez ensemble le message, le fil et le brouillon Gmail de réponse.")
  .refine(input=>!input.correctedAddressRetry || Boolean(input.deliveryAt && !input.action && !input.scheduledAt && !input.replyToMessageId),
    "La reprise après rejet exige une date explicite et les preuves CRM correspondantes.");
type Context = {params:Promise<{key:string}>};
/** Recheck one decision without reloading the full queue or submitting it again. */
export async function GET(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const key = keySchema.safeParse((await context.params).key);
  if (!key.success) return crmError("Identifiant de l’e-mail invalide.",422,"INVALID_EMAIL_REVIEW");
  try {
    const schedule = findEmailSchedule(key.data);
    if (schedule && schedule.state !== "cancelled") await refreshEmailSchedule(key.data);
    return NextResponse.json({card:getEmailReviewCard(key.data)},{headers:{"Cache-Control":"no-store"}});
  } catch (error) { return emailReviewErrorResponse(error); }
}
export async function PATCH(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request,900000);
  if (invalid) return invalid;
  const key = keySchema.safeParse((await context.params).key);
  const input = updateSchema.safeParse(await request.json().catch(() => null));
  if (!key.success || !input.success) return crmError("Modification de l’e-mail invalide.",422,"INVALID_EMAIL_REVIEW");
  try {
    const data=input.data;
    const card=data.action === "variant" ? selectEmailSourceVariant(key.data,data.expectedRevision,data.variant)
      : data.action === "link_contact" ? linkEmailSourceContact(key.data,data.expectedRevision,data.contactId)
      : updateEmailReview(key.data,data.expectedRevision,data.action,data.content);
    return NextResponse.json({card},{headers:{"Cache-Control":"no-store"}});
  }
  catch (error) { return emailReviewErrorResponse(error); }
}
export async function POST(request: NextRequest, context: Context) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  const key = keySchema.safeParse((await context.params).key);
  const input = sendSchema.safeParse(await request.json().catch(() => null));
  if (!key.success || !input.success) return crmError("Validation de l’e-mail invalide.",422,"INVALID_EMAIL_REVIEW");
  try {
    if(input.data.action === "repair_activity") {
      const receipt=findEmailDelivery(key.data);
      if(!receipt || receipt.state!=="sent" || !receipt.providerMessageId) throw new EmailReviewError("Aucune confirmation Gmail ne permet de réparer cette activité.","EMAIL_DELIVERY_RECEIPT_REQUIRED");
      const delivery=ensureEmailDeliveryActivity(receipt);
      return NextResponse.json({sent:true,alreadySent:true,deliveryId:delivery.id},{headers:{"Cache-Control":"no-store"}});
    }
    const reply=input.data.replyToMessageId && input.data.replyThreadId && input.data.gmailDraftId ? {replyToMessageId:input.data.replyToMessageId,replyThreadId:input.data.replyThreadId,gmailDraftId:input.data.gmailDraftId} : undefined;
    const result = await scheduleReviewedEmail(key.data,input.data.expectedRevision,auth.role as "SUPER_ADMIN" | "DATA_ADMIN",input.data.scheduledAt,input.data.deliveryAt,reply,input.data.correctedAddressRetry);
    return NextResponse.json({scheduled:result.schedule.state === "scheduled",sent:result.schedule.state === "sent",alreadyScheduled:result.alreadyScheduled,schedule:result.schedule,card:result.card},{headers:{"Cache-Control":"no-store"}});
  }
  catch (error) { return emailReviewErrorResponse(error); }
}
