import "server-only";

import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { sourcingPublicFeeds, type SourcingFeedEvidence, type SourcingPublicFeed, type SourcingTerritory } from "./prospect-sourcing-contract";

export function prospectSectorEvidencePath() {
  const cwd = process.cwd();
  const root = cwd.replaceAll("\\", "/").endsWith("/apps/web") ? resolve(cwd, "../..") : cwd;
  return process.env.PROSPECT_SECTOR_EVIDENCE_PATH ?? resolve(root, "data/private/agro971-public-evidence.json");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function date(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function territory(value: unknown): SourcingTerritory | null {
  return value === "971" || value === "972" || value === "973" ? value : null;
}

function referenceUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Snapshot only exact SIREN keys and validated public links; no writing to the feed. */
export function readSourcingFeedPriority(selected: SourcingPublicFeed[], wanted: SourcingTerritory[]) {
  const path = prospectSectorEvidencePath();
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  if (!isObject(payload) || payload.schemaVersion !== 1 || !isObject(payload.companies)) return null;
  const observedAt = date(payload.observedAt);
  if (!observedAt) return null;
  const legacyGuadeloupe = !isObject(payload.coverage) && basename(path) === "agro971-public-evidence.json";
  const selectedIds = new Set<string>(selected);
  const seenSources = new Set<string>();
  const coverage = isObject(payload.coverage) ? payload.coverage : {};
  for (const source of selected) {
    const metadata = coverage[source];
    if (isObject(metadata) && Array.isArray(metadata.regions) && metadata.regions.some((region) => wanted.includes(region)))
      seenSources.add(source);
  }
  const companies = new Map<string, SourcingFeedEvidence[]>();
  let siretMatches = 0;
  for (const [siren, raw] of Object.entries(payload.companies)) {
    if (!/^\d{9}$/.test(siren) || !Array.isArray(raw)) continue;
    const evidence = new Map<string, SourcingFeedEvidence>();
    for (const item of raw) {
      if (!isObject(item) || typeof item.source !== "string" || !selectedIds.has(item.source)) continue;
      const source = sourcingPublicFeeds.find((id) => id === item.source);
      if (!source) continue;
      const metadata = coverage[source];
      const coveredTerritory = isObject(metadata) && Array.isArray(metadata.regions) && metadata.regions.length === 1
        ? territory(metadata.regions[0]) : null;
      const region = territory(item.territory) ?? coveredTerritory ?? (legacyGuadeloupe ? "971" : null);
      if (!region || !wanted.includes(region)) continue;
      const url = referenceUrl(item.url);
      if (!url || typeof item.claim !== "string" || !item.claim.trim() || typeof item.category !== "string") continue;
      seenSources.add(source);
      const siret = typeof item.siret === "string" && /^\d{14}$/.test(item.siret) && item.siret.startsWith(siren) ? item.siret : null;
      const sourceType = item.sourceType === "trigger" || item.sourceType === "discovery" || item.sourceType === "context"
        ? item.sourceType : undefined;
      const entry: SourcingFeedEvidence = {
        source, observedAt: date(item.observedAt) ?? observedAt, referenceDate: date(item.referenceDate),
        category: item.category.slice(0,120), claim: item.claim.trim().slice(0,800), url, territory: region, siret,
        ...(sourceType ? {sourceType} : {}),
      };
      evidence.set(JSON.stringify([source, url, entry.category, entry.referenceDate, siret]),entry);
    }
    if (evidence.size) {
      const entries = [...evidence.values()];
      companies.set(siren, entries);
      if (entries.some((entry) => entry.siret)) siretMatches++;
    }
  }
  return { observedAt, companies, siretMatches, unavailable: selected.filter((source) => !seenSources.has(source)) };
}
