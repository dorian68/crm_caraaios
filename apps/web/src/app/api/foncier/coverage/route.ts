import { NextRequest } from "next/server";
import { listFoncierCommunes, listFoncierSources, withFoncierPublic } from "@/lib/foncier-db";
import { foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request); if (rejected) return rejected;
  try {
    const counts = withFoncierPublic(db => db.prepare("SELECT commune_code,COUNT(*) AS parcels,SUM(CASE WHEN building_state='unknown' THEN 1 ELSE 0 END) AS buildingsUnknown FROM foncier_current_parcels GROUP BY commune_code").all(), () => []);
    return foncierResponse({ communes: listFoncierCommunes(), counts, ...listFoncierSources() });
  } catch (error) { return foncierError(error); }
}
