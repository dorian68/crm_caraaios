import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { getPublicDataCandidate } from "./public-data-pilot";
import type { PublicDataCandidate } from "./public-data-pilot-contract";
import { addProspectActivity, addProspectFromMap, getProspect, getProspectByFrenchIdentity, getProspectCrmDatabase, updateProspect } from "./prospect-factory-crm-db";
import { resolveMapProspect, type ResolvedMapProspect } from "./map-prospect-source";
import { mapProspectCrmHref } from "./map-prospect-contract";
import { fetchOfficialPublicData } from "./public-data-http";
import type { ProspectEnrichment, TrackedProspect } from "./prospect-factory-crm-contract";

export const PUBLIC_DATA_FIELDS = ["email", "phone", "website"] as const;
export type PublicDataField = typeof PUBLIC_DATA_FIELDS[number];
const labels: Record<PublicDataField, string> = { email: "E-mail de service", phone: "Téléphone", website: "Site internet" };
const communes = new Set("97101 97102 97103 97104 97105 97106 97107 97108 97109 97110 97111 97112 97113 97114 97115 97116 97117 97118 97119 97120 97121 97122 97124 97125 97126 97128 97129 97130 97131 97132 97133 97134".split(" "));
export class PublicDataCrmError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}
export type PublicDataPreview = {
  candidate: PublicDataCandidate;
  identity: { siren: string; siret: string; name: string; commune: string; sourceUrl: string; commercialOpposition?: false | null };
  prospectId: string | null; expectedVersion: number | null; href: string | null;
  fields: Array<{ field: PublicDataField; label: string; value: string; currentValue: string | null; selectable: boolean }>;
};
export type PublicDataApplyResult = {
  prospectId: string; href: string; receiptId: string; expectedVersion: number; created: boolean;
  appliedFields: PublicDataField[]; skippedFields: PublicDataField[]; idempotent: boolean;
};
export type PublicDataApplyInput = {
  candidateId: string; fingerprint: string; siret?: string; identityConfirmed: boolean;
  expectedVersion: number | null; fields: PublicDataField[];
};
export type PublicDataIdentitySuggestion = { siren: string; siret: string; name: string; commune: string; sourceUrl: string };

/** Search results are proposals only; application requires a separate exact identity check and review. */
export async function suggestPublicDataIdentities(candidateId: string): Promise<{ items: PublicDataIdentitySuggestion[] }> {
  const candidate = observation(candidateId, dependencies);
  const url = new URL("https://recherche-entreprises.api.gouv.fr/search");
  for (const [key, value] of Object.entries({ q: candidate.name, code_commune: candidate.communeCode, etat_administratif: "A", minimal: "true", include: "siege,matching_etablissements", per_page: "5", limite_matching_etablissements: "100" })) url.searchParams.set(key, value);
  let response: Response;
  try { response = await fetchOfficialPublicData(url, { cache: "no-store", signal: AbortSignal.timeout(8_000), headers: { Accept: "application/json", "User-Agent": "GUAD-public-data-pilot/1.0" } }); }
  catch { throw new PublicDataCrmError("La recherche officielle est indisponible. Réessayez ou renseignez un SIRET.", 503); }
  if (!response.ok) throw new PublicDataCrmError("La recherche officielle est indisponible. Réessayez ou renseignez un SIRET.", 503);
  const body = await response.json() as { results?: Array<Record<string, unknown>> }, items: PublicDataIdentitySuggestion[] = [];
  for (const company of body.results ?? []) {
    if (typeof company.siren !== "string" || !/^\d{9}$/.test(company.siren) || company.statut_diffusion !== "O" || company.etat_administratif !== "A" || (company.opposition_diffusion_commerciale !== false && company.opposition_diffusion_commerciale !== null)) continue;
    const locations = [...(Array.isArray(company.matching_etablissements) ? company.matching_etablissements : []), company.siege].filter(Boolean) as Array<Record<string, unknown>>;
    for (const location of locations) {
      if (typeof location.siret !== "string" || !/^\d{14}$/.test(location.siret) || !location.siret.startsWith(company.siren) || location.commune !== candidate.communeCode || location.etat_administratif !== "A" || location.statut_diffusion_etablissement !== "O" || items.some(item => item.siret === location.siret)) continue;
      const name = typeof company.nom_complet === "string" ? company.nom_complet : typeof company.nom_raison_sociale === "string" ? company.nom_raison_sociale : `Entreprise ${company.siren}`;
      items.push({ siren: company.siren, siret: location.siret, name: name.slice(0, 240), commune: candidate.commune, sourceUrl: `https://annuaire-entreprises.data.gouv.fr/etablissement/${location.siret}` });
      if (items.length === 10) return { items };
    }
  }
  return { items };
}

