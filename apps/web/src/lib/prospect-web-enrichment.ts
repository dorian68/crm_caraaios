import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { addProspectActivity, createProspectContact, getProspect, getProspectCrmDatabase, recordProspectWebEvidence, updateProspect } from "./prospect-factory-crm-db";
import type { ProspectEnrichment } from "./prospect-factory-crm-contract";
import { WebEnrichmentError, publicWebsiteUrl } from "./prospect-web-network";
import { exploreProspect, type ExplorationDependencies } from "./prospect-web-explorer";
import { describeWebEnrichment, type WebEnrichmentMode, type WebEnrichmentRun } from "./prospect-web-enrichment-contract";
import { publishedPhoneKey } from "./prospect-contact-values";
export { WebEnrichmentError, publicWebsiteUrl, fetchPublicWebPage, robotsAllows } from "./prospect-web-network";
export { extractPublicContacts } from "./prospect-web-extract";
type RunRecord = { payload_json: string };
const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
const normalize = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function db() {
  const d = getProspectCrmDatabase();
  d.exec(`CREATE TABLE IF NOT EXISTS prospect_web_enrichment_runs (
    id TEXT PRIMARY KEY, prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
    request_key TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL,
    input_json TEXT, lease_token TEXT, lease_until TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE(prospect_id, request_key));
    CREATE INDEX IF NOT EXISTS prospect_web_enrichment_latest ON prospect_web_enrichment_runs(prospect_id, created_at DESC);`);
  const columns = new Set((d.prepare("PRAGMA table_info(prospect_web_enrichment_runs)").all() as Array<{ name: string }>).map(c => c.name));
  for (const [name, sql] of [["input_json", "TEXT"], ["lease_token", "TEXT"], ["lease_until", "TEXT"], ["attempts", "INTEGER NOT NULL DEFAULT 0"]]) if (!columns.has(name)) d.exec(`ALTER TABLE prospect_web_enrichment_runs ADD COLUMN ${name} ${sql}`);
  return d;
}
function save(run: WebEnrichmentRun) { db().prepare("UPDATE prospect_web_enrichment_runs SET payload_json=? WHERE id=? AND prospect_id=?").run(JSON.stringify(run), run.id, run.prospectId); return run; }
function readRun(database: ReturnType<typeof db>, row: RunRecord): WebEnrichmentRun | null {
  const run = JSON.parse(row.payload_json) as WebEnrichmentRun;
  const updatedAt = Date.parse(run.progress?.updatedAt || run.createdAt);
  if (run.state !== "running" || !Number.isFinite(updatedAt) || Date.now() - updatedAt <= 480_000) return run;

  const job = database.prepare("SELECT input_json,attempts FROM prospect_web_enrichment_runs WHERE id=?")
    .get(run.id) as { input_json: string | null; attempts: number } | undefined;
  if (!job) return null;
  run.state = job.input_json && job.attempts < 2 ? "queued" : "failed";
  run.completedAt = run.state === "failed" ? new Date().toISOString() : null;
  run.warnings.push(run.state === "queued" ? "Recherche interrompue. Elle va reprendre automatiquement." : "Recherche interrompue. Vous pouvez la relancer.");
  const updated = database.prepare(`
    UPDATE prospect_web_enrichment_runs SET payload_json=?, lease_token=NULL, lease_until=NULL
    WHERE id=? AND payload_json=?
  `).run(JSON.stringify(run), run.id, row.payload_json);
  if (!updated.changes) {
    const current = database.prepare("SELECT payload_json FROM prospect_web_enrichment_runs WHERE id=?").get(run.id) as RunRecord | undefined;
    return current ? JSON.parse(current.payload_json) as WebEnrichmentRun : null;
  }
  return run;
}

export function getWebEnrichment(prospectId: string, mode: WebEnrichmentMode = "full") {
  if (!getProspect(prospectId)) throw new WebEnrichmentError("Ce prospect est introuvable.", 404);
  const database = db();
  const row = database.prepare(`SELECT payload_json FROM prospect_web_enrichment_runs
    WHERE prospect_id=? AND coalesce(json_extract(payload_json, '$.mode'), 'full')=?
    ORDER BY created_at DESC,id DESC LIMIT 1`).get(prospectId, mode) as RunRecord | undefined;
  return row ? readRun(database, row) : null;
}

