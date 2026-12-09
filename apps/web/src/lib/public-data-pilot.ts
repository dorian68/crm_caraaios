import "server-only";

import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PublicDataCandidate, PublicDataCandidatePage, PublicDataPilotManifest, PublicDataPilotMode, PublicDataSource } from "./public-data-pilot-contract";

export type { PublicDataCandidate, PublicDataCandidatePage, PublicDataPilotMode, PublicDataSource } from "./public-data-pilot-contract";

export function getPublicDataPilotMode(source: PublicDataSource): PublicDataPilotMode {
  const value = process.env[source === "tourism" ? "PUBLIC_DATA_TOURISM_MODE" : "PUBLIC_DATA_DILA_MODE"];
  return value === "shadow" || value === "pilot" || value === "serve" ? value : "off";
}

function enabled(source: PublicDataSource) {
  return ["pilot", "serve"].includes(getPublicDataPilotMode(source));
}

function manifestPath() {
  const configured = process.env.PUBLIC_DATA_PILOT_MANIFEST_PATH;
  if (configured) return resolve(configured);
  return [resolve(process.cwd(), "data/public-data-pilot/manifest.json"), resolve(process.cwd(), "../../data/public-data-pilot/manifest.json")].find(existsSync) ?? null;
}

function snapshot() {
  let database: DatabaseSync | null = null;
  try {
    const path = manifestPath();
    if (!path || statSync(path).size > 64 * 1024) return null;
    const manifest = JSON.parse(readFileSync(path, "utf8")) as PublicDataPilotManifest;
    if (manifest.schemaVersion !== 1 || !/^[a-zA-Z0-9_-]{1,100}$/.test(manifest.generation) || !/^[a-f0-9]{64}$/.test(manifest.sha256) || typeof manifest.database !== "string" || isAbsolute(manifest.database)) return null;
    const base = realpathSync(dirname(path));
    const databasePath = realpathSync(resolve(base, manifest.database));
    const suffix = relative(base, databasePath);
    if (!suffix || suffix.startsWith("..") || isAbsolute(suffix) || !databasePath.endsWith(".sqlite") || statSync(databasePath).size > 50 * 1024 * 1024) return null;
    if (createHash("sha256").update(readFileSync(databasePath)).digest("hex") !== manifest.sha256) return null;
    database = new DatabaseSync(databasePath, { readOnly: true });
    const generation = database.prepare("SELECT value FROM metadata WHERE key='generation'").get() as { value?: string } | undefined;
    if (generation?.value !== manifest.generation) { database.close(); return null; }
    return { database, manifest };
  } catch {
    database?.close();
    return null;
  }
}

function parsedCandidate(payload: string): PublicDataCandidate | null {
  try {
    const value = JSON.parse(payload) as PublicDataCandidate;
    if (!value || !["tourism", "dila"].includes(value.source) || typeof value.id !== "string" || typeof value.name !== "string" || !/^[a-f0-9]{64}$/.test(value.fingerprint) || !value.communeCode?.match(/^971\d{2}$/)) return null;
    return value;
  } catch { return null; }
}

function integer(value: number | undefined, fallback: number, maximum: number) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(maximum, Math.floor(value))) : fallback;
}

export function listPublicDataCandidates(options: { source?: PublicDataSource; limit?: number; offset?: number; query?: string } = {}): PublicDataCandidatePage {
  const limit = Math.max(1, integer(options.limit, 50, 100));
  const offset = integer(options.offset, 0, 1_000_000);
  const empty: PublicDataCandidatePage = { items: [], total: 0, limit, offset, generation: null, availability: "unavailable", sourceCounts: { tourism: 0, dila: 0 } };
  const sources = (["tourism", "dila"] as const).filter((source) => (!options.source || options.source === source) && enabled(source));
  if (!sources.length) return empty;
  const state = snapshot();
  if (!state) return empty;
  try {
    const placeholders = sources.map(() => "?").join(",");
    const rawQuery = (options.query ?? "").slice(0, 200).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const query = "%" + rawQuery.replace(/[\\%_]/g, "\\$&") + "%";
    const where = `source IN (${placeholders}) AND search_text LIKE ? ESCAPE '\\'`;
    const total = state.database.prepare(`SELECT COUNT(*) AS total FROM candidates WHERE ${where}`).get(...sources, query) as { total: number };
    const rows = state.database.prepare(`SELECT payload FROM candidates WHERE ${where} ORDER BY name,id LIMIT ? OFFSET ?`).all(...sources, query, limit, offset) as Array<{ payload: string }>;
    const items = rows.map((row) => parsedCandidate(row.payload));
    if (items.some((item) => item === null)) return empty;
    const counts: Record<PublicDataSource, number> = { tourism: 0, dila: 0 };
    const sourceRows = state.database.prepare(`SELECT source,COUNT(*) AS total FROM candidates WHERE ${where} GROUP BY source`).all(...sources, query) as Array<{ source: PublicDataSource; total: number }>;
    for (const row of sourceRows) counts[row.source] = row.total;
    return { items: items as PublicDataCandidate[], total: total.total, limit, offset, generation: state.manifest.generation, availability: "available", sourceCounts: counts };
  } catch { return empty; }
  finally { state.database.close(); }
}

export function getPublicDataCandidate(id: string): PublicDataCandidate | null {
  if (typeof id !== "string" || id.length > 200 || !/^(tourism|dila):[a-zA-Z0-9_-]+$/.test(id)) return null;
  const source = id.startsWith("tourism:") ? "tourism" : "dila";
  if (!enabled(source)) return null;
  const state = snapshot();
  if (!state) return null;
  try {
    const row = state.database.prepare("SELECT payload FROM candidates WHERE id=? AND source=?").get(id, source) as { payload: string } | undefined;
    return row ? parsedCandidate(row.payload) : null;
  } catch { return null; }
  finally { state.database.close(); }
}
