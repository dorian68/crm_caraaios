import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getProspectByFrenchIdentity } from "./prospect-factory-crm-db";
import {
  createSourcingRunSchema,
  type CreateSourcingRun,
  type SourcingClassification,
  type SourcingCrmMatch,
  type SourcingEntry,
  type SourcingFeedEvidence,
  type SourcingPage,
  type SourcingReason,
  type SourcingRequest,
  type SourcingRun,
  type SourcingSource,
  type SourcingTerritory,
} from "./prospect-sourcing-contract";
import { sourcingDb, sourcingWrite } from "./prospect-sourcing-db";
import { sourcingIdentityIndex } from "./prospect-sourcing-identity";
import { readSourcingFeedPriority } from "./prospect-sourcing-feeds";

const sourcePageSize = 750;
const sireneUrl = "https://www.data.gouv.fr/datasets/base-sirene-des-entreprises-et-de-leurs-etablissements-siren-siret";
const annuaireUrl = "https://annuaire-entreprises.data.gouv.fr";
const bands: Record<string, [number, number | null]> = {
  "00": [0, 0],
  "01": [1, 2],
  "02": [3, 5],
  "03": [6, 9],
  "11": [10, 19],
  "12": [20, 49],
  "21": [50, 99],
  "22": [100, 199],
  "31": [200, 249],
  "32": [250, 499],
  "41": [500, 999],
  "42": [1000, 1999],
  "51": [2000, 4999],
  "52": [5000, 9999],
  "53": [10000, null],
};
type StoredRun = {
  id: string;
  request_json: string;
  source_json: string;
  source_fingerprint: string;
  state: SourcingRun["state"];
  scan_cursor: string;
  created_at: string;
  updated_at: string;
  background_error: string | null;
  novelty_policy: SourcingRun["noveltyPolicy"] | null;
};
type Candidate = {
  siren: string;
  siret: string;
  companyName: string;
  companyAlias: string | null;
  establishmentAlias: string | null;
  city: string;
  territory: SourcingTerritory;
  establishmentCount: number;
  activityCode: string | null;
  establishmentActivityCode: string | null;
  band: string | null;
  year: number | null;
  referenceDate: string | null;
};
type StoredEntry = Omit<SourcingEntry, "crmCompanyId" | "companyInput">;

export class SourcingError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

function getRunRow(id: string) {
  const row = sourcingDb().prepare("SELECT * FROM prospect_sourcing_runs WHERE id=?")
    .get(id) as StoredRun | undefined;
  if (!row) throw new SourcingError("Recherche introuvable.", "SOURCING_NOT_FOUND", 404);
  return row;
}

function mapRun(row: StoredRun): SourcingRun {
  const counts: SourcingRun["counts"] = { target: 0, surplus: 0, outside: 0, uncertain: 0, total: 0 };
  if (row.novelty_policy === "new_crm_only") counts.existing = 0;
  const rows = sourcingDb().prepare(`SELECT CASE WHEN crm_exclusion=1 THEN 'existing' ELSE classification END AS bucket,
    COUNT(*) AS count FROM prospect_sourcing_entries WHERE run_id=? GROUP BY bucket`).all(row.id) as
    Array<{ bucket: SourcingClassification; count: number }>;
  for (const { bucket, count } of rows) {
    counts[bucket] = count;
    counts.total += count;
  }
  return {
    id: row.id,
    request: JSON.parse(row.request_json) as SourcingRequest,
    state: row.state,
    source: JSON.parse(row.source_json) as SourcingSource,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    counts,
    targetReached: row.state === "target_reached",
    ...(row.background_error ? {backgroundError:row.background_error} : {}),
    ...(row.novelty_policy ? {noveltyPolicy:row.novelty_policy} : {}),
  };
}