export function listWebEnrichmentActivity() {
  const database = db();
  const rows = database.prepare(`
    WITH latest AS (
      SELECT runs.id, runs.created_at, runs.payload_json, prospects.company_name,
        json_extract(runs.payload_json, '$.state') IN ('queued', 'running') AS active
      FROM prospect_web_enrichment_runs AS runs
      JOIN prospect_factory_prospects AS prospects ON prospects.id = runs.prospect_id
      WHERE runs.id = (
        SELECT recent.id FROM prospect_web_enrichment_runs AS recent
        WHERE recent.prospect_id = runs.prospect_id
          AND coalesce(json_extract(recent.payload_json, '$.mode'), 'full') = coalesce(json_extract(runs.payload_json, '$.mode'), 'full')
        ORDER BY recent.created_at DESC, recent.id DESC LIMIT 1
      )
    ), ranked AS (
      SELECT latest.*, row_number() OVER (PARTITION BY active ORDER BY created_at DESC, id DESC) AS category_rank
      FROM latest
    )
    SELECT payload_json, company_name FROM ranked
    WHERE active OR category_rank <= 12
    ORDER BY active DESC, created_at DESC, id DESC
  `).all() as Array<RunRecord & { company_name: string }>;
  return rows.flatMap(row => {
    const run = readRun(database, row);
    return run ? [describeWebEnrichment(run, row.company_name)] : [];
  });
}
type WebEnrichmentSearchInput = { requestId: string; website?: string; mode?: WebEnrichmentMode };

export async function searchWebEnrichment(prospectId: string, input: WebEnrichmentSearchInput, deps: Partial<ExplorationDependencies> = {}) {
  const p = getProspect(prospectId); if (!p) throw new WebEnrichmentError("Ce prospect est introuvable.", 404);
  if (input.website) publicWebsiteUrl(input.website);
  const d = db();
  const run: WebEnrichmentRun = { id: randomUUID(), prospectId, mode: input.mode, state: "running", createdAt: new Date().toISOString(), completedAt: null, candidates: [], sources: [], warnings: [], appliedCandidateIds: [], searches: [] };
  d.exec("BEGIN IMMEDIATE");
  try {
    const existing = d.prepare("SELECT payload_json FROM prospect_web_enrichment_runs WHERE prospect_id=? AND request_key=?").get(prospectId, input.requestId) as RunRecord | undefined;
    const latest = existing ? JSON.parse(existing.payload_json) as WebEnrichmentRun : getWebEnrichment(prospectId, input.mode);
    if (existing || latest?.state === "running" || latest?.state === "queued") { d.exec("COMMIT"); return latest!; }
    d.prepare("INSERT INTO prospect_web_enrichment_runs(id,prospect_id,request_key,created_at,payload_json) VALUES(?,?,?,?,?)").run(run.id, prospectId, input.requestId, run.createdAt, JSON.stringify(run));
    d.exec("COMMIT");
  } catch (error) { d.exec("ROLLBACK"); throw error; }
  return save(await exploreProspect(p, run, input.website, deps, progress => save(progress)));
}

