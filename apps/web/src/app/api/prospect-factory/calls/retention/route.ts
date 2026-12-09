import { NextRequest,NextResponse } from "next/server";
import { getCallRetentionStatus } from "@/lib/cold-call-db";
import { callAuthorization,callFailure,callJson } from "../_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function GET(request:NextRequest){const auth=callAuthorization(request);if(auth instanceof NextResponse)return auth;try{return callJson(getCallRetentionStatus());}catch(error){return callFailure(error);}}
