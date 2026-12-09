import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ColdCallError, getCallSession } from "@/lib/cold-call-db";
import { authorizeProspectCrm, crmError, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";

export function callAuthorization(request:NextRequest,mutation=false,maximumBytes=900000) {
  const auth=authorizeProspectCrm(request);
  if(auth instanceof NextResponse) return auth;
  if(mutation) {const invalid=validateProspectCrmMutation(request,maximumBytes);if(invalid)return invalid;}
  return auth;
}
export function callJson(value:unknown,status=200) {return NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});}
export async function readCallJson(request:NextRequest,maximumBytes=900000) {
  const reader=request.body?.getReader();
  if(!reader) throw new ColdCallError("Corps JSON manquant.",400,"JSON_REQUIRED");
  let size=0;const chunks:Uint8Array[]=[];
  while(true) { const {done,value}=await reader.read(); if(done)break;size+=value.byteLength;if(size>maximumBytes){await reader.cancel();throw new ColdCallError("Requête trop volumineuse.",413,"PAYLOAD_TOO_LARGE");}chunks.push(value); }
  try {return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;}catch{throw new ColdCallError("Corps JSON invalide.",400,"INVALID_JSON");}
}
export function callFailure(error:unknown) {
  if(error instanceof ColdCallError)return callJson({error:error.message,code:error.code,...(error.current?{current:error.current}:{})},error.status);
  if(error instanceof z.ZodError)return crmError("Données de l’appel invalides : "+error.issues.map(i=>i.path.join(".")+" "+i.message).join(" ; ").slice(0,1200),422,"INVALID_CALL_INPUT");
  console.error("Cold call request failed",error instanceof Error?error.name:"UnknownError");
  return crmError("L’opération n’a pas abouti. Rechargez la session puis réessayez.",503,"CALL_OPERATION_FAILED");
}
export async function callId(context:{params:Promise<{id:string}>}) {
  const {id}=await context.params;
  if(!z.string().uuid().safeParse(id).success)throw new ColdCallError("Identifiant d’appel invalide.",400,"INVALID_CALL_ID");
  return id;
}
export function requireCall(id:string) {
  const session=getCallSession(id);
  if(!session)throw new ColdCallError("Session d’appel introuvable.",404,"CALL_NOT_FOUND");
  return session;
}
