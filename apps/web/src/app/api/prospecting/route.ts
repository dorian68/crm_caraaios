import { NextRequest, NextResponse } from "next/server";
import { getEnterpriseFilterOptions, searchProspectingDatabase } from "@/lib/enterprise-db";
import { parseNaturalSearchIntent } from "@/lib/search-query";

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q") ?? "";
  const sector = request.nextUrl.searchParams.get("sector") ?? "";
  const commune = request.nextUrl.searchParams.get("commune") ?? "";
  const options = getEnterpriseFilterOptions();
  const intent = parseNaturalSearchIntent(query, options ?? undefined);
  const intentTerms = intent.terms.filter((term) => !["recrut", "recrutement", "embauche", "emploi", "recent", "recente", "nouvel", "nouvelle", "siege", "social"].includes(term));
  const limitValue = Number(request.nextUrl.searchParams.get("limit") ?? "60");
  const limit = Number.isFinite(limitValue) ? Math.min(100, Math.max(1, Math.floor(limitValue))) : 60;
  const results = searchProspectingDatabase(intentTerms.join(" "), {
    sector: sector || intent.sector || undefined,
    commune: commune || intent.commune || undefined,
    postalCode: intent.postalCode ?? undefined,
    workforceBand: intent.workforceBand ?? undefined,
    recent: intent.recent,
    employer: intent.employer,
    headOffice: intent.headOffice
  }, limit);
  if (results === null) return NextResponse.json({ error: "Index territorial indisponible" }, { status: 503 });
  return NextResponse.json({
    results,
    metadata: {
      resultCount: results.length,
      limit,
      limited: results.length === limit,
      source: "Stock SIRENE local filtré par établissement actif",
      interpretation: intent,
      dataPolicy: "Les contraintes sans donnée correspondante restent neutres ; une absence d'information ne disqualifie pas une TPE/PME."
    }
  }, { headers: { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" } });
}
