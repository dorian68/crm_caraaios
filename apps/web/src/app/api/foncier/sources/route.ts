import { NextRequest } from "next/server";
import { listFoncierSources } from "@/lib/foncier-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  const commune = request.nextUrl.searchParams.get("commune");
  if (commune && !/^971\d{2}$/.test(commune)) return foncierResponse({ error: "Code INSEE invalide.", code: "INVALID_INPUT" }, 422);
  try { return foncierResponse(listFoncierSources(commune || undefined)); } catch (error) { return foncierError(error); }
}
