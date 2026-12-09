import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm, crmError } from "@/lib/prospect-factory-crm-http";
import { readProspectingPerformance } from "@/lib/prospecting-performance";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;

  try {
    return NextResponse.json(await readProspectingPerformance(), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return crmError("Le relevé de prospection n’est pas encore disponible.", 503, "PERFORMANCE_SNAPSHOT_MISSING");
    }
    return crmError("Le relevé de prospection ne peut pas être chargé. Actualisez le relevé pour réessayer.", 503, "PERFORMANCE_SNAPSHOT_UNAVAILABLE");
  }
}
