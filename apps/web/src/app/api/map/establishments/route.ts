import { NextRequest, NextResponse } from "next/server";
import { datasetMetadata, getJoinedEstablishments } from "@/data/establishment-store";
import { getEnterpriseMapData, getEnterpriseMetadata } from "@/lib/enterprise-db";
import { gridCluster, isInsideBBox, parseBBox } from "@/lib/geo";
import { getVerifiedCompanySirens } from "@/lib/moderation-db";
import { getOsmPresenceBySirens } from "@/lib/osm-business-db";
import { getWebsitePresenceBySirens } from "@/lib/website-enrichment-db";
import { mapDepartment } from "@/lib/map-territories";

function optionalCapitalAmount(value: string | null) {
  if (!value?.trim()) return undefined;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

function decorateWebPresence(features: Array<{ properties?: Record<string, unknown> }>) {
  const sirens = features
    .map((feature) => feature.properties?.siren)
    .filter((siren): siren is string => typeof siren === "string");
  const osm = getOsmPresenceBySirens(sirens);
  const websites = getWebsitePresenceBySirens(sirens);
  return features.map((feature) => {
    const siren = feature.properties?.siren;
    if (typeof siren !== "string") return feature;
    const summary = {
      websiteCount: (osm.get(siren)?.websiteCount ?? 0) + (websites.get(siren)?.websiteCount ?? 0),
      socialCount: (osm.get(siren)?.socialCount ?? 0) + (websites.get(siren)?.socialCount ?? 0)
    };
    return {
      ...feature,
      properties: {
        ...feature.properties,
        websitePresence: summary.websiteCount > 0,
        socialPresence: summary.socialCount > 0,
        websiteCount: summary.websiteCount,
        socialCount: summary.socialCount
      }
    };
  });
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const bbox = parseBBox(searchParams.get("bbox"));
  const department = mapDepartment(searchParams.get("departement"));
  const zoom = Number(searchParams.get("zoom") ?? 9);
  const sector = searchParams.get("sector") ?? "";
  const commune = searchParams.get("commune") ?? "";
  const verified = searchParams.get("verified") === "true";
  const workforceBand = searchParams.get("workforce") ?? "";
  const headOffice = searchParams.get("headOffice") === "true";
  const employer = searchParams.get("employer") === "true";
  const postalCode = searchParams.get("postalCode") ?? "";
  const nafCode = searchParams.get("naf") ?? "";
  const recent = searchParams.get("recent") === "true";
  const capitalMin = optionalCapitalAmount(searchParams.get("capitalMin"));
  const capitalMax = optionalCapitalAmount(searchParams.get("capitalMax"));

  if (!bbox) {
    return NextResponse.json({ error: "bbox invalide" }, { status: 400 });
  }

  const databaseResult = getEnterpriseMapData(bbox, zoom, { department, sector, commune, verified, workforceBand, headOffice, employer, postalCode, nafCode, recent, capitalMin, capitalMax });
  if (databaseResult) {
    const metadata = getEnterpriseMetadata();
    return NextResponse.json({
      type: "FeatureCollection",
      metadata: {
        resultCount: databaseResult.resultCount,
        clustered: databaseResult.clustered,
        source: metadata?.source,
        referenceDate: metadata?.source_reference_date
      },
      features: decorateWebPresence(databaseResult.features)
    }, {
      headers: { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" }
    });
  }

  const allEntries = department && department !== "971" ? [] : getJoinedEstablishments();
  const verifiedSirens = getVerifiedCompanySirens(allEntries.map((entry) => entry.company.siren));
  const visible = allEntries.filter((entry) => {
    if (!isInsideBBox(entry, bbox)) return false;
    if (sector && entry.secteurNormalise !== sector) return false;
    if (commune && entry.commune !== commune) return false;
    if (verified && !entry.company.verified && !verifiedSirens.has(entry.company.siren)) return false;
    return true;
  });

  const features = gridCluster(visible, zoom).map((result) => {
    if (result.type === "cluster") {
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [result.longitude, result.latitude] },
        properties: { kind: "cluster", count: result.count }
      };
    }
    const entry = result.item;
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [entry.longitude, entry.latitude] },
      properties: {
        kind: "establishment",
        id: entry.id,
        companyId: entry.companyId,
        siren: entry.company.siren,
        siret: entry.siret,
        name: entry.enseigne ?? entry.company.nomCommercial ?? entry.company.raisonSociale,
        sector: entry.secteurNormalise,
        commune: entry.commune,
        description: entry.company.descriptionCourte,
        verified: entry.company.verified || verifiedSirens.has(entry.company.siren),
        slug: entry.company.slug
      }
    };
  });

  return NextResponse.json({
    type: "FeatureCollection",
    metadata: {
      resultCount: visible.length,
      clustered: zoom < 10,
      source: datasetMetadata.source,
      referenceDate: datasetMetadata.referenceDate
    },
    features: decorateWebPresence(features)
  });
}
