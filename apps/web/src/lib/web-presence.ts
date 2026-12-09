import "server-only";

import { getAllCompanyDeclaredOverrides } from "@/lib/moderation-db";
import { getEnterpriseWebPresenceBase, type EnterpriseRow } from "@/lib/enterprise-db";
import { getAllOsmBusinessProfiles } from "@/lib/osm-business-db";
import { getAllAuthorizedRnaWebsites } from "@/lib/rna-association-db";
import { getAllWebsiteEnrichments } from "@/lib/website-enrichment-db";
import { getAllWebDiscoveryCandidates, getAllWebDiscoveryRuns } from "@/lib/web-discovery-db";

export type WebPresenceStatus = "complete" | "site_only" | "social_only" | "missing";

export type WebPresenceCandidate = {
  siren: string;
  siret: string;
  name: string;
  legalName: string;
  commune: string;
  sector: string;
  nafCode: string;
  address: string;
  description: string;
  url: string;
  websiteUrls: string[];
  socialProfiles: Array<{ platform: string; url: string }>;
  sources: string[];
  sourceReferenceDate: string | null;
  freshnessDays: number | null;
  status: WebPresenceStatus;
  priorityScore: number;
  priorityBand: "high" | "normal" | "low";
  priorityReasons: string[];
  isHeadOffice: boolean;
  employer: boolean;
  workforceBand: string | null;
  workforceYear: number | null;
  searchStatus: "confirmed" | "probable" | "not_found" | "not_searched" | "error";
  searchProvider: string | null;
  searchUrl: string | null;
  searchEvidence: Array<{ title: string | null; url: string; status: string }>;
};

export type WebPresenceQueue = {
  generatedAt: string;
  summary: {
    totalCompanies: number;
    complete: number;
    siteOnly: number;
    socialOnly: number;
    missing: number;
    identified: number;
    coverageRate: number;
    searched: number;
    searchConfirmed: number;
    searchProbable: number;
    searchNotFound: number;
    searchErrors: number;
    notSearched: number;
  };
  results: WebPresenceCandidate[];
};

type MutablePresence = {
  websiteUrls: Set<string>;
  socialProfiles: Map<string, { platform: string; url: string }>;
  sources: Set<string>;
  dates: string[];
};

let cache: { generatedAt: string; candidates: WebPresenceCandidate[] } | null = null;

function emptyPresence(): MutablePresence {
  return { websiteUrls: new Set<string>(), socialProfiles: new Map<string, { platform: string; url: string }>(), sources: new Set<string>(), dates: [] };
}

function slugify(value: string) {
  return value.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function safeUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function platformFor(value: string) {
  const hostname = new URL(value).hostname.toLowerCase().replace(/^www\./, "");
  if (hostname.includes("facebook.")) return "facebook";
  if (hostname.includes("instagram.")) return "instagram";
  if (hostname.includes("linkedin.")) return "linkedin";
  if (hostname.includes("tiktok.")) return "tiktok";
  if (hostname.includes("youtube.")) return "youtube";
  return "réseau social";
}

function parseJsonObject(value: string | null | undefined) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function dateValue(value: string | null | undefined) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? null : timestamp;
}

function latestDate(values: string[]) {
  return values.filter((value) => dateValue(value) !== null).sort((left, right) => (dateValue(right) ?? 0) - (dateValue(left) ?? 0))[0] ?? null;
}

function daysSince(value: string | null) {
  const timestamp = dateValue(value);
  if (timestamp === null) return null;
  return Math.max(0, Math.floor((Date.now() - timestamp) / 86_400_000));
}

function addSocialProfiles(target: MutablePresence, raw: Record<string, unknown>, source: string, referenceDate: string | null | undefined) {
  for (const [platform, value] of Object.entries(raw)) {
    const url = safeUrl(typeof value === "string" ? value : null);
    if (!url) continue;
    target.socialProfiles.set(url, { platform: platform.replace(/^contact:/, ""), url });
    target.sources.add(source);
    if (referenceDate) target.dates.push(referenceDate);
  }
}

