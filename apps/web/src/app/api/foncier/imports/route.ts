import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { FoncierDataError, foncierPublicPath, withFoncierPublic } from "@/lib/foncier-db";
import { foncierAdminActor, foncierBody, foncierError, foncierGate, foncierResponse } from "@/lib/foncier-http";
import { foncierImportSchema } from "@/lib/foncier-validation";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: NextRequest) {
  const rejected = foncierGate(request, { admin: true }); if (rejected) return rejected;
  try { return foncierResponse(withFoncierPublic(db => ({ runs: db.prepare("SELECT * FROM foncier_runs ORDER BY started_at DESC LIMIT 100").all(), jobs: db.prepare("SELECT * FROM foncier_jobs ORDER BY created_at DESC LIMIT 100").all() }), () => ({ runs: [], jobs: [] }))); } catch (error) { return foncierError(error); }
}
export async function POST(request: NextRequest) {
  const rejected = foncierGate(request, { admin: true, mutation: true, ingestion: true }); if (rejected) return rejected;
  try {
    const parsed = foncierImportSchema.safeParse(await foncierBody(request));
    if (!parsed.success) return foncierResponse({ error: "Demande d’import invalide.", code: "INVALID_INPUT" }, 422);
    if (!existsSync(foncierPublicPath())) throw new FoncierDataError("Initialiser le stockage foncier avant de planifier un import.", "PUBLIC_STORAGE_REQUIRED");
    const db = new DatabaseSync(foncierPublicPath());
    try {
      db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
      if (!db.prepare("SELECT code FROM foncier_communes WHERE code=? AND department='971'").get(parsed.data.commune)) throw new FoncierDataError("Commune hors du référentiel administratif de Guadeloupe.", "INVALID_COMMUNE", 422);
      const { source, commune, action } = parsed.data;
      let job = db.prepare("SELECT * FROM foncier_jobs WHERE source=? AND commune_code=? AND action=? AND status IN ('queued','running') ORDER BY created_at LIMIT 1").get(source, commune, action);
      const created = !job;
      if (!job) {
        const id = randomUUID();
        db.prepare("INSERT INTO foncier_jobs(id,source,commune_code,action,status,created_at,requested_by) VALUES(?,?,?,?,'queued',?,?)").run(id, source, commune, action, new Date().toISOString(), foncierAdminActor(request));
        job = db.prepare("SELECT * FROM foncier_jobs WHERE id=?").get(id);
      }
      db.exec("COMMIT");
      return foncierResponse({ job, created, workerRequired: true }, created ? 202 : 200);
    } catch (error) { db.exec("ROLLBACK"); throw error; } finally { db.close(); }
  } catch (error) { return foncierError(error); }
}
