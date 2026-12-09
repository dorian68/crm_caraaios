import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
import { emailListStatus, importEmailList, previewEmailList } from "@/lib/prospect-email-list";

export const dynamic="force-dynamic";
export const runtime="nodejs";
const schema=z.object({action:z.enum(["preview","import"]),name:z.string().trim().min(1).max(180),content:z.string().min(1).max(600_000)}).strict();
export async function GET(request:NextRequest) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  try {return NextResponse.json({status:emailListStatus()},{headers:{"Cache-Control":"no-store"}});}
  catch(error) {return emailReviewErrorResponse(error);}
}
export async function POST(request:NextRequest) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  const invalid=validateProspectCrmMutation(request,900_000);
  if(invalid) return invalid;
  const input=schema.safeParse(await request.json().catch(()=>null));
  if(!input.success) return crmError("Liste invalide. Indiquez son nom et son contenu (600 Ko maximum).",422,"INVALID_EMAIL_LIST");
  try {
    const {name,content,action}=input.data;
    return NextResponse.json(action==="preview" ? {preview:previewEmailList(content).preview} : importEmailList(name,content),{headers:{"Cache-Control":"no-store"}});
  } catch(error) {return emailReviewErrorResponse(error);}
}