/** Current diffusibility and exact local establishment are checked at review/application time. */
async function verifyIdentity(candidate: PublicDataCandidate, siret: string) {
  const url = new URL("https://recherche-entreprises.api.gouv.fr/search");
  url.searchParams.set("q", siret); url.searchParams.set("per_page", "1");
  url.searchParams.set("minimal", "true"); url.searchParams.set("include", "siege,matching_etablissements");
  url.searchParams.set("limite_matching_etablissements", "100");
  let response: Response;
  try { response = await fetchOfficialPublicData(url, { cache: "no-store", signal: AbortSignal.timeout(8_000), headers: { Accept: "application/json", "User-Agent": "GUAD-public-data-pilot/1.0" } }); }
  catch { throw new PublicDataCrmError("La vérification officielle est indisponible. Réessayez.", 503); }
  if (!response.ok) throw new PublicDataCrmError("La vérification officielle est indisponible. Réessayez.", 503);
  const body = await response.json() as { results?: Array<Record<string, unknown>> };
  const company = body.results?.find(item => item.siren === siret.slice(0, 9));
  const locations = [...(Array.isArray(company?.matching_etablissements) ? company.matching_etablissements : []), company?.siege].filter(Boolean) as Array<Record<string, unknown>>;
  const location = locations.find(item => item.siret === siret);
  if (!company || company.statut_diffusion !== "O" || company.etat_administratif !== "A" || (company.opposition_diffusion_commerciale !== false && company.opposition_diffusion_commerciale !== null) || !location || location.statut_diffusion_etablissement !== "O" || location.etat_administratif !== "A" || !communes.has(String(location.commune)) || String(location.commune) !== candidate.communeCode) {
    throw new PublicDataCrmError("Cet établissement actif et diffusable n’a pas été confirmé dans la commune de la source.");
  }
  return { commercialOpposition: company.opposition_diffusion_commerciale === false ? false as const : null };
}
type Dependencies = { candidate: typeof getPublicDataCandidate; verify: typeof verifyIdentity; resolve: typeof resolveMapProspect };
const dependencies: Dependencies = { candidate: getPublicDataCandidate, verify: verifyIdentity, resolve: resolveMapProspect };
function observation(id: string, deps: Dependencies) {
  const candidate = deps.candidate(id);
  if (!candidate) throw new PublicDataCrmError("Cette observation est indisponible ou la source est désactivée. Rechargez la liste.", 404);
  if (candidate.matchStatus === "conflict") throw new PublicDataCrmError("L’identité publiée est contradictoire. Vérifiez la source avant de poursuivre.");
  return candidate;
}
function selectedIdentity(candidate: PublicDataCandidate, supplied?: string) {
  const siret = candidate.siret ?? supplied;
  if (!siret || !/^\d{14}$/.test(siret)) throw new PublicDataCrmError("Renseignez le SIRET de cet établissement pour vérifier son identité.", 422);
  if (candidate.siret && supplied && candidate.siret !== supplied) throw new PublicDataCrmError("Le SIRET ne correspond pas à celui de la source.");
  if (candidate.siren && !siret.startsWith(candidate.siren)) throw new PublicDataCrmError("Le SIRET ne correspond pas au SIREN publié.");
  return { siren: siret.slice(0, 9), siret };
}
function fieldValue(candidate: PublicDataCandidate, field: PublicDataField): string | null {
  if (field === "email" && candidate.emailClassification !== "functional") return null;
  return candidate[field];
}
function currentValue(prospect: TrackedProspect | null, field: PublicDataField) {
  return prospect?.enrichment[field] || prospect?.snapshot[field] || null;
}
export async function previewPublicData(candidateId: string, siret?: string, overrides: Partial<Dependencies> = {}): Promise<PublicDataPreview> {
  const deps = { ...dependencies, ...overrides }, candidate = observation(candidateId, deps), identity = selectedIdentity(candidate, siret);
  const disclosure = await deps.verify(candidate, identity.siret);
  const resolved = await deps.resolve(identity, undefined, { fetcher: fetchOfficialPublicData });
  const prospect = getProspectByFrenchIdentity(identity.siren);
  return { candidate, identity: { ...identity, name: resolved.input.snapshot.companyName, commune: resolved.input.snapshot.city ?? candidate.commune, sourceUrl: resolved.source.sourceUrl, commercialOpposition: disclosure.commercialOpposition },
    prospectId: prospect?.id ?? null, expectedVersion: prospect?.version ?? null, href: prospect ? mapProspectCrmHref(prospect.id) : null,
    fields: PUBLIC_DATA_FIELDS.flatMap(field => { const value = fieldValue(candidate, field); return value ? [{ field, label: labels[field], value, currentValue: currentValue(prospect, field), selectable: !currentValue(prospect, field) }] : []; }) };
}