/** Un millésime légal stable pour toute la recherche, également lors d’une reprise. */
function openRegistry(territory: SourcingRequest["territory"]) {
  const roots = [process.cwd(), resolve(process.cwd(), "../..")];
  const regional = [
    process.env.ANTILLES_GUYANE_ENTERPRISE_DB_PATH,
    ...roots.map((root) => resolve(root, "data/antilles-guyane-enterprises.sqlite")),
  ];
  const guadeloupe = [
    process.env.GUADELOUPE_DB_PATH,
    ...roots.map((root) => resolve(root, "data/guadeloupe-enterprises.sqlite")),
  ];
  const path = [...regional, ...(territory === "971" ? guadeloupe : [])]
    .find((candidate): candidate is string => Boolean(candidate && existsSync(candidate)));
  if (!path) {
    throw new SourcingError("Le stock Sirene des territoires sélectionnés est indisponible.", "SOURCING_SOURCE_UNAVAILABLE", 503);
  }
  const stats = statSync(path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const metadata = Object.fromEntries(db.prepare("SELECT key, value FROM metadata").all()
      .map((row) => [String(row.key), String(row.value)]));
    const source: SourcingSource = {
      name: metadata.source || "Stock Sirene Insee",
      url: metadata.source_url?.startsWith("https://") ? metadata.source_url : sireneUrl,
      referenceDate: metadata.source_reference_date || null,
      retrievedAt: metadata.retrieved_at || null,
    };
    const fingerprint = createHash("sha256").update(JSON.stringify([
      resolve(path), stats.ino, stats.size, stats.mtimeMs, source,
    ])).digest("hex");
    return { db, source, fingerprint };
  } catch (error) {
    db.close();
    throw error;
  }
}

function requestedTerritories(territory: SourcingRequest["territory"]): SourcingTerritory[] {
  return territory === "all" ? ["971", "972", "973"] : [territory];
}

function registryPage(db: DatabaseSync, request: SourcingRequest, after: string, seedSirens?: string[]) {
  const territories = requestedTerritories(request.territory);
  const codePatterns = request.activityCodes.map((code) => /^[0-9]{4}[A-Z]$/.test(code) ? code : `${code}%`);
  const matches = (column: string) => codePatterns.map(() => `REPLACE(UPPER(${column}),'.','') LIKE ?`).join(" OR ");
  const localOrder = codePatterns.length ? `CASE WHEN ${matches("local.naf_code")} THEN 0 ELSE 1 END,` : "";
  const selection = seedSirens ? `AND c.siren IN (${seedSirens.map(() => "?").join(",")})`
    : codePatterns.length ? `AND (${matches("c.primary_activity")} OR ${matches("e.naf_code")})` : "";
  const companyColumns = db.prepare("PRAGMA table_info(companies)").all();
  const establishmentColumns = db.prepare("PRAGMA table_info(establishments)").all();
  const companyAlias = companyColumns.some(({ name }) => name === "usual_name") ? "c.usual_name" : "NULL";
  const establishmentAlias = establishmentColumns.some(({ name }) => name === "trade_name") ? "e.trade_name" : "NULL";
  const sql = `
    SELECT c.siren, e.siret, c.legal_name AS companyName, e.commune AS city,
      ${companyAlias} AS companyAlias, ${establishmentAlias} AS establishmentAlias,
      SUBSTR(e.commune_code,1,3) AS territory, c.primary_activity AS activityCode,
      e.naf_code AS establishmentActivityCode, c.workforce_band AS band,
      c.workforce_year AS year, c.source_reference_date AS referenceDate,
      (SELECT COUNT(*) FROM establishments available WHERE available.siren=c.siren
        AND available.administrative_status='A' AND available.diffusion_status='O') AS establishmentCount
    FROM companies c
    JOIN establishments e ON e.id=(
      SELECT local.id FROM establishments local
      WHERE local.siren=c.siren AND local.administrative_status='A' AND local.diffusion_status='O'
        AND SUBSTR(local.commune_code,1,3) IN (${territories.map(() => "?").join(",")})
      ORDER BY ${localOrder} local.is_head_office DESC, local.siret LIMIT 1
    )
    WHERE c.siren>? AND c.administrative_status='A' AND c.diffusion_status='O' ${selection}
    ORDER BY c.siren
    LIMIT ?
  `;
  return db.prepare(sql).all(
    ...territories, ...codePatterns, after, ...(seedSirens ?? [...codePatterns, ...codePatterns]), sourcePageSize,
  ) as Candidate[];
}

