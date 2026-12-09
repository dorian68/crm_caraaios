import { NextRequest,NextResponse } from "next/server";
import { z } from "zod";
import { launchNextCall } from "@/lib/cold-call-queue";
import { callAuthorization,callFailure,callJson,readCallJson } from "../../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function POST(request:NextRequest){const auth=callAuthorization(request,true,16384);if(auth instanceof NextResponse)return auth;try{const input=z.object({playbookId:z.string().min(1).max(100).optional()}).strict().parse(await readCallJson(request,16384));return callJson(launchNextCall(input.playbookId));}catch(error){return callFailure(error);}}