type Receipt = { id: string; prospect_id: string; payload: string; undone: number };
type ReceiptPayload = { result: PublicDataApplyResult; values: Partial<ProspectEnrichment>; before: Partial<ProspectEnrichment>; candidateId: string; fingerprint: string; importRunId: string; afterVersion: number; identityDisclosure: { commercialOpposition: false | null; checkedAt: string; sourceUrl: string } };
function receiptDb() {
  const db = getProspectCrmDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS prospect_public_data_receipts (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE,
    prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
    payload TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`);
  return db;
}

export async function applyPublicData(input: PublicDataApplyInput, actorRole: string, overrides: Partial<Dependencies> = {}): Promise<PublicDataApplyResult> {
  if (!input.identityConfirmed) throw new PublicDataCrmError("Confirmez la correspondance de l’établissement avant d’enregistrer.", 422);
  const deps = { ...dependencies, ...overrides }, candidate = observation(input.candidateId, deps), identity = selectedIdentity(candidate, input.siret);
  if (candidate.fingerprint !== input.fingerprint) throw new PublicDataCrmError("La source a changé depuis la revue. Rechargez les compléments.");
  const fields = [...new Set(input.fields)];
  if (!fields.length || fields.some(field => !PUBLIC_DATA_FIELDS.includes(field) || !fieldValue(candidate, field))) throw new PublicDataCrmError("Sélectionnez des compléments présents dans la source.", 422);
  const key = createHash("sha256").update(JSON.stringify([candidate.id, candidate.fingerprint, identity.siret, fields.slice().sort()])).digest("hex");
  const db = receiptDb();
  const previous = db.prepare("SELECT * FROM prospect_public_data_receipts WHERE request_key=?").get(key) as Receipt | undefined;
  if (previous) {
    if (previous.undone) throw new PublicDataCrmError("Cet enrichissement a été annulé. Vérifiez la fiche avant une nouvelle saisie.");
    return { ...(JSON.parse(previous.payload) as ReceiptPayload).result, created: false, idempotent: true };
  }
  const disclosure = await deps.verify(candidate, identity.siret);
  const resolved: ResolvedMapProspect = await deps.resolve(identity, undefined, { fetcher: fetchOfficialPublicData });
  if (deps.candidate(candidate.id)?.fingerprint !== candidate.fingerprint) throw new PublicDataCrmError("La source a changé. Rechargez les compléments.");
  db.exec("BEGIN IMMEDIATE");
  try {
    const concurrent = db.prepare("SELECT * FROM prospect_public_data_receipts WHERE request_key=?").get(key) as Receipt | undefined;
    if (concurrent) {
      if (concurrent.undone) throw new PublicDataCrmError("Cet enrichissement a été annulé. Vérifiez la fiche avant une nouvelle saisie.");
      db.exec("COMMIT");
      return { ...(JSON.parse(concurrent.payload) as ReceiptPayload).result, created: false, idempotent: true };
    }
    let prospect = getProspectByFrenchIdentity(identity.siren);
    if ((prospect?.version ?? null) !== input.expectedVersion) throw new PublicDataCrmError("La fiche a changé. Rechargez les compléments avant d’enregistrer.");
    let created = false;
    if (!prospect) {
      // Observed coordinates are applied only after review; keep canonical identity only.
      const canonical = structuredClone(resolved.input);
      delete canonical.snapshot.email; delete canonical.snapshot.phone; delete canonical.snapshot.website;
      canonical.enrichment = {}; canonical.snapshot.recordOrigin = `public_data_${candidate.source}`;
      const added = addProspectFromMap(identity.siren, identity.siret, canonical, actorRole, resolved.source, { withinTransaction: true, sourceLabel: candidate.source === "dila" ? "l’annuaire officiel" : "Atout France" });
      prospect = added.prospect; created = added.created;
    }
    const values: Partial<ProspectEnrichment> = {}, before: Partial<ProspectEnrichment> = {}, appliedFields: PublicDataField[] = [], skippedFields: PublicDataField[] = [];
    for (const field of fields) {
      if (currentValue(prospect, field)) { skippedFields.push(field); continue; }
      values[field] = fieldValue(candidate, field); before[field] = prospect.enrichment[field]; appliedFields.push(field);
    }
    if (appliedFields.length) updateProspect(prospect.id, { expectedVersion: prospect.version, enrichment: values });
    const receiptId = randomUUID();
    const identityDisclosure = { ...disclosure, checkedAt: new Date().toISOString(), sourceUrl: `https://recherche-entreprises.api.gouv.fr/search?q=${identity.siret}` };
    const recorded = addProspectActivity(prospect.id, { type: "enrichment", direction: "internal", actorRole, subject: "Données publiques validées", body: `${appliedFields.length} complément(s) enregistré(s) depuis ${candidate.source === "dila" ? "l’annuaire officiel" : "Atout France"}.`, idempotencyKey: `public-data:${key}`,
      metadata: { publicDataReceiptId: receiptId, source: candidate.source, sourceUrl: candidate.sourceUrl, sourceRecordKey: candidate.sourceRecordKey, fingerprint: candidate.fingerprint, importRunId: candidate.importRunId, sourceUpdatedAt: candidate.sourceUpdatedAt, observedAt: candidate.observedAt, license: candidate.license, appliedFields, skippedFields, siret: identity.siret, commercialOpposition: disclosure.commercialOpposition, matchStatus: candidate.siret ? "exact" : "reviewed" } }, { withinTransaction: true });
    if (!recorded) throw new Error("Public data audit failed");
    prospect = getProspect(prospect.id)!;
    const result: PublicDataApplyResult = { prospectId: prospect.id, href: mapProspectCrmHref(prospect.id), receiptId, expectedVersion: prospect.version, created, appliedFields, skippedFields, idempotent: false };
    const payload: ReceiptPayload = { result, values, before, candidateId: candidate.id, fingerprint: candidate.fingerprint, importRunId: candidate.importRunId, afterVersion: prospect.version, identityDisclosure };
    db.prepare("INSERT INTO prospect_public_data_receipts(id,request_key,prospect_id,payload,created_at) VALUES(?,?,?,?,?)").run(receiptId, key, prospect.id, JSON.stringify(payload), new Date().toISOString());
    db.exec("COMMIT"); return result;
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

/** Compensate only this receipt, never restore a CRM database or delete the account. */
export function undoPublicData(receiptId: string, expectedVersion: number, actorRole: string) {
  const db = receiptDb(); db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM prospect_public_data_receipts WHERE id=?").get(receiptId) as Receipt | undefined;
    if (!row) throw new PublicDataCrmError("Cet enrichissement est introuvable.", 404);
    const payload = JSON.parse(row.payload) as ReceiptPayload, prospect = getProspect(row.prospect_id);
    if (!prospect) throw new PublicDataCrmError("La fiche est introuvable.", 404);
    if (row.undone) { db.exec("COMMIT"); return { prospectId: prospect.id, href: mapProspectCrmHref(prospect.id), idempotent: true }; }
    if (prospect.version !== expectedVersion || prospect.version !== payload.afterVersion || PUBLIC_DATA_FIELDS.some(field => field in payload.values && prospect.enrichment[field] !== payload.values[field])) throw new PublicDataCrmError("La fiche a été modifiée depuis cet enrichissement. Les modifications sont conservées ; vérifiez les champs dans la fiche.");
    if (Object.keys(payload.before).length) updateProspect(prospect.id, { expectedVersion: prospect.version, enrichment: payload.before });
    addProspectActivity(prospect.id, { type: "enrichment", actorRole, direction: "internal", subject: "Enrichissement public annulé", body: "Les compléments de cet enrichissement ont été retirés. La fiche et son historique sont conservés.", idempotencyKey: `public-data-undo:${receiptId}`, metadata: { publicDataReceiptId: receiptId, importRunId: payload.importRunId } }, { withinTransaction: true });
    db.prepare("UPDATE prospect_public_data_receipts SET undone=1 WHERE id=?").run(receiptId);
    db.exec("COMMIT"); return { prospectId: prospect.id, href: mapProspectCrmHref(prospect.id), idempotent: false };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
