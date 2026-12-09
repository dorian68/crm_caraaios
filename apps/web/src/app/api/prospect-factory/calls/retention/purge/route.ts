import { NextRequest,NextResponse } from "next/server";
import { z } from "zod";
import { purgeExpiredCallSessions } from "@/lib/cold-call-db";
import { callAuthorization,callFailure,callJson,readCallJson } from "../../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function POST(request:NextRequest){const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;try{const input=z.object({before:z.string().datetime({offset:true}).optional()}).strict().parse(await readCallJson(request));return callJson({deleted:purgeExpiredCallSessions(input.before)});}catch(error){return callFailure(error);}}
