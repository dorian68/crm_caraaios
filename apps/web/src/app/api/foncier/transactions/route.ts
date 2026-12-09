import { NextRequest } from "next/server";
import { listFoncierTransactions } from "@/lib/foncier-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierTransactionSchema } from "@/lib/foncier-validation";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  const parsed = foncierTransactionSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return foncierResponse({ error: "Filtres de transactions invalides.", code: "INVALID_INPUT" }, 422);
  try { return foncierResponse(listFoncierTransactions(parsed.data)); } catch (error) { return foncierError(error); }
}
