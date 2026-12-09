import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { updateProspectValuation } from "@/lib/prospect-valuation-db";
import { authorizeValuation, noStore, valuationBody, valuationError } from "../_http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const auth = authorizeValuation(request, true); if (auth.error) return auth.error;
  try { return NextResponse.json(updateProspectValuation(z.string().uuid().parse((await context.params).id), await valuationBody(request), auth.actor), { headers: noStore }); }
  catch (error) { return valuationError(error); }
}
