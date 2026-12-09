import { NextRequest, NextResponse } from "next/server";
import { getPublicFinanceRows, parsePublicFinanceQuery, publicFinanceStatus } from "@/lib/public-finance-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: NextRequest) {
  if (!publicFinanceStatus().available) return NextResponse.json({ error: "Index indisponible." }, { status: 503 });
  try {
    return NextResponse.json(getPublicFinanceRows(parsePublicFinanceQuery(request.nextUrl.searchParams)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Requête de grille invalide." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
