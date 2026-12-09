import { NextRequest, NextResponse } from "next/server";
import { PUBLIC_FINANCE_FIELDS, type PublicFinanceField } from "@/lib/public-finance-definitions";
import { getPublicFinanceColumnValues, parsePublicFinanceQuery, publicFinanceStatus } from "@/lib/public-finance-db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const fieldNames = new Set<PublicFinanceField>(PUBLIC_FINANCE_FIELDS.map(({ key }) => key));

export function GET(request: NextRequest) {
  if (!publicFinanceStatus().available) return NextResponse.json({ error: "Index indisponible." }, { status: 503 });
  try {
    const field = request.nextUrl.searchParams.get("field") as PublicFinanceField | null;
    if (!field || !fieldNames.has(field)) throw new Error("Colonne de valeurs invalide.");
    const search = request.nextUrl.searchParams.get("valueSearch") ?? "";
    const offset = Number.parseInt(request.nextUrl.searchParams.get("valueOffset") ?? "0", 10) || 0;
    const limit = Number.parseInt(request.nextUrl.searchParams.get("valueLimit") ?? "100", 10) || 100;
    const result = getPublicFinanceColumnValues(parsePublicFinanceQuery(request.nextUrl.searchParams), field, search, offset, limit);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Liste de valeurs invalide." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
}
