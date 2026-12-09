import { NextRequest,NextResponse } from "next/server";
import { importCallTranscript } from "@/lib/cold-call-db";
import { transcriptImportSchema } from "@/lib/cold-call-domain";
import { callAuthorization,callFailure,callId,callJson,readCallJson } from "../../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function POST(request:NextRequest,context:{params:Promise<{id:string}>}){const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;try{return callJson({session:importCallTranscript(await callId(context),transcriptImportSchema.parse(await readCallJson(request)))});}catch(error){return callFailure(error);}}
