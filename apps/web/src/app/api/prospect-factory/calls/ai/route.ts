import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { callAiConfiguration } from "@/lib/cold-call-ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json(callAiConfiguration(), { headers: { "Cache-Control": "no-store" } });
}
