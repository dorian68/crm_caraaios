import { NextRequest, NextResponse } from "next/server";
import { iteratePublicFinanceDrillthroughRows, parsePublicFinanceDrillthroughQuery, publicFinanceStatus } from "@/lib/public-finance-db";
import { publicFinanceCsvHeader, publicFinanceCsvRow } from "@/lib/public-finance-export";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: NextRequest) {
  if (!publicFinanceStatus().available) return NextResponse.json({ error: "Index indisponible." }, { status: 503 });
  const query = parsePublicFinanceDrillthroughQuery(request.nextUrl.searchParams);
  const iterator = iteratePublicFinanceDrillthroughRows(query);
  if (!iterator) return NextResponse.json({ error: "Index indisponible." }, { status: 503 });
  const encoder = new TextEncoder();
  let headerSent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      let output = "";
      if (!headerSent) {
        output += publicFinanceCsvHeader();
        headerSent = true;
      }
      for (let index = 0; index < 250; index += 1) {
        const next = iterator.next();
        if (next.done) {
          if (output) controller.enqueue(encoder.encode(output));
          controller.close();
          return;
        }
        output += publicFinanceCsvRow(next.value);
      }
      controller.enqueue(encoder.encode(output));
    },
    cancel() { iterator.return?.(); }
  });
  return new NextResponse(stream, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=balances-publiques-2025-drillthrough-enrichi.csv",
      "X-Content-Type-Options": "nosniff"
    }
  });
}
