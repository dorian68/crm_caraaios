import { NextResponse } from "next/server";
import { getCvMarketRun } from "@/lib/cv-market-store";

export async function GET(_request: Request, context: { params: Promise<{ runId: string }> }) {
  const { runId } = await context.params;
  const run = getCvMarketRun(runId);
  if (!run) return NextResponse.json({ error: "Run CV introuvable ou expiré" }, { status: 404 });
  return NextResponse.json(run, { headers: { "Cache-Control": "private, no-store" } });
}
