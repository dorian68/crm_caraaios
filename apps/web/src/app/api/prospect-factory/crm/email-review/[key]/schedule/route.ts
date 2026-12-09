import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { EmailReviewError, getEmailReviewCard } from "@/lib/prospect-email-review-db";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
import { cancelEmailSchedule, refreshEmailSchedule } from "@/lib/prospect-email-schedule";

export const dynamic="force-dynamic";
export const runtime="nodejs";
const keySchema=z.string().regex(/^(outreach|copywriting|source):[0-9a-f-]{36}$/i);
const cancelSchema=z.object({expectedRevision:z.string().regex(/^[0-9a-f]{64}$/)}).strict();
type Context={params:Promise<{key:string}>};
export async function GET(request:NextRequest,context:Context) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  const key=keySchema.safeParse((await context.params).key);
  if(!key.success) return crmError("Programmation invalide.",422,"INVALID_EMAIL_SCHEDULE");
  try {const schedule=await refreshEmailSchedule(key.data);return NextResponse.json({schedule,card:getEmailReviewCard(key.data)},{headers:{"Cache-Control":"no-store"}});}
  catch(error) {return emailReviewErrorResponse(error);}
}
export async function DELETE(request:NextRequest,context:Context) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  const invalid=validateProspectCrmMutation(request);
  if(invalid) return invalid;
  const key=keySchema.safeParse((await context.params).key);
  const input=cancelSchema.safeParse(await request.json().catch(()=>null));
  if(!key.success || !input.success) return crmError("Programmation invalide.",422,"INVALID_EMAIL_SCHEDULE");
  try {
    if(getEmailReviewCard(key.data).revision!==input.data.expectedRevision) throw new EmailReviewError("La programmation a changé. Actualisez la carte avant de l’annuler.","EMAIL_SCHEDULE_CONFLICT");
    const schedule=await cancelEmailSchedule(key.data);return NextResponse.json({cancelled:true,schedule,card:getEmailReviewCard(key.data)},{headers:{"Cache-Control":"no-store"}});
  }
  catch(error) {return emailReviewErrorResponse(error);}
}
