import { NextRequest, NextResponse } from "next/server";
import { getAdminActorId } from "@/lib/admin-auth";
import { finishGmailConnection, GMAIL_STATE_COOKIE, verifyGmailState } from "@/lib/prospect-gmail";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  let connected = false;
  try {
    // The main admin cookie is SameSite=Strict and is absent on Google's
    // cross-site return. The signed, short-lived, HttpOnly OAuth cookie proves
    // that an authorized administrator initiated this connection.
    const verifier = verifyGmailState(request.cookies.get(GMAIL_STATE_COOKIE)?.value,request.nextUrl.searchParams.get("state"),getAdminActorId(request));
    const code = request.nextUrl.searchParams.get("code");
    if (code && !request.nextUrl.searchParams.has("error")) { await finishGmailConnection(request.nextUrl.origin,code,verifier); connected = true; }
  } catch { /* Never echo OAuth codes, credentials or provider messages into the URL. */ }
  const url = new URL("/prospects",request.nextUrl.origin);
  url.search = new URLSearchParams({workspace:"tracking",crmView:"emails",gmail:connected ? "connected" : "failed"}).toString();
  const response = NextResponse.redirect(url,303);
  response.headers.set("Cache-Control","no-store");
  response.headers.set("Referrer-Policy","no-referrer");
  response.cookies.set(GMAIL_STATE_COOKIE,"",{httpOnly:true,secure:request.nextUrl.protocol === "https:",sameSite:"lax",path:"/api/prospect-factory/crm/email-review/gmail",maxAge:0});
  return response;
}
