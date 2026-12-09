import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
import { applyEmailListEntry, searchEmailList } from "@/lib/prospect-email-list";

export const dynamic="force-dynamic";
export const runtime="nodejs";
const keySchema=z.string().regex(/^(outreach|copywriting|source):[0-9a-f-]{36}$/i);
const revision=z.string().regex(/^[0-9a-f]{64}$/);
const schema=z.discriminatedUnion("action",[
  z.object({action:z.literal("search"),expectedRevision:revision,query:z.string().trim().max(160).optional()}).strict(),
  z.object({action:z.literal("use"),expectedRevision:revision,entryId:z.string().uuid()}).strict()
]);
export async function POST(request:NextRequest,context:{params:Promise<{key:string}>}) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  const invalid=validateProspectCrmMutation(request);
  if(invalid) return invalid;
  const key=keySchema.safeParse((await context.params).key);
  const input=schema.safeParse(await request.json().catch(()=>null));
  if(!key.success || !input.success) return crmError("Recherche dans la liste invalide.",422,"INVALID_EMAIL_LIST_SEARCH");
  try {
    const data=input.data;
    return NextResponse.json(data.action==="search" ? searchEmailList(key.data,data.expectedRevision,data.query,auth.role)
      : {card:applyEmailListEntry(key.data,data.expectedRevision,data.entryId,auth.role),applied:true,message:"Adresse de votre liste ajoutée au destinataire."},{headers:{"Cache-Control":"no-store"}});
  } catch(error) {return emailReviewErrorResponse(error);}
}
