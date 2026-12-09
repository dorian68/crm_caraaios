import { NextRequest, NextResponse } from "next/server";
import { authorizeProspectCrm } from "@/lib/prospect-factory-crm-http";
import { listProspects } from "@/lib/prospect-factory-crm-db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  const auth = authorizeProspectCrm(request);
  if (auth instanceof NextResponse) return auth;
  const page = listProspects({
    query: (request.nextUrl.searchParams.get("q") ?? "").slice(0, 120),
    limit: 50,
  });
  return NextResponse.json(
    {
      companies: page.prospects.map((p) => ({
        companyId: p.id,
        companyName: p.snapshot.companyName,
        country: p.snapshot.country,
        status: p.qualification.status,
        contacts: p.contacts.length,
      })),
      total: page.total,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
