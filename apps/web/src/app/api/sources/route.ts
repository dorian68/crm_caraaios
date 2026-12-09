import { NextResponse } from "next/server";
import { getProspectingSourceCatalog } from "@/lib/source-catalog";

export function GET() {
  const sources = getProspectingSourceCatalog();
  return NextResponse.json({
    sources,
    metadata: {
      active: sources.filter((source) => source.lifecycle === "active").length,
      partial: sources.filter((source) => source.lifecycle === "partial").length,
      planned: sources.filter((source) => source.lifecycle === "planned").length,
      policy: "Chaque signal doit conserver sa source, sa date, sa clé de jointure, sa licence et son niveau de confiance."
    }
  }, { headers: { "Cache-Control": "public, max-age=3600" } });
}
