import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createCallSession, listCallSessions } from "@/lib/cold-call-db";
import { callAuthorization,callFailure,callJson,readCallJson } from "./_http";
export const dynamic="force-dynamic";
export const runtime="nodejs";
export async function GET(request:NextRequest) {
  const auth=callAuthorization(request);if(auth instanceof NextResponse)return auth;
  try {const id=z.string().uuid().parse(request.nextUrl.searchParams.get("prospectId"));return callJson({sessions:listCallSessions(id)});}catch(error){return callFailure(error);}
}
export async function POST(request:NextRequest) {
  const auth=callAuthorization(request,true);if(auth instanceof NextResponse)return auth;
  try {const input=z.object({prospectId:z.string().uuid(),contactId:z.string().uuid(),requestId:z.string().min(1).max(200),playbookId:z.string().max(100).optional()}).strict().parse(await readCallJson(request));return callJson({session:createCallSession(input)},201);}catch(error){return callFailure(error);}
}
