import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getProspect, getProspectByFrenchIdentity, getProspectCrmDatabase } from "./prospect-factory-crm-db";
import { listSignedEmailPreparationsForBatch } from "./prospect-email-review-db";
import { assertSourcingQualificationInput } from "./prospect-sourcing-service";
import { sourcingIdentityIndex } from "./prospect-sourcing-identity";
import {
  createPipelineJobSchema,
  researchEvidenceFormatErrors,
  type CreatePipelineJob,
  type PipelineItem,
  type PipelineJob,
} from "./b2b-orchestrator-contract";
import {
  allPipelineAccounts,
  inputCompanyMatches,
  companyNameKey,
} from "./b2b-orchestrator-identity";
type Row = Record<string, unknown>;
const prepared = new WeakSet<object>();
export class PipelineError extends Error {
  constructor(
    message: string,
    public status = 422,
  ) {
    super(message);
  }
}
export function pipelineDb() {
  const db = getProspectCrmDatabase();
  if (!prepared.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS b2b_pipeline_jobs(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL UNIQUE,payload_hash TEXT NOT NULL,state TEXT NOT NULL,config_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS b2b_pipeline_items(id TEXT PRIMARY KEY,job_id TEXT NOT NULL REFERENCES b2b_pipeline_jobs(id),input_json TEXT NOT NULL,prospect_id TEXT,stage TEXT NOT NULL DEFAULT 'collect',state TEXT NOT NULL DEFAULT 'queued',lease_token TEXT,lease_until TEXT,attempts INTEGER NOT NULL DEFAULT 0,error TEXT,research_json TEXT,audit_json TEXT,receipts_json TEXT NOT NULL DEFAULT '{}',metrics_json TEXT NOT NULL DEFAULT '{}',updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS b2b_pipeline_pending_idx ON b2b_pipeline_items(state,job_id);`);
    prepared.add(db);
  }
  return db;
}
export function itemFromRow(r: Row): PipelineItem {
  return {
    id: String(r.id),
    jobId: String(r.job_id),
    input: JSON.parse(String(r.input_json)),
    prospectId: r.prospect_id ? String(r.prospect_id) : null,
    stage: r.stage as PipelineItem["stage"],
    state: r.state as PipelineItem["state"],
    error: r.error ? String(r.error) : null,
    attempts: Number(r.attempts),
    research: r.research_json ? JSON.parse(String(r.research_json)) : null,
    audit: r.audit_json ? JSON.parse(String(r.audit_json)) : null,
    receipts: JSON.parse(String(r.receipts_json)),
    metrics: JSON.parse(String(r.metrics_json)),
    updatedAt: String(r.updated_at),
  };
}
export function getPipelineJob(id: string): PipelineJob | null {
  const db = pipelineDb(),
    row = db.prepare("SELECT * FROM b2b_pipeline_jobs WHERE id=?").get(id) as
      Row | undefined;
  if (!row) return null;
  return {
    id,
    state: row.state as PipelineJob["state"],
    config: JSON.parse(String(row.config_json)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    items: (
      db
        .prepare(
          "SELECT * FROM b2b_pipeline_items WHERE job_id=? ORDER BY rowid",
        )
        .all(id) as Row[]
    ).map(itemFromRow),
  };
}
export function listPipelineJobs() {
  return (
    pipelineDb()
      .prepare(
        "SELECT id FROM b2b_pipeline_jobs ORDER BY created_at DESC LIMIT 30",
      )
      .all() as Row[]
  ).map((r) => getPipelineJob(String(r.id))!);
}

export function withLiveMatchingPreparations(job: PipelineJob): PipelineJob {
  const cards = listSignedEmailPreparationsForBatch(job.id);
  return { ...job, items: job.items.map((item) => {
    const matching = item.prospectId ? cards.get(item.prospectId) : undefined;
    return { ...item, receipts: {
      ...item.receipts, matchingPrepared: Boolean(matching),
      ...(matching ? { matchingCardId: matching.id } : {}),
    } };
  }) };
}
export function hasPendingPipelineWork() {
  return Boolean(
    pipelineDb()
      .prepare(
        "SELECT 1 FROM b2b_pipeline_items i JOIN b2b_pipeline_jobs j ON j.id=i.job_id WHERE j.state='active' AND i.state IN ('queued','running') LIMIT 1",
      )
      .get(),
  );
}
export function createPipelineJob(raw: CreatePipelineJob): PipelineJob {
  const input = createPipelineJobSchema.parse(raw),
    db = pipelineDb(),
    hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const prior = db
    .prepare(
      "SELECT id,payload_hash FROM b2b_pipeline_jobs WHERE idempotency_key=?",
    )
    .get(input.idempotencyKey) as Row | undefined;
  if (prior) {
    if (prior.payload_hash !== hash)
      throw new PipelineError(
        "Clé de lancement déjà utilisée pour un autre lot.",
        409,
      );
    return getPipelineJob(String(prior.id))!;
  }
  const id = randomUUID(),
    now = new Date().toISOString(),
    seen = new Set<string>();
  const all = input.companies.some((company) => !company.companyId && !company.registrySiren) ? allPipelineAccounts() : [];
  db.exec("BEGIN IMMEDIATE");
  try {
  const matchSourcingCrm = input.companies.some((company) => company.sourcingRunId) ? sourcingIdentityIndex(db) : null;
  const rows = input.companies
    .map((c) => {
      const source = c.sourcingRunId && c.registrySiren
        ? assertSourcingQualificationInput(c.sourcingRunId,c.registrySiren) : null;
      if (source && matchSourcingCrm?.(source)) return null;
      let p = c.companyId ? getProspect(c.companyId) : null;
      if (c.companyId && !p)
        throw new PipelineError(
          "Une entreprise sélectionnée n’existe plus.",
          404,
        );
      if (p && c.registrySiren && getProspectByFrenchIdentity(c.registrySiren)?.id !== p.id)
        throw new PipelineError("La fiche CRM ne correspond pas au SIREN du compte sélectionné.",409);
      if (!p && (c.companyName || c.registrySiren)) {
        const matches = inputCompanyMatches(c, all);
        if (matches.length > 1)
          throw new PipelineError(
            `Plusieurs fiches correspondent à ${c.companyName}. Sélectionnez le compte CRM.`,
            409,
          );
        p = matches[0] ?? null;
      }
      const key =
        p?.id ?? c.registrySiren ??
        c.source?.companyUrl ??
        companyNameKey(c.companyName!) + (c.website ?? "");
      if (seen.has(key)) return null;
      seen.add(key);
      return {
        input: { ...c, ...(source ? {companyName:source.companyName,country:"France"} : {}),
          ...(p ? { companyName: p.snapshot.companyName } : {}) },
        prospectId: p?.id ?? null,
      };
    })
    .filter((x) => x !== null);
    db.prepare("INSERT INTO b2b_pipeline_jobs VALUES(?,?,?,?,?,?,?)").run(
      id,
      input.idempotencyKey,
      hash,
      rows.length ? "active" : "completed",
      JSON.stringify(input.config),
      now,
      now,
    );
    for (const row of rows)
      db.prepare(
        "INSERT INTO b2b_pipeline_items(id,job_id,input_json,prospect_id,updated_at) VALUES(?,?,?,?,?)",
      ).run(randomUUID(), id, JSON.stringify(row.input), row.prospectId, now);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return getPipelineJob(id)!;
}
export function controlPipelineJob(
  id: string,
  action: "pause" | "resume" | "cancel" | "retry",
  evidenceRetryIds?: string[],
) {
  const db = pipelineDb(),
    job = getPipelineJob(id);
  if (!job) throw new PipelineError("Lot introuvable.", 404);
  if (job.state === "cancelled")
    throw new PipelineError(
      "Un lot arrêté ne peut plus être repris. Créez un nouveau lot.",
      409,
    );
  if (action === "resume" && job.state !== "paused")
    throw new PipelineError("Seul un lot en pause peut être repris.", 409);
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    if (action === "retry" && evidenceRetryIds) {
      db.prepare(`UPDATE b2b_pipeline_items SET state='queued',stage='research',error=NULL,lease_until=NULL,lease_token=NULL,
        receipts_json=json_remove(receipts_json,'$.repairCount')
        WHERE job_id=? AND id IN (${evidenceRetryIds.map(() => "?").join(",")})
          AND state='needs_enrichment' AND prospect_id IS NULL
          AND coalesce(json_array_length(json_extract(receipts_json,'$.strategyNoteIds')),0)=0`).run(id,...evidenceRetryIds);
    } else if (action === "retry")
      db.prepare(
        `UPDATE b2b_pipeline_items SET state='queued',error=NULL,lease_until=NULL,lease_token=NULL,
         stage=CASE WHEN stage='research' AND research_json IS NOT NULL AND error IN (?,?,?)
           THEN 'verify' ELSE stage END
         WHERE job_id=? AND state='failed'`,
      ).run(...researchEvidenceFormatErrors,id);
    const state =
      action === "pause"
        ? "paused"
        : action === "cancel"
          ? "cancelled"
          : "active";
    db.prepare(
      "UPDATE b2b_pipeline_jobs SET state=?,updated_at=? WHERE id=?",
    ).run(state, now, id);
    if (action === "cancel")
      db.prepare(
        "UPDATE b2b_pipeline_items SET state='cancelled' WHERE job_id=? AND state='queued'",
      ).run(id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return getPipelineJob(id)!;
}
export function claimPipelineItem() {
  const db = pipelineDb(),
    now = new Date().toISOString(),
    token = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    // A lease is longer than the bounded subprocess timeout. Recovery reuses stage checkpoints.
    const row = db
      .prepare(
        `SELECT i.* FROM b2b_pipeline_items i JOIN b2b_pipeline_jobs j ON j.id=i.job_id WHERE j.state='active' AND (i.state='queued' OR (i.state='running' AND i.lease_until<?)) ORDER BY j.created_at,i.rowid LIMIT 1`,
      )
      .get(now) as Row | undefined;
    if (!row) {
      db.exec("COMMIT");
      return null;
    }
    db.prepare(
      "UPDATE b2b_pipeline_items SET state='running',lease_token=?,lease_until=?,attempts=attempts+1,updated_at=? WHERE id=?",
    ).run(
      token,
      new Date(Date.now() + 25 * 60_000).toISOString(),
      now,
      String(row.id),
    );
    db.exec("COMMIT");
    return {
      item: itemFromRow({
        ...row,
        state: "running",
        attempts: Number(row.attempts) + 1,
      }),
      token,
      job: getPipelineJob(String(row.job_id))!,
    };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
export function savePipelineItem(item: PipelineItem, token: string) {
  const db = pipelineDb();
  const changes = db
    .prepare(
      `UPDATE b2b_pipeline_items SET prospect_id=?,stage=?,state=?,research_json=?,audit_json=?,receipts_json=?,metrics_json=?,error=?,updated_at=?,lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?`,
    )
    .run(
      item.prospectId,
      item.stage,
      item.state,
      item.research ? JSON.stringify(item.research) : null,
      item.audit ? JSON.stringify(item.audit) : null,
      JSON.stringify(item.receipts),
      JSON.stringify(item.metrics),
      item.error,
      new Date().toISOString(),
      item.id,
      token,
    ).changes;
  if (!changes)
    throw new PipelineError("L’étape a été reprise par un autre worker.", 409);
  const remaining = db
    .prepare(
      "SELECT count(*) AS n FROM b2b_pipeline_items WHERE job_id=? AND state IN ('queued','running')",
    )
    .get(item.jobId) as { n: number };
  db.prepare(
    "UPDATE b2b_pipeline_jobs SET state=CASE WHEN state='active' AND ?=0 THEN 'completed' ELSE state END,updated_at=? WHERE id=?",
  ).run(remaining.n, new Date().toISOString(), item.jobId);
}
export function checkpointPipelineItem(item: PipelineItem, token: string) {
  const n = pipelineDb()
    .prepare(
      "UPDATE b2b_pipeline_items SET prospect_id=?,receipts_json=?,metrics_json=?,research_json=?,audit_json=?,updated_at=? WHERE id=? AND lease_token=?",
    )
    .run(
      item.prospectId,
      JSON.stringify(item.receipts),
      JSON.stringify(item.metrics),
      item.research ? JSON.stringify(item.research) : null,
      item.audit ? JSON.stringify(item.audit) : null,
      new Date().toISOString(),
      item.id,
      token,
    ).changes;
  if (!n) throw new PipelineError("Lease du traitement perdue.", 409);
}