function classify(candidate: Candidate, request: SourcingRequest, hasRoom: boolean, crmMatch: SourcingCrmMatch | null): StoredEntry {
  const range = candidate.band ? bands[candidate.band] : undefined;
  const activity = candidate.activityCode?.toUpperCase().replace(".", "");
  const reasons: SourcingReason[] = [];
  if (request.activityCodes.length) {
    if (!activity || !/^\d{4}[A-Z]$/.test(activity) || activity === "0000Z") reasons.push("activity_missing");
    else if (!request.activityCodes.some((code) => activity.startsWith(code))) reasons.push("activity_outside");
  }
  if (request.employeeMin !== undefined || request.employeeMax !== undefined) {
    const lower = request.employeeMin ?? 0;
    const upper = request.employeeMax ?? Infinity;
    if (!range) reasons.push("workforce_unknown");
    else {
      const [minimum, maximum] = range;
      const rangeUpper = maximum ?? Infinity;
      if (rangeUpper < lower || minimum > upper) reasons.push("workforce_outside");
      else if (minimum < lower || rangeUpper > upper) reasons.push("workforce_overlap");
    }
  }
  let classification: SourcingClassification;
  if (crmMatch && crmMatch.kind !== "ambiguous") {
    classification = "existing";
    reasons.push(crmMatch.kind === "siren" ? "crm_existing_identity" :
      crmMatch.kind === "name_commune" ? "crm_existing_name_commune" : "crm_existing_name_domain");
  } else if (reasons.includes("activity_outside") || reasons.includes("workforce_outside")) classification = "outside";
  else if (crmMatch?.kind === "ambiguous") {
    classification = "uncertain";
    reasons.push("crm_ambiguous_identity");
  }
  else if (reasons.length) classification = "uncertain";
  else if (hasRoom) {
    classification = "target";
    reasons.push("criteria_met");
  } else {
    classification = "surplus";
    reasons.push("criteria_met", "target_quota_met");
  }
  return {
    siren: candidate.siren,
    siret: candidate.siret,
    companyName: candidate.companyName,
    companyAlias: candidate.companyAlias,
    establishmentAlias: candidate.establishmentAlias,
    city: candidate.city,
    territory: candidate.territory,
    establishmentCount: candidate.establishmentCount,
    establishmentCountScope: "registry_coverage",
    classification,
    reasonCodes: reasons,
    ...(crmMatch ? { crmMatch } : {}),
    activityCode: candidate.activityCode,
    establishmentActivityCode: candidate.establishmentActivityCode,
    workforce: {
      band: candidate.band,
      minimum: range?.[0] ?? null,
      maximum: range?.[1] ?? null,
      year: candidate.year,
      scope: "legal_unit",
    },
    sourceUrl: `${annuaireUrl}/entreprise/${candidate.siren}`,
    establishmentSourceUrl: `${annuaireUrl}/etablissement/${candidate.siret}`,
    referenceDate: candidate.referenceDate,
  };
}

function unconfirmedFeedEntry(siren: string, evidence: SourcingFeedEvidence[]): StoredEntry {
  const first = evidence[0];
  return {
    siren,
    siret: evidence.find((item) => item.siret)?.siret ?? "",
    companyName: `SIREN ${siren}`,
    city: "",
    territory: first.territory!,
    establishmentCount: 0,
    establishmentCountScope: "registry_coverage",
    classification: "uncertain",
    reasonCodes: ["official_identity_unconfirmed"],
    activityCode: null,
    establishmentActivityCode: null,
    workforce: { band: null, minimum: null, maximum: null, year: null, scope: "legal_unit" },
    sourceUrl: first.url,
    establishmentSourceUrl: first.url,
    referenceDate: first.referenceDate,
    feedEvidence: evidence,
  };
}

function pendingSourcingSeeds(id: string, limit: number) {
  return sourcingDb().prepare(`SELECT seed.siren,seed.evidence_json FROM prospect_sourcing_seed_evidence seed
    WHERE seed.run_id=? AND NOT EXISTS (
      SELECT 1 FROM prospect_sourcing_entries entry WHERE entry.run_id=seed.run_id AND entry.siren=seed.siren
    ) ORDER BY seed.siren LIMIT ?`).all(id,limit) as Array<{siren:string;evidence_json:string}>;
}

