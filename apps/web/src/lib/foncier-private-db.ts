import "server-only";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { foncierPrivatePath, FoncierDataError, parseFoncierJson } from "./foncier-db";
import type { FoncierEvidence, FoncierParcelDetail, FoncierProspect, FoncierQualificationStatus, FoncierVerificationStatus } from "./foncier-contract";

type Row = Record<string, unknown>;
export type FoncierProspectPatch = {
  expectedVersion: number; status?: FoncierQualificationStatus; notes?: string; nextActionAt?: string | null;
  propertyVerification?: FoncierVerificationStatus; indivisionVerification?: FoncierVerificationStatus;
  evidence?: Array<{ title: string; url: string | null; date: string | null }>;
};
function withPrivate<T>(operation: (db: DatabaseSync) => T): T {
  if (!existsSync(foncierPrivatePath())) throw new FoncierDataError("Le suivi foncier n’est pas configuré.", "PRIVATE_STORAGE_REQUIRED");
  const db = new DatabaseSync(foncierPrivatePath());
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;");
    if (!db.prepare("SELECT name FROM sqlite_master WHERE name='foncier_private_schema'").get()) throw new FoncierDataError("Le suivi foncier n’est pas configuré.", "PRIVATE_STORAGE_REQUIRED");
    return operation(db);
  } finally { db.close(); }
}
function prospect(row: Row): FoncierProspect {
  return { id: String(row.id), parcelId: String(row.parcel_id), reference: String(row.reference), communeCode: String(row.commune_code), communeName: String(row.commune_name), status: row.status as FoncierQualificationStatus, notes: String(row.notes), nextActionAt: row.next_action_at as string | null, propertyVerification: row.property_verification as FoncierVerificationStatus, indivisionVerification: row.indivision_verification as FoncierVerificationStatus, evidence: parseFoncierJson<FoncierEvidence[]>(row.evidence_json, []), version: Number(row.version), createdAt: String(row.created_at), updatedAt: String(row.updated_at), sourceVersionId: String(row.source_version_id) };
}
export function listFoncierProspects(workspaceId: string, input: { parcelId?: string; status?: FoncierQualificationStatus; limit?: number; offset?: number } = {}) {
  return withPrivate(db => {
    const where = ["workspace_id=?"], values: Array<string | number> = [workspaceId];
    if (input.parcelId) { where.push("parcel_id=?"); values.push(input.parcelId); }
    if (input.status) { where.push("status=?"); values.push(input.status); }
    const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM foncier_prospects WHERE ${where.join(" AND ")}`).get(...values) as Row).n);
    const limit = Math.min(input.limit ?? 100, 500), offset = input.offset ?? 0;
    const items = (db.prepare(`SELECT * FROM foncier_prospects WHERE ${where.join(" AND ")} ORDER BY updated_at DESC,id LIMIT ? OFFSET ?`).all(...values, limit, offset) as Row[]).map(prospect);
    return { items, total, limit, offset };
  });
}
export function scopedFoncierParcelIds(workspaceId: string, status?: FoncierQualificationStatus): string[] {
  return withPrivate(db => {
    const rows = db.prepare(`SELECT parcel_id FROM foncier_prospects WHERE workspace_id=?${status ? " AND status=?" : ""} LIMIT 10001`).all(...(status ? [workspaceId, status] : [workspaceId])) as Row[];
    if (rows.length > 10000) throw new FoncierDataError("Le périmètre de suivi est trop large. Affinez la qualification.", "SCOPE_TOO_LARGE", 422);
    return rows.map(row => String(row.parcel_id));
  });
}
export function addFoncierProspect(workspaceId: string, detail: FoncierParcelDetail) {
  return withPrivate(db => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const properties = detail.parcel.properties;
      const existing = db.prepare("SELECT * FROM foncier_prospects WHERE workspace_id=? AND parcel_id=?").get(workspaceId, properties.id) as Row | undefined;
      if (existing) { db.exec("COMMIT"); return { prospect: prospect(existing), created: false }; }
      const id = randomUUID(), now = new Date().toISOString();
      db.prepare("INSERT INTO foncier_prospects(id,workspace_id,parcel_id,reference,commune_code,commune_name,source_version_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, workspaceId, properties.id, properties.reference, properties.communeCode, properties.communeName, properties.versionId, now, now);
      db.prepare("INSERT INTO foncier_prospect_activities VALUES(?,?,?,?,?,?,?)").run(randomUUID(), workspaceId, id, "added", JSON.stringify({ parcelId: properties.id, sourceVersionId: properties.versionId }), now, `workspace:${workspaceId}`);
      const result = prospect(db.prepare("SELECT * FROM foncier_prospects WHERE workspace_id=? AND id=?").get(workspaceId, id) as Row);
      db.exec("COMMIT"); return { prospect: result, created: true };
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  });
}
export class FoncierConflict extends FoncierDataError {
  constructor(readonly current: FoncierProspect) { super("Cette qualification a été modifiée ailleurs. Les modifications locales restent à comparer.", "VERSION_CONFLICT", 409); }
}
export function updateFoncierProspect(workspaceId: string, id: string, patch: FoncierProspectPatch) {
  return withPrivate(db => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT * FROM foncier_prospects WHERE workspace_id=? AND id=?").get(workspaceId, id) as Row | undefined;
      if (!row) throw new FoncierDataError("Qualification introuvable dans cet espace.", "NOT_FOUND", 404);
      const before = prospect(row);
      if (before.version !== patch.expectedVersion) throw new FoncierConflict(before);
      const now = new Date().toISOString();
      const evidence = [...before.evidence];
      for (const value of patch.evidence ?? []) {
        if (!evidence.some(item => item.title === value.title && item.url === value.url && item.date === value.date)) evidence.push({ ...value, author: `workspace:${workspaceId}`, recordedAt: now, restriction: "private_workspace" });
      }
      if (evidence.length > 100) throw new FoncierDataError("Limite de justificatifs atteinte.", "EVIDENCE_LIMIT", 422);
      const next = { ...before, ...patch, evidence, version: before.version + 1, updatedAt: now };
      if ((next.propertyVerification === "documented" || next.indivisionVerification === "documented") && !evidence.length) throw new FoncierDataError("Un justificatif est requis pour une information documentée.", "EVIDENCE_REQUIRED", 422);
      db.prepare("UPDATE foncier_prospects SET status=?,notes=?,next_action_at=?,property_verification=?,indivision_verification=?,evidence_json=?,version=?,updated_at=? WHERE workspace_id=? AND id=? AND version=?").run(next.status, next.notes, next.nextActionAt, next.propertyVerification, next.indivisionVerification, JSON.stringify(evidence), next.version, now, workspaceId, id, before.version);
      const changed = Object.keys(patch).filter(key => key !== "expectedVersion");
      db.prepare("INSERT INTO foncier_prospect_activities VALUES(?,?,?,?,?,?,?)").run(randomUUID(), workspaceId, id, "updated", JSON.stringify({ changedFields: changed, before, after: next }), now, `workspace:${workspaceId}`);
      db.exec("COMMIT"); return next;
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  });
}
