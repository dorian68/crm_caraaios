import { NextRequest,NextResponse } from "next/server";
import { callSessionPatchSchema,deleteCallSession,patchCallSession } from "@/lib/cold-call-db";
import { getProspect,listProspectActivities } from "@/lib/prospect-factory-crm-db";
import { getCallPrompt } from "@/lib/cold-call-prompt";
import { callAuthorization,callFailure,callId,callJson,readCallJson,requireCall } from "../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
type Context={params:Promise<{id:string}>};
export async function GET(request:NextRequest,context:Context){const auth=callAuthorization(request);if(auth instanceof NextResponse)return auth;try{const session=requireCall(await callId(context));return callJson({session,prompt:getCallPrompt(session),prospect:getProspect(session.prospectId),activities:listProspectActivities(session.prospectId,20)});}catch(error){return callFailure(error);}}
export async function PATCH(request:NextRequest,context:Context){const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;try{return callJson({session:patchCallSession(await callId(context),callSessionPatchSchema.parse(await readCallJson(request)))});}catch(error){return callFailure(error);}}
export async function DELETE(request:NextRequest,context:Context){const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;try{return callJson(deleteCallSession(await callId(context)));}catch(error){return callFailure(error);}}
