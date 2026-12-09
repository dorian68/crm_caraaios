import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
import { syncGmailSignature } from "@/lib/prospect-gmail";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  try {return NextResponse.json({mailbox:await syncGmailSignature()},{headers:{"Cache-Control":"no-store"}});}
  catch (error) {return emailReviewErrorResponse(error);}
}
