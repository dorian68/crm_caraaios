import "server-only";

import { randomUUID } from "node:crypto";
import { createPipelineJob, pipelineDb } from "./b2b-orchestrator-db";
import { createPipelineJobSchema, type CompanyInput, type PipelineConfig } from "./b2b-orchestrator-contract";
import { sourcingDb, sourcingWrite } from "./prospect-sourcing-db";
import type { SourcingEntry } from "./prospect-sourcing-contract";
import { sourcingIdentityIndex } from "./prospect-sourcing-identity";
import { getSourcingRun, SourcingError } from "./prospect-sourcing-service";
import {
  sourcingPreparationSchema,
  type SourcingPreparation,
  type SourcingPreparationRequest,
} from "./prospect-sourcing-preparation-contract";

const maximumCompaniesPerPipeline = 100;
const maximumApifyCentsPerPipeline = 100 * 100;
const batchesPerRequest = 10;

type PreparationRow = {
  id: string;
  run_id: string;
  created_at: string;
  request_json: string;
  eligible_count: number;
  already_assigned_count: number;
  already_in_crm_count: number;
  deferred_count: number;
};
type BatchRow = {
  position: number;
  companies_json: string;
  config_json: string;
  company_count: number;
  apify_cents: number;
  job_id: string | null;
};
type ScopedCompany = Pick<SourcingEntry, "siren" | "companyName" | "companyAlias" | "establishmentAlias" | "territory" | "city">;
const initialized = new WeakSet<object>();

