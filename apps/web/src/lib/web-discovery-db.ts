import "server-only";

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type WebDiscoveryRunRow = {
  siren: string;
  siret: string;
  query: string;
  provider: string;
  status: "searched" | "error";
  result_count: number;
  best_status: "confirmed" | "probable" | "not_found";
  best_url: string | null;
  searched_at: string;
  error_detail: string | null;
};

export type WebDiscoveryCandidateRow = {
  siren: string;
  siret: string;
  provider: string;
  candidate_type: "website" | "social" | "directory";
  candidate_url: string;
  final_url: string | null;
  hostname: string | null;
  title: string | null;
  snippet: string | null;
  search_score: number;
  match_reasons_json: string;
  verification_status: "confirmed" | "probable" | "candidate" | "rejected";
  http_status: number | null;
  fetch_status: string | null;
  source_reference_date: string;
};

const candidates = [
  (process as unknown as { env: Record<string, string | undefined> }).env.WEB_DISCOVERY_DB_PATH,
  resolve((process as unknown as { cwd(): string }).cwd(), "data/web-discovery.sqlite"),
  resolve((process as unknown as { cwd(): string }).cwd(), "../../data/web-discovery.sqlite")
].filter((candidate): candidate is string => Boolean(candidate));

const databasePath = candidates.find(existsSync);
let database: DatabaseSync | null = null;

function getDatabase() {
  if (!databasePath) return null;
  database ??= new DatabaseSync(databasePath, { readOnly: true });
  return database;
}

export function getWebDiscoveryRunBySiren(siren: string) {
  const db = getDatabase();
  if (!db || !/^\d{9}$/.test(siren)) return null;
  return db.prepare("SELECT * FROM search_runs WHERE siren = ?").get(siren) as WebDiscoveryRunRow | undefined ?? null;
}

export function getWebDiscoveryCandidatesBySiren(siren: string) {
  const db = getDatabase();
  if (!db || !/^\d{9}$/.test(siren)) return null;
  return db.prepare("SELECT siren,siret,provider,candidate_type,candidate_url,final_url,hostname,title,snippet,search_score,match_reasons_json,verification_status,http_status,fetch_status,source_reference_date FROM discovery_candidates WHERE siren = ? ORDER BY verification_status = 'confirmed' DESC, search_score DESC, rank").all(siren) as unknown as WebDiscoveryCandidateRow[];
}

export function getAllWebDiscoveryRuns() {
  const db = getDatabase();
  if (!db) return null;
  return db.prepare("SELECT * FROM search_runs ORDER BY siren").all() as unknown as WebDiscoveryRunRow[];
}

export function getAllWebDiscoveryCandidates() {
  const db = getDatabase();
  if (!db) return null;
  return db.prepare("SELECT siren,siret,provider,candidate_type,candidate_url,final_url,hostname,title,snippet,search_score,match_reasons_json,verification_status,http_status,fetch_status,source_reference_date FROM discovery_candidates ORDER BY siren, search_score DESC").all() as unknown as WebDiscoveryCandidateRow[];
}

export function hasWebDiscoveryDatabase() {
  return Boolean(databasePath);
}
