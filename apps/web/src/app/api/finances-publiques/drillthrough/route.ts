import { NextRequest, NextResponse } from "next/server";
import { getPublicFinanceDrillthrough, parsePublicFinanceDrillthroughQuery, publicFinanceStatus } from "@/lib/public-finance-db";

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
    const result = getPublicFinanceDrillthrough(parsePublicFinanceDrillthroughQuery(request.nextUrl.searchParams));
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Drill-through invalide." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