function preparationDb() {
  const db = sourcingDb();
  if (!initialized.has(db)) {
    pipelineDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS prospect_sourcing_preparations (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES prospect_sourcing_runs(id),
        idempotency_key TEXT NOT NULL,
        request_json TEXT NOT NULL,
        eligible_count INTEGER NOT NULL,
        already_assigned_count INTEGER NOT NULL,
        deferred_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (run_id,idempotency_key)
      );
      CREATE TABLE IF NOT EXISTS prospect_sourcing_preparation_batches (
        preparation_id TEXT NOT NULL REFERENCES prospect_sourcing_preparations(id),
        position INTEGER NOT NULL,
        companies_json TEXT NOT NULL,
        config_json TEXT NOT NULL,
        company_count INTEGER NOT NULL,
        apify_cents INTEGER NOT NULL,
        job_id TEXT UNIQUE REFERENCES b2b_pipeline_jobs(id),
        PRIMARY KEY (preparation_id,position)
      );
    `);
    const columns = db.prepare("PRAGMA table_info(prospect_sourcing_preparations)").all();
    if (!columns.some(({ name }) => name === "already_in_crm_count"))
      db.exec("ALTER TABLE prospect_sourcing_preparations ADD COLUMN already_in_crm_count INTEGER NOT NULL DEFAULT 0");
    initialized.add(db);
  }
  return db;
}

function selectedCompanies(runId: string, includeSurplus: boolean) {
  const rows = preparationDb().prepare(`SELECT evidence_json
    FROM prospect_sourcing_entries
    WHERE run_id=? AND (classification='target' OR (classification='surplus' AND ?=1))
    ORDER BY CASE classification WHEN 'target' THEN 0 ELSE 1 END,siren`)
    .all(runId, includeSurplus ? 1 : 0) as { evidence_json: string }[];
  return rows.map(({ evidence_json }) => JSON.parse(evidence_json) as ScopedCompany);
}

function assignedSirens(runId: string) {
  // A plan already reserves its companies, even when enqueueing paused between two chunks.
  const rows = preparationDb().prepare(`
    SELECT json_extract(company.value,'$.registrySiren') AS siren
    FROM prospect_sourcing_preparations p
    JOIN prospect_sourcing_preparation_batches b ON b.preparation_id=p.id
    CROSS JOIN json_each(b.companies_json) company
    WHERE p.run_id=?
    UNION
    SELECT json_extract(i.input_json,'$.registrySiren') AS siren
    FROM b2b_pipeline_items i JOIN b2b_pipeline_jobs j ON j.id=i.job_id
    WHERE json_extract(i.input_json,'$.sourcingRunId')=?
      OR (j.state IN ('active','paused') AND i.state IN ('queued','running'))
  `).all(runId, runId) as Array<{ siren: string }>;
  return new Set(rows.map(({ siren }) => siren));
}

function persistPlan(runId: string, request: SourcingPreparationRequest) {
  const db = preparationDb();
  return sourcingWrite(() => {
    const requestJson = JSON.stringify(request);
    const prior = db.prepare("SELECT * FROM prospect_sourcing_preparations WHERE run_id=? AND idempotency_key=?")
      .get(runId, request.idempotencyKey) as PreparationRow | undefined;
    if (prior) {
      if (prior.request_json !== requestJson) {
        throw new SourcingError("Cette clé a déjà servi pour une autre préparation.", "SOURCING_PREPARATION_CONFLICT", 409);
      }
      return prior;
    }

    if (getSourcingRun(runId).state === "running") {
      throw new SourcingError("Terminez le sourcing avant de préparer sa sélection.", "SOURCING_RUNNING", 409);
    }
    const eligible = selectedCompanies(runId, request.includeSurplus);
    const assigned = assignedSirens(runId);
    const unassigned = eligible.filter(({ siren }) => !assigned.has(siren));
    const match = sourcingIdentityIndex(db);
    const remaining = unassigned.filter((company) => !match(company));
    const selected = remaining.slice(0, request.maxCompanies ?? remaining.length);
    const row: PreparationRow = {
      id: randomUUID(),
      run_id: runId,
      created_at: new Date().toISOString(),
      request_json: requestJson,
      eligible_count: eligible.length,
      already_assigned_count: eligible.length - unassigned.length,
      already_in_crm_count: unassigned.length - remaining.length,
      deferred_count: remaining.length - selected.length,
    };
    db.prepare(`INSERT INTO prospect_sourcing_preparations
      (id,run_id,idempotency_key,request_json,eligible_count,already_assigned_count,already_in_crm_count,deferred_count,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(row.id, runId, request.idempotencyKey, row.request_json,
      row.eligible_count, row.already_assigned_count, row.already_in_crm_count, row.deferred_count, row.created_at);

    const discoveryCount = request.apify
      ? Math.min(selected.length, Math.floor(request.apify.maxBudgetCents / request.apify.perCompanyCents))
      : 0;
    const insertBatch = db.prepare(`INSERT INTO prospect_sourcing_preparation_batches
      (preparation_id,position,companies_json,config_json,company_count,apify_cents) VALUES(?,?,?,?,?,?)`);
    let position = 1;
    for (let offset = 0; offset < selected.length;) {
      const discovery = request.apify && offset < discoveryCount ? request.apify : null;
      const size = discovery ? Math.min(maximumCompaniesPerPipeline,
        Math.floor(maximumApifyCentsPerPipeline / discovery.perCompanyCents), discoveryCount - offset)
        : maximumCompaniesPerPipeline;
      // Canonical source identities keep a stable payload even if a CRM account is added before a replay.
      const companies = selected.slice(offset, offset + size).map(
        ({ siren, companyName }): CompanyInput => ({ companyName, country: "France", registrySiren: siren, sourcingRunId: runId }),
      );
      const apifyCents = discovery ? companies.length * discovery.perCompanyCents : 0;
      const config: PipelineConfig = {
        campaign: request.campaign,
        mode: "auto",
        discoverEmployees: Boolean(discovery),
        maxProfiles: discovery?.maxProfiles ?? 25,
        maxApifyUsd: apifyCents / 100,
        perCompanyApifyUsd: (discovery?.perCompanyCents ?? 15) / 100,
      };
      const payload = createPipelineJobSchema.parse({
        idempotencyKey: `sourcing-preparation:${row.id}:${position}`, companies, config,
      });
      insertBatch.run(row.id, position++, JSON.stringify(payload.companies), JSON.stringify(payload.config), companies.length, apifyCents);
      offset += companies.length;
    }
    return row;
  });
}