function advanceLocked(row: StoredRun, registry: ReturnType<typeof openRegistry>): SourcingRun {
  const run = mapRun(row);
  if (run.state !== "running") return run;
  if (row.source_fingerprint !== registry.fingerprint) {
    throw new SourcingError("Le stock Sirene a changé depuis le lancement. Créez une nouvelle recherche pour ce millésime.", "SOURCING_SOURCE_CHANGED", 409);
  }
  const seeds = run.source.priority ? pendingSourcingSeeds(run.id,sourcePageSize) : [];
  const scanningSeeds = seeds.length > 0;
  const candidates = registryPage(registry.db, run.request, row.scan_cursor, scanningSeeds ? seeds.map(({siren}) => siren) : undefined);
  const db = sourcingDb();
  const crmMatch = row.novelty_policy === "new_crm_only" ? sourcingIdentityIndex(db) : null;
  const insert = db.prepare(`INSERT INTO prospect_sourcing_entries(run_id,siren,classification,evidence_json,crm_exclusion)
    VALUES(?,?,?,?,?) ON CONFLICT(run_id,siren) DO NOTHING`);
  let included = run.counts.target;
  function store(entry: StoredEntry) {
    const excluded = entry.classification === "existing";
    const result = insert.run(run.id, entry.siren, excluded ? "outside" : entry.classification, JSON.stringify(entry), excluded ? 1 : 0);
    if (result.changes && entry.classification === "target") included += 1;
  }
  if (scanningSeeds) {
    const registries = new Map(candidates.map((candidate) => [candidate.siren,candidate]));
    for (const seed of seeds) {
      const evidence = JSON.parse(seed.evidence_json) as SourcingFeedEvidence[];
      const candidate = registries.get(seed.siren);
      store(candidate ? {
        ...classify(candidate, run.request, included < run.request.targetCount, crmMatch?.(candidate) ?? null),
        feedEvidence: evidence,
      } : unconfirmedFeedEntry(seed.siren,evidence));
    }
  } else {
    for (const candidate of candidates) {
      store(classify(candidate, run.request, included < run.request.targetCount, crmMatch?.(candidate) ?? null));
    }
  }
  const seedsRemaining = scanningSeeds && pendingSourcingSeeds(run.id,1).length > 0;
  const state = seedsRemaining ? "running" : included >= run.request.targetCount ? "target_reached" :
    !scanningSeeds && candidates.length < sourcePageSize ? "exhausted" : "running";
  sourcingDb().prepare("UPDATE prospect_sourcing_runs SET state=?,scan_cursor=?,updated_at=?,background_error=NULL WHERE id=?")
    .run(state, scanningSeeds ? row.scan_cursor : candidates.at(-1)?.siren ?? row.scan_cursor, new Date().toISOString(), run.id);
  return mapRun(getRunRow(run.id));
}

/** Enregistre preuves, pagination et compteurs dans la même transaction. */
export function createSourcingRun(raw: CreateSourcingRun): SourcingRun {
  const input = createSourcingRunSchema.parse(raw);
  const db = sourcingDb();
  const request = JSON.stringify(input.request);
  return sourcingWrite(() => {
    const prior = db.prepare("SELECT * FROM prospect_sourcing_runs WHERE idempotency_key=?")
      .get(input.idempotencyKey) as StoredRun | undefined;
    if (prior) {
      if (prior.request_json !== request) {
        throw new SourcingError("Cette clé a déjà servi pour d’autres critères.", "SOURCING_IDEMPOTENCY_CONFLICT", 409);
      }
      return mapRun(prior);
    }
    const registry = openRegistry(input.request.territory);
    try {
      const id = randomUUID();
      const now = new Date().toISOString();
      const selected = input.request.priorityFeeds;
      const priority = selected?.length ? readSourcingFeedPriority(selected,requestedTerritories(input.request.territory)) : null;
      if (selected?.length && !priority)
        throw new SourcingError("Les données des sources prioritaires sont indisponibles.", "SOURCING_FEEDS_UNAVAILABLE", 503);
      if (priority?.unavailable.length)
        throw new SourcingError(`Sources prioritaires non disponibles pour ce territoire : ${priority.unavailable.join(", ")}.`, "SOURCING_FEEDS_UNAVAILABLE", 503);
      const source = priority && selected ? {...registry.source, priority:{
        selected, observedAt:priority.observedAt, candidates:priority.companies.size, siretMatches:priority.siretMatches,
      }} : registry.source;
      db.prepare(`INSERT INTO prospect_sourcing_runs(id,idempotency_key,request_json,source_json,source_fingerprint,state,created_at,updated_at,novelty_policy)
        VALUES(?,?,?,?,?,'running',?,?,'new_crm_only')`).run(id, input.idempotencyKey, request, JSON.stringify(source), registry.fingerprint, now, now);
      if (priority) {
        const seed = db.prepare("INSERT INTO prospect_sourcing_seed_evidence(run_id,siren,evidence_json) VALUES(?,?,?)");
        for (const [siren,evidence] of priority.companies) seed.run(id,siren,JSON.stringify(evidence));
      }
      return advanceLocked(getRunRow(id), registry);
    } finally {
      registry.db.close();
    }
  });
}

