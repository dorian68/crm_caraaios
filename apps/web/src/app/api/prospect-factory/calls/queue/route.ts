import { NextRequest,NextResponse } from "next/server";
import { callQueueAddSchema,enqueueCall,listCallQueue } from "@/lib/cold-call-queue";
import { callAuthorization,callFailure,callJson,readCallJson } from "../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function GET(request:NextRequest){const auth=callAuthorization(request);if(auth instanceof NextResponse)return auth;try{return callJson(listCallQueue());}catch(error){return callFailure(error);}}
export async function POST(request:NextRequest){const auth=callAuthorization(request,true,16384);if(auth instanceof NextResponse)return auth;try{return callJson(enqueueCall(callQueueAddSchema.parse(await readCallJson(request,16384))),201);}catch(error){return callFailure(error);}}
