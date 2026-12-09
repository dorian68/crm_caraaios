import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { localMeetilyConnection } from "@/lib/cold-call-local-connector";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  // NextURL normalizes 127.0.0.1 to localhost; preserve the browser's actual host.
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host") || request.nextUrl.host;
  const requestOrigin = `${request.nextUrl.protocol}//${host}`;
  const origin = request.headers.get("origin");
  if (request.headers.get("sec-fetch-site") === "cross-site" || (origin && origin !== requestOrigin)) {
    return NextResponse.json({ error: "Origine de connexion locale refusée." }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(localMeetilyConnection(requestOrigin), { headers: { "Cache-Control": "private, no-store", "Cross-Origin-Resource-Policy": "same-origin" } });
}
