import { NextRequest,NextResponse } from "next/server";
import { z } from "zod";
import { listCallPlaybooks,saveCallPlaybook } from "@/lib/cold-call-db";
import { callPlaybookSchema } from "@/lib/cold-call-domain";
import { callAuthorization,callFailure,callJson,readCallJson } from "../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function GET(request:NextRequest){const auth=callAuthorization(request);if(auth instanceof NextResponse)return auth;try{return callJson({playbooks:listCallPlaybooks()});}catch(error){return callFailure(error);}}
export async function POST(request:NextRequest){const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;try{const input=z.object({expectedVersion:z.number().int().nonnegative().optional(),playbook:callPlaybookSchema}).strict().parse(await readCallJson(request));return callJson({playbook:saveCallPlaybook(input.playbook,input.expectedVersion)},201);}catch(error){return callFailure(error);}}
