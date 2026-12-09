import { NextRequest, NextResponse } from "next/server";
import { getPublicFinanceDashboard, parsePublicFinanceQuery, publicFinanceStatus } from "@/lib/public-finance-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: NextRequest) {
  const status = publicFinanceStatus();
  if (!status.available) {
    return NextResponse.json({
      error: "L’index analytique des balances 2025 n’est pas encore disponible.",
      importCommand: "npm run import:public-finance"
    }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const dashboard = getPublicFinanceDashboard(parsePublicFinanceQuery(request.nextUrl.searchParams));
    return NextResponse.json(dashboard, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Requête analytique invalide." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}