/** Durable job creation is separate from the HTTP/browser lifetime. */
export function queueWebEnrichment(prospectId: string, input: WebEnrichmentSearchInput) {
  if (!getProspect(prospectId)) throw new WebEnrichmentError("Ce prospect est introuvable.", 404);
  if (input.website) publicWebsiteUrl(input.website);
  const d = db(); d.exec("BEGIN IMMEDIATE");
  try {
    const row = d.prepare("SELECT payload_json FROM prospect_web_enrichment_runs WHERE prospect_id=? AND request_key=?").get(prospectId, input.requestId) as RunRecord | undefined;
    const previous = row ? JSON.parse(row.payload_json) as WebEnrichmentRun : getWebEnrichment(prospectId, input.mode);
    if (row || previous?.state === "queued" || previous?.state === "running") { d.exec("COMMIT"); return previous!; }
    const run: WebEnrichmentRun = { id: randomUUID(), prospectId, mode: input.mode, state: "queued", createdAt: new Date().toISOString(), completedAt: null, candidates: [], sources: [], warnings: [], searches: [], appliedCandidateIds: [], progress: { phase: "Recherche en attente", documents: 0, rounds: 0, updatedAt: new Date().toISOString() } };
    d.prepare("INSERT INTO prospect_web_enrichment_runs(id,prospect_id,request_key,created_at,payload_json,input_json) VALUES(?,?,?,?,?,?)").run(run.id, prospectId, input.requestId, run.createdAt, JSON.stringify(run), JSON.stringify(input));
    d.exec("COMMIT"); return run;
  } catch (error) { d.exec("ROLLBACK"); throw error; }
}
export async function workNextWebEnrichment(deps: Partial<ExplorationDependencies> = {}) {
  const d = db(), token = randomUUID(); let run: WebEnrichmentRun | null = null, input: { website?: string } = {};
  d.exec("BEGIN IMMEDIATE");
  try {
    const rows = d.prepare("SELECT payload_json,input_json,lease_until,attempts FROM prospect_web_enrichment_runs WHERE input_json IS NOT NULL AND json_extract(payload_json,'$.state') IN ('queued','running') ORDER BY created_at LIMIT 500").all() as Array<RunRecord & { input_json: string; lease_until: string | null; attempts: number }>;
    for (const row of rows) {
      const candidate = JSON.parse(row.payload_json) as WebEnrichmentRun;
      if (candidate.state !== "queued" && !(candidate.state === "running" && row.lease_until && Date.parse(row.lease_until) < Date.now() && row.attempts < 2)) continue;
      run = { ...candidate, state: "running", completedAt: null, candidates: [], sources: [], searches: [], coverage: undefined };
      input = JSON.parse(row.input_json);
      d.prepare("UPDATE prospect_web_enrichment_runs SET payload_json=?,lease_token=?,lease_until=?,attempts=attempts+1 WHERE id=?").run(JSON.stringify(run), token, new Date(Date.now() + 480_000).toISOString(), run.id); break;
    }
    d.exec("COMMIT");
  } catch (error) { d.exec("ROLLBACK"); throw error; }
  if (!run) return { worked: false };
  const prospect = getProspect(run.prospectId);
  if (!prospect) return { worked: false };
  const update = (value: WebEnrichmentRun) => {
    const result = d.prepare("UPDATE prospect_web_enrichment_runs SET payload_json=?,lease_until=? WHERE id=? AND lease_token=?").run(JSON.stringify(value), new Date(Date.now() + 480_000).toISOString(), value.id, token);
    if (!result.changes) throw new WebEnrichmentError("Le traitement a été repris par un autre worker.", 409);
  };
  const finished = await exploreProspect(prospect, run, input.website, deps, update);
  update(finished);
  d.prepare("UPDATE prospect_web_enrichment_runs SET lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?").run(run.id, token);
  return { worked: true, runId: run.id, state: finished.state };
}
export function applyWebEnrichment(prospectId: string, input: { runId: string; candidateIds: string[]; expectedVersion: number }, actorRole: string) {
  const d = db(); d.exec("BEGIN IMMEDIATE");
  try {
    const row = d.prepare("SELECT payload_json FROM prospect_web_enrichment_runs WHERE id=? AND prospect_id=?").get(input.runId, prospectId) as RunRecord | undefined;
    if (!row) throw new WebEnrichmentError("Ce résultat d’enrichissement est introuvable.", 404);
    const run = JSON.parse(row.payload_json) as WebEnrichmentRun;
    if (run.state === "running" || run.state === "queued") throw new WebEnrichmentError("La recherche n’est pas terminée.", 409);
    const selected = [...new Set(input.candidateIds)];
    if (selected.some(id => !run.candidates.some(c => c.id === id))) throw new WebEnrichmentError("Une proposition ne correspond pas à ce résultat.");
    const remaining = selected.filter(id => !run.appliedCandidateIds.includes(id));
    if (!remaining.length) { const prospect = getProspect(prospectId); d.exec("COMMIT"); return { run, prospect, idempotent: true }; }
    const current = getProspect(prospectId); if (!current) throw new WebEnrichmentError("Ce prospect est introuvable.", 404);
    if (current.version !== input.expectedVersion) throw new WebEnrichmentError("La fiche a changé. Rechargez-la avant de valider les propositions.", 409);
    const enrichment: Partial<ProspectEnrichment> = {}, fields = new Set<string>();
    for (const id of remaining) {
      const candidate = run.candidates.find(c => c.id === id)!;
      if (candidate.disputed) throw new WebEnrichmentError("Cette proposition possède des preuves contradictoires. Vérifiez-la avant toute saisie manuelle.", 409);
      if (run.mode === "contacts" && candidate.person && (candidate.field === "phone" || candidate.field === "email")) {
        throw new WebEnrichmentError("Sélectionnez l’interlocuteur pour enregistrer ses coordonnées.", 422);
      }
      if (candidate.field === "business" || candidate.field === "fact") {
        recordProspectWebEvidence(prospectId, (candidate.evidenceSources?.length ? candidate.evidenceSources : [{ url: candidate.sourceUrl, excerpt: candidate.excerpt, collectedAt: candidate.collectedAt }]).map(e => ({ statement: candidate.value, url: e.url, researchedAt: e.collectedAt, sourceType: e.sourceKind === "company" ? "official_website" as const : e.sourceKind === "report" ? "report" as const : e.sourceKind === "registry" ? "regulatory" as const : "secondary" as const })));
      } else if (candidate.field === "contact") {
        const person = candidate.person; if (!person) continue;
        const duplicate = current.contacts.find(c => normalize(c.name) === normalize(person.name) || (person.email && c.email?.toLowerCase() === person.email.toLowerCase()) || (person.linkedin && c.linkedin === person.linkedin));
        if (!duplicate) createProspectContact(prospectId, { name: person.name, inputTitle: person.title ?? null, email: person.email ?? null, phone: person.phone ?? null, linkedin: person.linkedin ?? null, evidenceType: candidate.recommended === false || candidate.confidence === "domain" ? "to_confirm" : "official", sourceUrl: candidate.sourceUrl, sourceRowOrRecord: `${candidate.collectedAt} · ${candidate.publicationYear ? `Publication ${candidate.publicationYear} · ` : ""}${candidate.excerpt}` }, { withinTransaction: true });
      } else {
        if (fields.has(candidate.field)) throw new WebEnrichmentError("Choisissez une seule proposition par champ de la fiche.");
        const saved = current.enrichment[candidate.field] || (candidate.field === "address" ? null : current.snapshot[candidate.field]);
        const comparable = (value: string) => candidate.field === "phone" ? publishedPhoneKey(value) : value.trim().toLowerCase().replace(/\/$/, "");
        if (saved?.trim() && comparable(saved) !== comparable(candidate.value)) throw new WebEnrichmentError(`Le champ ${candidate.field === "email" ? "e-mail" : candidate.field === "phone" ? "téléphone" : candidate.field === "website" ? "site" : "adresse"} est déjà renseigné. Modifiez-le explicitement dans la fiche pour remplacer sa valeur.`, 409);
        fields.add(candidate.field); enrichment[candidate.field] = candidate.value;
      }
    }
    if (Object.keys(enrichment).length) updateProspect(prospectId, { enrichment });
    addProspectActivity(prospectId, { type: "enrichment", direction: "internal", subject: "Enrichissement web validé", body: `${remaining.length} proposition(s) publiée(s) validée(s).`, actorRole, idempotencyKey: `web-enrichment:${run.id}:${hash(remaining.slice().sort().join(","))}`, metadata: { webEnrichmentRunId: run.id, proposals: remaining.map(id => { const c = run.candidates.find(v => v.id === id)!; return { field: c.field, sourceUrl: c.sourceUrl, excerpt: c.excerpt, collectedAt: c.collectedAt }; }) } }, { withinTransaction: true });
    run.appliedCandidateIds.push(...remaining); save(run); const prospect = getProspect(prospectId); d.exec("COMMIT"); return { run, prospect, idempotent: false };
  } catch (error) { d.exec("ROLLBACK"); throw error; }
}
