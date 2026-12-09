import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { getProspectCrmDatabase } from "./prospect-factory-crm-db";
import type { Research } from "./b2b-orchestrator-contract";

const initialized = new WeakSet<object>();

export function recordAuditedCompanySignals(prospectId: string, research: Research) {
  if (!research.signals.length) return [];
  const db = getProspectCrmDatabase();
  if (!initialized.has(db)) {
    // Keep the shared CRM/MCP contract for installations without a prior signal table.
    db.exec(`
      CREATE TABLE IF NOT EXISTS prospect_factory_company_signals (
        id TEXT PRIMARY KEY,
        prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('job_posting','article','press_release','company_announcement','funding','leadership_change','product_launch','website','other')),
        title TEXT NOT NULL, description TEXT NOT NULL,
        readiness_dimension TEXT NOT NULL CHECK(readiness_dimension IN ('fit','timing','both','unknown')),
        interpretation TEXT NOT NULL DEFAULT '',
        evidence_type TEXT NOT NULL CHECK(evidence_type IN ('observed','verified','declared','inferred','unknown')),
        source_reference TEXT, source_url TEXT, published_at TEXT, observed_at TEXT, archived_at TEXT,
        idempotency_key TEXT, version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
        created_by TEXT NOT NULL, updated_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS prospect_factory_company_signals_prospect_idx ON prospect_factory_company_signals(prospect_id, archived_at, observed_at DESC, created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS prospect_factory_company_signals_idempotency_idx ON prospect_factory_company_signals(prospect_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
    `);
    initialized.add(db);
  }
  const byId = new Map(research.sources.map((source) => [source.id,source]));
  const add = db.prepare(`INSERT INTO prospect_factory_company_signals
    (id, prospect_id, kind, title, description, readiness_dimension, interpretation, evidence_type,
     source_reference, source_url, published_at, observed_at, idempotency_key, created_by, updated_by, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,'verified',?,?,?,?,?,'b2b_orchestrator','b2b_orchestrator',?,?)
    ON CONFLICT(prospect_id,idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`);
  const existing = db.prepare("SELECT id FROM prospect_factory_company_signals WHERE prospect_id=? AND idempotency_key=?");
  const observedAt = new Date().toISOString();
  const signalIds = new Set<string>();
  for (const signal of research.signals) {
    const sources = signal.sourceIds.flatMap((id) => byId.get(id) ?? []);
    const source = sources.find((candidate) => candidate.kind === "primary") ?? sources[0];
    if (!source) continue;
    const kind = signal.kind ?? (source.kind === "primary" ? "website" : "article");
    const key = "b2b:signal:" + createHash("sha256").update(JSON.stringify([
      source.url, source.quote.trim().toLowerCase(), signal.eventDate,
    ])).digest("hex").slice(0,40);
    add.run(randomUUID(),prospectId,kind,signal.title,signal.fact,
      signal.eventDate ? "both" : "fit",signal.interpretation,
      sources.map((candidate) => candidate.url).join("\n"),source.url,source.publishedAt,observedAt,key,observedAt,observedAt);
    const saved = existing.get(prospectId,key);
    if (saved) signalIds.add(String(saved.id));
  }
  return [...signalIds];
}
