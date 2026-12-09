import { NextRequest, NextResponse } from "next/server";
import { getProspectValuation, updateValuationSettings } from "@/lib/prospect-valuation-db";
import { authorizeValuation, noStore, valuationBody, valuationError } from "./_http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const auth = authorizeValuation(request); if (auth.error) return auth.error;
  try { return NextResponse.json(getProspectValuation(), { headers: noStore }); } catch (error) { return valuationError(error); }
}
export async function PATCH(request: NextRequest) {
  const auth = authorizeValuation(request, true); if (auth.error) return auth.error;
  try { return NextResponse.json(updateValuationSettings(await valuationBody(request), auth.actor), { headers: noStore }); }
  catch (error) { return valuationError(error); }
}
