import { NextRequest,NextResponse } from "next/server";
import { callQueueActionSchema,updateCallQueue } from "@/lib/cold-call-queue";
import { callAuthorization,callFailure,callId,callJson,readCallJson } from "../../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function PATCH(request:NextRequest,context:{params:Promise<{id:string}>}){const auth=callAuthorization(request,true,16384);if(auth instanceof NextResponse)return auth;try{return callJson(updateCallQueue(await callId(context),callQueueActionSchema.parse(await readCallJson(request,16384))));}catch(error){return callFailure(error);}}
