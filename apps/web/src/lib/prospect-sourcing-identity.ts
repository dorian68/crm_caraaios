import "server-only";

import type { DatabaseSync } from "node:sqlite";
import type { SourcingCrmMatch, SourcingTerritory } from "./prospect-sourcing-contract";

type CrmIdentity = {
  id: string;
  siren: string | null;
  siret: string | null;
  warehouse_id: string | null;
  dedupe_key: string | null;
  account_key: string | null;
  company_name: string;
  commercial_name: string | null;
  territory: string | null;
  region: string | null;
  city: string | null;
  website: string | null;
  source_website: string | null;
};

type CandidateIdentity = {
  siren: string;
  companyName: string;
  companyAlias?: string | null;
  establishmentAlias?: string | null;
  territory: SourcingTerritory;
  city: string;
  website?: string | null;
};

const key = (value: string | null | undefined) => (value ?? "").normalize("NFD")
  .replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae")
  .replace(/[^\p{L}\p{N}]/gu, "");
const genericNames = new Set(["entrepreneurindividuel", "entrepriseindividuelle", "personnephysique",
  "nomnonrenseigne", "nonrenseigne", "inconnu", "societe", "entreprise", "independant"]);
const meaningful = (value: string | null | undefined) => {
  const normalized = key(value);
  return normalized.length >= 5 && !genericNames.has(normalized) ? normalized : "";
};
const territories = new Map<string, SourcingTerritory>([
  ["guadeloupe", "971"], ["971", "971"], ["gp", "971"],
  ["martinique", "972"], ["972", "972"], ["mq", "972"],
  ["guyane", "973"], ["guyanefrancaise", "973"], ["973", "973"], ["gf", "973"],
]);

function siren(row: CrmIdentity) {
  if (row.siren && /^\d{9}$/.test(row.siren)) return row.siren;
  if (row.siret && /^\d{14}$/.test(row.siret)) return row.siret.slice(0, 9);
  for (const id of [row.account_key, row.dedupe_key, row.warehouse_id]) {
    const match = id?.match(/^(?:map:)?(?:FR:)?(?:SIREN:(\d{9})|SIRET:(\d{9})\d{5})$/i);
    if (match) return match[1] ?? match[2];
  }
  return null;
}

const sharedDomains = ["linkedin.com", "facebook.com", "instagram.com", "pagesjaunes.fr",
  "annuaire-entreprises.data.gouv.fr", "pappers.fr", "google.com", "google.fr", "wixsite.com",
  "wordpress.com", "blogspot.com"];

function host(value: string | null | undefined) {
  if (!value) return "";
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    const name = url.hostname.replace(/^www\./, "");
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    if (sharedDomains.some((shared) => name === shared || name.endsWith(`.${shared}`))) return "";
    return name;
  } catch {
    return "";
  }
}

/** Un seul parcours CRM par page. Les fiches avec un autre SIREN sont des entités distinctes. */
export function sourcingIdentityIndex(db: DatabaseSync) {
  const rows = db.prepare(`SELECT id,siren,siret,warehouse_id,dedupe_key,account_key,company_name,commercial_name,
    territory,region,city,website,source_website FROM prospect_factory_prospects ORDER BY id`).all() as CrmIdentity[];
  const bySiren = new Map<string, string[]>();
  const byName = new Map<string, CrmIdentity[]>();
  for (const row of rows) {
    const identifier = siren(row);
    if (identifier) {
      bySiren.set(identifier, [...(bySiren.get(identifier) ?? []), row.id]);
      continue;
    }
    for (const name of new Set([meaningful(row.company_name), meaningful(row.commercial_name)].filter(Boolean))) {
      byName.set(name, [...(byName.get(name) ?? []), row]);
    }
  }
  return (candidate: CandidateIdentity): SourcingCrmMatch | null => {
    const exact = bySiren.get(candidate.siren);
    if (exact) return { kind: "siren", companyId: exact.length === 1 ? exact[0] : null };
    const names = [candidate.companyName, candidate.companyAlias, candidate.establishmentAlias].map(meaningful).filter(Boolean);
    const candidates = new Map(names.flatMap((name) => byName.get(name) ?? []).map((row) => [row.id, row]));
    const city = key(candidate.city);
    const domain = host(candidate.website);
    const matching = [...candidates.values()].flatMap<{ row: CrmIdentity; kind: "name_domain" | "name_commune" }>((row) => {
      if (domain && [host(row.website), host(row.source_website)].includes(domain)) return [{ row, kind: "name_domain" as const }];
      const location = territories.get(key(row.territory)) ?? territories.get(key(row.region));
      if (location === candidate.territory && city && city === key(row.city)) return [{ row, kind: "name_commune" as const }];
      return [];
    });
    if (!matching.length) {
      // Some old imports have an exact local brand but no commune. Reserve the
      // candidate for review until a city or an official domain corroborates it.
      const incomplete = [...candidates.values()].some((row) =>
        (territories.get(key(row.territory)) ?? territories.get(key(row.region))) === candidate.territory
        && (!city || !key(row.city)));
      return incomplete ? { kind: "ambiguous", companyId: null } : null;
    }
    if (matching.length > 1) return { kind: "ambiguous", companyId: null };
    return { kind: matching[0].kind, companyId: matching[0].row.id };
  };
}
