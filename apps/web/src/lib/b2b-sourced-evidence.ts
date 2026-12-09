import "server-only";

import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { getBodaccEventsBySiren } from "./bodacc-db";
import { getPublicGrantsBySiren } from "./public-grants-db";
import { getPublicOfficersBySiren } from "./public-officers-db";
import { getWebsiteEnrichmentsBySiren } from "./website-enrichment-db";

function publicUrl(value: string | null | undefined) {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

type SectorEvidence = {
  category: string;
  claim: string;
  url: string;
  referenceDate: string | null;
  source: string;
};
let sectorCache: {key:string; observedAt:string; companies:Record<string,SectorEvidence[]>} | undefined;

function sectorEvidence(siren: string) {
  const cwd = process.cwd();
  const root = cwd.replaceAll("\\","/").endsWith("/apps/web") ? resolve(cwd,"../..") : cwd;
  const path = resolve(root,"data/private/agro971-public-evidence.json");
  try {
    const stat = statSync(path);
    const key = `${path}:${stat.size}:${stat.mtimeMs}`;
    if (sectorCache?.key !== key) {
      const {schemaVersion,observedAt,companies} = JSON.parse(readFileSync(path,"utf8")) as {
        schemaVersion: number; observedAt:string; companies:Record<string,SectorEvidence[]>;
      };
      if (schemaVersion !== 1 || !companies || !Number.isFinite(Date.parse(observedAt))) return [];
      sectorCache = {key,observedAt,companies};
    }
    return (sectorCache.companies[siren] ?? []).slice(0,8).filter((entry) => publicUrl(entry.url))
      .map((entry) => ({...entry,observedAt:sectorCache!.observedAt}));
  } catch {
    return [];
  }
}

/** Reuse the local public sources already indexed by legal entity. */
export function registryEvidenceHints(siren: string) {
  const websites = (getWebsiteEnrichmentsBySiren(siren) ?? [])
    .filter((site) => site.fetch_status === "ok" && !site.meta_robots_restricted)
    .slice(0, 3)
    .map((site) => ({
      url: publicUrl(site.final_url ?? site.input_url), title: site.title,
      description: site.description?.slice(0,600), observedAt: site.fetched_at,
    })).filter((site) => site.url);
  const officers = (getPublicOfficersBySiren(siren,30) ?? [])
    .filter((officer) => officer.officer_type === "personne physique" && officer.role)
    .slice(0,10)
    .map((officer) => ({
      name: officer.display_name, officialRole: officer.role,
      url: publicUrl(officer.source_url), observedAt: officer.retrieved_at,
    })).filter((officer) => officer.url);
  const legalEvents = (getBodaccEventsBySiren(siren,6)?.rows ?? [])
    .map((event) => ({
      family: event.family_label, publishedAt: event.publication_date,
      url: publicUrl(event.source_url),
    })).filter((event) => event.url);
  const grantRecords = (getPublicGrantsBySiren(siren,5) ?? [])
    .map((grant) => ({
      authority:grant.awarding_authority, purpose:grant.purpose?.slice(0,600), awardDate:grant.convention_date,
      url:publicUrl(grant.dataset_url ?? grant.resource_url), license:grant.license_name,
    })).filter((grant) => grant.url);
  return { websites, officers, legalEvents, grantRecords, sectorEvidence:sectorEvidence(siren) };
}
