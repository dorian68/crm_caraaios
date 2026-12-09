import { NextRequest, NextResponse } from "next/server";
import { getAdminActorId } from "@/lib/admin-auth";
import { authorizeProspectCrm, validateProspectCrmMutation } from "@/lib/prospect-factory-crm-http";
import { beginGmailConnection, GMAIL_STATE_COOKIE } from "@/lib/prospect-gmail";
import { emailReviewErrorResponse } from "@/lib/prospect-email-review-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const invalid = validateProspectCrmMutation(request);
  if (invalid) return invalid;
  try {
    const result = beginGmailConnection(request.nextUrl.origin,getAdminActorId(request)!);
    const response = NextResponse.json({url:result.url},{headers:{"Cache-Control":"no-store"}});
    response.cookies.set(GMAIL_STATE_COOKIE,result.cookie,{httpOnly:true,secure:request.nextUrl.protocol === "https:",sameSite:"lax",path:"/api/prospect-factory/crm/email-review/gmail",maxAge:600});
    return response;
  } catch (error) { return emailReviewErrorResponse(error); }
}