function readPreparation(row: PreparationRow): SourcingPreparation {
  const request = JSON.parse(row.request_json) as SourcingPreparationRequest;
  const batches = (preparationDb().prepare(`SELECT position, company_count, apify_cents, job_id,
      (SELECT COUNT(*) FROM b2b_pipeline_items i WHERE i.job_id=b.job_id) AS enqueued_count
    FROM prospect_sourcing_preparation_batches b WHERE preparation_id=? ORDER BY position`).all(row.id) as
    Array<BatchRow & { enqueued_count: number }>)
    .map((batch) => ({
      position: batch.position,
      companyCount: batch.company_count,
      enqueuedCompanyCount: batch.enqueued_count,
      apifyLimitCents: batch.apify_cents,
      jobId: batch.job_id,
    }));
  const planned = batches.reduce((count, batch) => count + batch.companyCount, 0);
  const enqueued = batches.reduce((count, batch) => count + batch.enqueuedCompanyCount, 0);
  const completed = batches.reduce((count, batch) => count + (batch.jobId ? batch.companyCount : 0), 0);
  return {
    id: row.id,
    sourcingRunId: row.run_id,
    state: planned === completed ? "enqueued" : "pending",
    createdAt: row.created_at,
    counts: {
      eligible: row.eligible_count, alreadyAssigned: row.already_assigned_count, deferred: row.deferred_count,
      ...(row.already_in_crm_count ? { alreadyInCrm: row.already_in_crm_count } : {}),
      planned, enqueued, deduplicated: completed - enqueued,
    },
    budget: {
      apifyLimitCents: request.apify?.maxBudgetCents ?? 0,
      apifyAllocatedCents: batches.reduce((cents, batch) => cents + batch.apifyLimitCents, 0),
      companiesWithDiscovery: batches.reduce((count, batch) => count + (batch.apifyLimitCents > 0 ? batch.companyCount : 0), 0),
    },
    batches,
    canSend: false,
  };
}

export function getSourcingPreparation(runId: string, id: string): SourcingPreparation {
  const row = preparationDb().prepare("SELECT * FROM prospect_sourcing_preparations WHERE id=? AND run_id=?")
    .get(id, runId) as PreparationRow | undefined;
  if (!row) throw new SourcingError("Préparation introuvable.", "SOURCING_PREPARATION_NOT_FOUND", 404);
  return readPreparation(row);
}

export function prepareSourcingRun(runId: string, raw: SourcingPreparationRequest): SourcingPreparation {
  const row = persistPlan(runId, sourcingPreparationSchema.parse(raw));
  const db = preparationDb();
  const pending = db.prepare(`SELECT * FROM prospect_sourcing_preparation_batches
    WHERE preparation_id=? AND job_id IS NULL ORDER BY position LIMIT ?`).all(row.id, batchesPerRequest) as BatchRow[];
  for (const batch of pending) {
    const payload = {
      idempotencyKey: `sourcing-preparation:${row.id}:${batch.position}`,
      companies: JSON.parse(batch.companies_json) as CompanyInput[],
      config: JSON.parse(batch.config_json) as PipelineConfig,
    };
    let job;
    try {
      job = createPipelineJob(payload);
    } catch (error) {
      // Another request may have won the unique insert, or a previous run lost its receipt.
      if (!db.prepare("SELECT 1 FROM b2b_pipeline_jobs WHERE idempotency_key=?").get(payload.idempotencyKey)) throw error;
      job = createPipelineJob(payload);
    }
    db.prepare(`UPDATE prospect_sourcing_preparation_batches SET job_id=?
      WHERE preparation_id=? AND position=? AND job_id IS NULL`).run(job.id, row.id, batch.position);
  }
  return readPreparation(row);
}
