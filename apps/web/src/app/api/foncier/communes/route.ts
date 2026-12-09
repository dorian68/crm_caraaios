import { NextRequest } from "next/server";
import { listFoncierCommunes } from "@/lib/foncier-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  try { return foncierResponse({ communes: listFoncierCommunes() }); } catch (error) { return foncierError(error); }
}
