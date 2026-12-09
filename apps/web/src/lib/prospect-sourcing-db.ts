import "server-only";

import { getProspectCrmDatabase } from "./prospect-factory-crm-db";

const initialized = new WeakSet<object>();

export function sourcingDb() {
  const db = getProspectCrmDatabase();
  if (!initialized.has(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS prospect_sourcing_runs (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        request_json TEXT NOT NULL,
        source_json TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('running','target_reached','exhausted')),
        scan_cursor TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS prospect_sourcing_runs_order_idx
        ON prospect_sourcing_runs(created_at DESC, id DESC);
      CREATE TABLE IF NOT EXISTS prospect_sourcing_entries (
        run_id TEXT NOT NULL REFERENCES prospect_sourcing_runs(id),
        siren TEXT NOT NULL,
        classification TEXT NOT NULL CHECK(classification IN ('target','surplus','outside','uncertain')),
        evidence_json TEXT NOT NULL,
        PRIMARY KEY(run_id, siren)
      );
      CREATE INDEX IF NOT EXISTS prospect_sourcing_class_idx
        ON prospect_sourcing_entries(run_id, classification, siren);
      CREATE TABLE IF NOT EXISTS prospect_sourcing_seed_evidence (
        run_id TEXT NOT NULL REFERENCES prospect_sourcing_runs(id),
        siren TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        PRIMARY KEY(run_id, siren)
      );
    `);
    const columns = db.prepare("PRAGMA table_info(prospect_sourcing_runs)").all();
    if (!columns.some((column) => column.name === "background_error"))
      db.exec("ALTER TABLE prospect_sourcing_runs ADD COLUMN background_error TEXT");
    if (!columns.some((column) => column.name === "novelty_policy"))
      db.exec("ALTER TABLE prospect_sourcing_runs ADD COLUMN novelty_policy TEXT");
    const entries = db.prepare("PRAGMA table_info(prospect_sourcing_entries)").all();
    if (!entries.some((column) => column.name === "crm_exclusion"))
      db.exec("ALTER TABLE prospect_sourcing_entries ADD COLUMN crm_exclusion INTEGER NOT NULL DEFAULT 0");
    initialized.add(db);
  }
  return db;
}

export function sourcingWrite<T>(operation: () => T): T {
  const db = sourcingDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
