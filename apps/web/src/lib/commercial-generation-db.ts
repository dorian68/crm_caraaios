import "server-only";
import { getProspectCrmDatabase } from "./prospect-factory-crm-db";
import type { CommercialAsset } from "./commercial-generation-contract";

export class CommercialGenerationError extends Error {
  constructor(message: string, public status = 422, public code = "INVALID_COMMERCIAL_GENERATION") { super(message); }
}
export function commercialGenerationDb() {
  const db = getProspectCrmDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS commercial_generation_assets (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, input_fingerprint TEXT NOT NULL,
    version INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS commercial_generation_versions (
    asset_id TEXT NOT NULL REFERENCES commercial_generation_assets(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY(asset_id,version)
  );
  CREATE INDEX IF NOT EXISTS commercial_generation_recent ON commercial_generation_assets(updated_at DESC);`);
  return db;
}
export function getCommercialGeneration(id: string, version?: number): CommercialAsset | null {
  const db = commercialGenerationDb();
  const row = version === undefined
    ? db.prepare("SELECT payload_json FROM commercial_generation_assets WHERE id=?").get(id)
    : db.prepare("SELECT payload_json FROM commercial_generation_versions WHERE asset_id=? AND version=?").get(id, version);
  return row ? JSON.parse(String(row.payload_json)) as CommercialAsset : null;
}
export function getCommercialGenerationForRequest(requestId: string, fingerprint: string): CommercialAsset | null {
  const row = commercialGenerationDb().prepare("SELECT payload_json,input_fingerprint FROM commercial_generation_assets WHERE request_key=?").get(requestId);
  if (!row) return null;
  if (row.input_fingerprint !== fingerprint) throw new CommercialGenerationError("Cette clé de génération a déjà été utilisée avec d’autres paramètres.", 409, "REQUEST_CONFLICT");
  return JSON.parse(String(row.payload_json)) as CommercialAsset;
}
export function listCommercialGenerations(limit = 30): CommercialAsset[] {
  return commercialGenerationDb().prepare("SELECT payload_json FROM commercial_generation_assets ORDER BY updated_at DESC,id DESC LIMIT ?").all(Math.max(1, Math.min(100, limit))).map(row => JSON.parse(String(row.payload_json)) as CommercialAsset);
}
export function commercialGenerationHistory(id: string) {
  return commercialGenerationDb().prepare("SELECT version,created_at FROM commercial_generation_versions WHERE asset_id=? ORDER BY version DESC").all(id).map(row => ({ version: Number(row.version), createdAt: String(row.created_at) }));
}
export function insertCommercialGeneration(asset: CommercialAsset, requestId: string, fingerprint: string) {
  const db = commercialGenerationDb(); db.exec("BEGIN IMMEDIATE");
  try {
    const existing = getCommercialGenerationForRequest(requestId, fingerprint);
    if (existing) { db.exec("COMMIT"); return existing; }
    db.prepare("INSERT INTO commercial_generation_assets(id,request_key,input_fingerprint,version,payload_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(asset.id, requestId, fingerprint, asset.version, JSON.stringify(asset), asset.createdAt, asset.updatedAt);
    db.prepare("INSERT INTO commercial_generation_versions(asset_id,version,payload_json,created_at) VALUES(?,?,?,?)").run(asset.id, asset.version, JSON.stringify(asset), asset.updatedAt);
    db.exec("COMMIT"); return asset;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
export function saveCommercialGeneration(asset: CommercialAsset, expectedVersion: number, withinTransaction = false) {
  const db = commercialGenerationDb();
  const begin = withinTransaction ? "SAVEPOINT commercial_asset_write" : "BEGIN IMMEDIATE";
  const commit = withinTransaction ? "RELEASE SAVEPOINT commercial_asset_write" : "COMMIT";
  const rollback = withinTransaction ? "ROLLBACK TO SAVEPOINT commercial_asset_write; RELEASE SAVEPOINT commercial_asset_write" : "ROLLBACK";
  db.exec(begin);
  try {
    if (asset.version !== expectedVersion + 1) throw new CommercialGenerationError("Version de génération invalide.");
    const changed = db.prepare("UPDATE commercial_generation_assets SET version=?,payload_json=?,updated_at=? WHERE id=? AND version=?").run(asset.version, JSON.stringify(asset), asset.updatedAt, asset.id, expectedVersion);
    if (!changed.changes) throw new CommercialGenerationError("Ce contenu a été modifié ailleurs. Rechargez sa dernière version.", 409, "ASSET_VERSION_CONFLICT");
    db.prepare("INSERT INTO commercial_generation_versions(asset_id,version,payload_json,created_at) VALUES(?,?,?,?)").run(asset.id, asset.version, JSON.stringify(asset), asset.updatedAt);
    db.exec(commit); return asset;
  } catch (error) { db.exec(rollback); throw error; }
}
/** Exact published playbook version only; a later manual playbook edition has its own context. */
export function getCommercialGenerationForPlaybook(playbookId: string, version: number): CommercialAsset | null {
  const row = commercialGenerationDb().prepare("SELECT payload_json FROM commercial_generation_assets WHERE json_extract(payload_json,'$.state')='applied' AND json_extract(payload_json,'$.application.playbookId')=? AND json_extract(payload_json,'$.application.playbookVersion')=? ORDER BY updated_at DESC LIMIT 1").get(playbookId, version);
  return row ? JSON.parse(String(row.payload_json)) as CommercialAsset : null;
}