function addWebsite(target: MutablePresence, value: string | null | undefined, source: string, referenceDate: string | null | undefined) {
  const url = safeUrl(value);
  if (!url) return;
  target.websiteUrls.add(url);
  target.sources.add(source);
  if (referenceDate) target.dates.push(referenceDate);
}

function buildCandidates() {
  const bases = getEnterpriseWebPresenceBase();
  const osmRows = getAllOsmBusinessProfiles() ?? [];
  const websiteRows = getAllWebsiteEnrichments() ?? [];
  const rnaRows = getAllAuthorizedRnaWebsites() ?? [];
  const declaredRows = getAllCompanyDeclaredOverrides();
  const discoveryRows = getAllWebDiscoveryCandidates() ?? [];
  const discoveryRuns = new Map((getAllWebDiscoveryRuns() ?? []).map((row) => [row.siren, row]));
  if (!bases) return [];

  const presence = new Map<string, MutablePresence>();
  const getPresence = (siren: string) => {
    const current = presence.get(siren) ?? emptyPresence();
    presence.set(siren, current);
    return current;
  };

  for (const row of osmRows) {
    const current = getPresence(row.siren);
    addWebsite(current, row.website, "OpenStreetMap", row.source_reference_date);
    addSocialProfiles(current, parseJsonObject(row.social_json), "OpenStreetMap", row.source_reference_date);
  }
  for (const row of websiteRows) {
    const current = getPresence(row.siren);
    addWebsite(current, row.final_url ?? row.input_url, row.source_origin || "Site public", row.source_reference_date ?? row.fetched_at);
    addSocialProfiles(current, parseJsonObject(row.social_json), row.source_origin || "Site public", row.source_reference_date ?? row.fetched_at);
  }
  for (const row of rnaRows) {
    addWebsite(getPresence(row.siren), row.website, "RNA", row.source_reference_date);
  }
  for (const row of declaredRows) {
    const current = getPresence(row.siren);
    addWebsite(current, row.siteWeb, "Déclaré par l’entreprise", row.updatedAt);
    addSocialProfiles(current, row.socialProfiles ?? {}, "Déclaré par l’entreprise", row.updatedAt);
  }
  for (const row of discoveryRows) {
    if (row.verification_status !== "confirmed" && row.verification_status !== "probable") continue;
    const current = getPresence(row.siren);
    if (row.candidate_type === "website") addWebsite(current, row.final_url ?? row.candidate_url, `Recherche web · ${row.provider}`, row.source_reference_date);
    if (row.candidate_type === "social") {
      const url = safeUrl(row.final_url ?? row.candidate_url);
      if (url) {
        current.socialProfiles.set(url, { platform: platformFor(url) ?? "réseau social", url });
        current.sources.add(`Recherche web · ${row.provider}`);
        current.dates.push(row.source_reference_date);
      }
    }
  }

  return bases.map((row: EnterpriseRow): WebPresenceCandidate => {
    const current = presence.get(row.siren) ?? emptyPresence();
    const websiteUrls = [...current.websiteUrls];
    const socialProfiles = [...current.socialProfiles.values()];
    const status: WebPresenceStatus = websiteUrls.length && socialProfiles.length
      ? "complete"
      : websiteUrls.length
        ? "site_only"
        : socialProfiles.length
          ? "social_only"
          : "missing";
    const reasons: string[] = [];
    let priorityScore = status === "missing" ? 55 : status === "social_only" ? 40 : status === "site_only" ? 25 : 0;
    if (status === "missing") reasons.push("aucune présence numérique identifiée");
    else if (status !== "complete") reasons.push("présence numérique incomplète");
    if (row.employer === "O") { priorityScore += 15; reasons.push("employeur déclaré"); }
    if (row.is_head_office) { priorityScore += 8; reasons.push("siège social"); }
    if (row.workforce_band === "00" || row.workforce_band === "NN" || row.workforce_band === null) { priorityScore += 5; reasons.push("donnée d’effectif limitée"); }
    if (row.creation_date && Date.now() - (dateValue(row.creation_date) ?? Date.now()) < 730 * 86_400_000) { priorityScore += 10; reasons.push("création récente"); }
    const referenceDate = latestDate(current.dates);
    const freshnessDays = daysSince(referenceDate);
    if (freshnessDays !== null && freshnessDays > 365) { priorityScore += 6; reasons.push("source à rafraîchir"); }
    const priorityBand = priorityScore >= 65 ? "high" : priorityScore >= 40 ? "normal" : "low";
    const searchRun = discoveryRuns.get(row.siren);
    const searchStatus = searchRun?.status === "error" ? "error" as const : searchRun?.best_status ?? "not_searched" as const;
    const searchEvidence = discoveryRows.filter((candidate) => candidate.siren === row.siren && candidate.verification_status !== "rejected").slice(0, 3).map((candidate) => ({ title: candidate.title, url: candidate.final_url ?? candidate.candidate_url, status: candidate.verification_status }));
    return {
      siren: row.siren,
      siret: row.siret,
      name: row.trade_name || row.legal_name,
      legalName: row.legal_name,
      commune: row.commune,
      sector: row.sector,
      nafCode: row.naf_code ?? "Non renseigné",
      address: row.address ?? `${row.postal_code ?? ""} ${row.commune}`.trim(),
      description: row.description,
      url: `/entreprises/${slugify(row.commune)}/${slugify(row.legal_name)}-${row.siren}`,
      websiteUrls,
      socialProfiles,
      sources: [...current.sources],
      sourceReferenceDate: referenceDate,
      freshnessDays,
      status,
      priorityScore: Math.min(100, priorityScore),
      priorityBand,
      priorityReasons: reasons,
      isHeadOffice: Boolean(row.is_head_office),
      employer: row.employer === "O",
      workforceBand: row.workforce_band,
      workforceYear: row.workforce_year,
      searchStatus,
      searchProvider: searchRun?.provider ?? null,
      searchUrl: searchRun?.best_url ?? null,
      searchEvidence
    };
  });
}

