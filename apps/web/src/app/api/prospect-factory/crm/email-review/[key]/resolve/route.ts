import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { resolveEmailDelivery } from "@/lib/prospect-email-review-db";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const inputSchema=z.object({deliveryId:z.string().uuid(),outcome:z.enum(["sent","not_sent"])}).strict();
export async function POST(request:NextRequest,context:{params:Promise<{key:string}>}) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  const invalid=validateProspectCrmMutation(request);
  if(invalid) return invalid;
  const key=z.string().regex(/^(outreach|copywriting|source):[0-9a-f-]{36}$/i).safeParse((await context.params).key);
  const input=inputSchema.safeParse(await request.json().catch(()=>null));
  if(!key.success || !input.success) return crmError("Vérification de l’envoi invalide.",422,"INVALID_EMAIL_DELIVERY_RESOLUTION");
  try {const delivery=resolveEmailDelivery(key.data,input.data.deliveryId,input.data.outcome);return NextResponse.json({state:delivery.state},{headers:{"Cache-Control":"no-store"}});}
  catch(error) {return emailReviewErrorResponse(error);}
}
