import { NextRequest,NextResponse } from "next/server";
import { z } from "zod";
import { closeCallSession } from "@/lib/cold-call-db";
import { callReviewSchema } from "@/lib/cold-call-domain";
import { callAuthorization,callFailure,callId,callJson,readCallJson } from "../../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function POST(request:NextRequest,context:{params:Promise<{id:string}>}){const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;try{const input=z.object({expectedRevision:z.number().int().positive(),review:callReviewSchema}).strict().parse(await readCallJson(request));return callJson({session:closeCallSession(await callId(context),input,auth.role)});}catch(error){return callFailure(error);}}