function getCachedCandidates() {
  if (!cache || Date.now() - Date.parse(cache.generatedAt) > 300_000) {
    cache = { generatedAt: new Date().toISOString(), candidates: buildCandidates() };
  }
  return cache;
}

export function getWebPresenceQueue(options: { status?: "missing" | "incomplete" | "all"; commune?: string; sector?: string; limit?: number } = {}): WebPresenceQueue {
  const snapshot = getCachedCandidates();
  const status = options.status ?? "missing";
  const filtered = snapshot.candidates
    .filter((candidate) => status === "all" || (status === "incomplete" ? candidate.status !== "complete" : candidate.status === "missing"))
    .filter((candidate) => !options.commune || candidate.commune === options.commune)
    .filter((candidate) => !options.sector || candidate.sector === options.sector)
    .sort((left, right) => right.priorityScore - left.priorityScore || left.name.localeCompare(right.name, "fr"));
  const counts = snapshot.candidates.reduce((accumulator, candidate) => {
    accumulator[candidate.status] += 1;
    return accumulator;
  }, { complete: 0, site_only: 0, social_only: 0, missing: 0 } as Record<WebPresenceStatus, number>);
  const identified = snapshot.candidates.length - counts.missing;
  const searchCounts = snapshot.candidates.reduce((accumulator, candidate) => {
    accumulator[candidate.searchStatus] += 1;
    return accumulator;
  }, { confirmed: 0, probable: 0, not_found: 0, not_searched: 0, error: 0 } as Record<WebPresenceCandidate["searchStatus"], number>);
  return {
    generatedAt: snapshot.generatedAt,
    summary: {
      totalCompanies: snapshot.candidates.length,
      complete: counts.complete,
      siteOnly: counts.site_only,
      socialOnly: counts.social_only,
      missing: counts.missing,
      identified,
      coverageRate: snapshot.candidates.length ? Math.round((identified / snapshot.candidates.length) * 1000) / 10 : 0,
      searched: searchCounts.confirmed + searchCounts.probable + searchCounts.not_found,
      searchConfirmed: searchCounts.confirmed,
      searchProbable: searchCounts.probable,
      searchNotFound: searchCounts.not_found,
      searchErrors: searchCounts.error,
      notSearched: searchCounts.not_searched
    },
    results: filtered.slice(0, Math.min(Math.max(options.limit ?? 50, 1), 100))
  };
}