export function advanceSourcingRun(id: string): SourcingRun {
  return sourcingWrite(() => {
    const row = getRunRow(id);
    if (row.state !== "running") return mapRun(row);
    const registry = openRegistry((JSON.parse(row.request_json) as SourcingRequest).territory);
    try {
      return advanceLocked(row, registry);
    } finally {
      registry.db.close();
    }
  });
}

function nextBackgroundRun() {
  return sourcingDb().prepare(`SELECT id FROM prospect_sourcing_runs
    WHERE state='running' AND background_error IS NULL ORDER BY updated_at,id LIMIT 1`).get();
}

export function hasPendingSourcingWork() {
  return Boolean(nextBackgroundRun());
}

export function advancePendingSourcing() {
  const pending = nextBackgroundRun();
  if (!pending) return false;
  try {
    advanceSourcingRun(String(pending.id));
  } catch (error) {
    if (!(error instanceof SourcingError)) throw error;
    sourcingDb().prepare(`UPDATE prospect_sourcing_runs SET background_error=?
      WHERE id=? AND state='running'`).run(error.message,pending.id);
  }
  return true;
}

export function listSourcingRuns(limit = 100, before?: SourcingRun) {
  const db = sourcingDb();
  const rows = before
    ? db.prepare(`SELECT * FROM prospect_sourcing_runs WHERE (created_at,id)<(?,?)
        ORDER BY created_at DESC,id DESC LIMIT ?`).all(before.createdAt, before.id, limit + 1)
    : db.prepare("SELECT * FROM prospect_sourcing_runs ORDER BY created_at DESC,id DESC LIMIT ?").all(limit + 1);
  const runs = (rows as StoredRun[]).slice(0, limit).map(mapRun);
  return { runs, nextCursor: rows.length > limit ? runs.at(-1)?.id ?? null : null };
}

export function getSourcingRun(id: string) {
  return mapRun(getRunRow(id));
}

function hydrateEntry(id: string, value: string, matchCurrent?: ReturnType<typeof sourcingIdentityIndex>): SourcingEntry {
  const entry = JSON.parse(value) as StoredEntry;
  const crmMatch = entry.crmMatch ?? matchCurrent?.(entry);
  const crmCompanyId = crmMatch?.companyId ?? (matchCurrent ? null : getProspectByFrenchIdentity(entry.siren)?.id ?? null);
  return {
    ...entry,
    crmCompanyId,
    ...(crmMatch ? { crmMatch } : {}),
    companyInput: {
      ...(crmCompanyId ? { companyId: crmCompanyId } : {}),
      companyName: entry.companyName,
      country: "France",
      registrySiren: entry.siren,
      sourcingRunId: id,
    },
  };
}

export function getSourcingPage(id: string, page: SourcingPage) {
  const run = getSourcingRun(id);
  const classified = page.classification === "existing" ? undefined : page.classification;
  const args = classified
    ? [id, page.after ?? "", classified, page.limit + 1]
    : [id, page.after ?? "", page.limit + 1];
  const rows = sourcingDb().prepare(`SELECT evidence_json, siren FROM prospect_sourcing_entries
    WHERE run_id=? AND siren>? ${page.classification === "existing" ? "AND crm_exclusion=1" :
      classified ? "AND classification=? AND crm_exclusion=0" : ""} ORDER BY siren LIMIT ?`)
    .all(...args) as Array<{ evidence_json: string; siren: string }>;
  const selected = rows.slice(0, page.limit);
  const matchCurrent = sourcingIdentityIndex(sourcingDb());
  return {
    run,
    entries: selected.map((row) => hydrateEntry(id, row.evidence_json, matchCurrent)),
    nextCursor: rows.length > page.limit ? selected.at(-1)?.siren ?? null : null,
  };
}

export function assertSourcingQualificationInput(runId: string, siren: string): SourcingEntry {
  getRunRow(runId);
  const row = sourcingDb().prepare(`SELECT evidence_json FROM prospect_sourcing_entries
    WHERE run_id=? AND siren=? AND classification IN ('target','surplus')`)
    .get(runId, siren) as { evidence_json: string } | undefined;
  if (!row) {
    throw new SourcingError("Ce SIREN ne répond pas aux critères du lot de sourcing.", "SOURCING_INELIGIBLE_ACCOUNT", 422);
  }
  return hydrateEntry(runId, row.evidence_json);
}
