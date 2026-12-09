import "server-only";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withAccountMapDatabase } from "./prospect-factory-crm-db";
import { SALES_OFFERS } from "./sales-offers";
import { defaultValuationParameters, emptyValuationOverride, valueProspects } from "./prospect-valuation-engine";
import { patchProspectValuationSchema, patchValuationSettingsSchema, valuationParametersSchema,
  type ProspectValuationOverride, type ProspectValuationResponse, type ValuationAccountInput,
  type ValuationParameters, type ValuationSettings } from "./prospect-valuation-contract";
import type { ProspectQualificationStatus } from "./prospect-factory-crm-contract";

type Row = Record<string, unknown>;
type Actor = { actorId?: string | null; actorRole?: string };
const initialized = new WeakSet<DatabaseSync>();
const s = (value: unknown) => value === null || value === undefined ? null : String(value);
const n = (value: unknown) => value === null || value === undefined ? null : Number(value);
export class ProspectValuationInputError extends Error {
  constructor(readonly field: string, message: string) { super(message); this.name = "ProspectValuationInputError"; }
}
export class ProspectValuationConflictError extends Error {
  constructor() { super("Ces hypothèses ont changé. Rechargez le modèle avant d’enregistrer."); this.name = "ProspectValuationConflictError"; }
}
export class ProspectValuationNotFoundError extends Error {
  constructor() { super("Compte suivi introuvable."); this.name = "ProspectValuationNotFoundError"; }
}

function ensureSchema(db: DatabaseSync) {
  if (initialized.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS prospect_valuation_settings (
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, settings_json TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_valuation_settings_history (
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, before_json TEXT, after_json TEXT NOT NULL,
      actor_id TEXT, actor_role TEXT NOT NULL, occurred_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_valuation_overrides (
      account_id TEXT PRIMARY KEY REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, override_json TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prospect_valuation_override_history (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
      version INTEGER NOT NULL, before_json TEXT, after_json TEXT NOT NULL, actor_id TEXT, actor_role TEXT NOT NULL, occurred_at TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS prospect_valuation_settings_immutable BEFORE UPDATE ON prospect_valuation_settings_history
      BEGIN SELECT RAISE(ABORT,'Valuation history is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS prospect_valuation_override_immutable BEFORE UPDATE ON prospect_valuation_override_history
      BEGIN SELECT RAISE(ABORT,'Valuation history is immutable'); END;
  `);
  db.prepare("INSERT OR IGNORE INTO prospect_valuation_settings(id,version,settings_json,updated_at) VALUES(1,1,?,?)")
    .run(JSON.stringify(defaultValuationParameters()), new Date().toISOString());
  initialized.add(db);
}
function database<T>(fn: (db: DatabaseSync) => T): T {
  return withAccountMapDatabase((db) => { ensureSchema(db); return fn(db); });
}
function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = fn(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}
function readSettings(db: DatabaseSync): ValuationSettings {
  const row = db.prepare("SELECT * FROM prospect_valuation_settings WHERE id=1").get() as Row;
  return { ...valuationParametersSchema.parse(JSON.parse(String(row.settings_json))), version: Number(row.version), updatedAt: String(row.updated_at) };
}
function readOverride(db: DatabaseSync, accountId: string): ProspectValuationOverride {
  const row = db.prepare("SELECT * FROM prospect_valuation_overrides WHERE account_id=?").get(accountId) as Row | undefined;
  return row ? { ...emptyValuationOverride(), ...JSON.parse(String(row.override_json)), version: Number(row.version) } : emptyValuationOverride();
}

function validateParameters(raw: ValuationParameters): ValuationParameters {
  const parsed = valuationParametersSchema.parse(raw);
  const defaults = defaultValuationParameters(); const identifiers = Object.keys(defaults.economics);
  if (Object.keys(parsed.economics).some((id) => !identifiers.includes(id)) || identifiers.some((id) => !parsed.economics[id])) {
    throw new ProspectValuationInputError("economics", "Renseignez uniquement les huit forfaits de base du modèle ; le suivi est une option conditionnelle séparée.");
  }
  if (Object.keys(parsed.offerWeights).some((id) => !identifiers.includes(id))) throw new ProspectValuationInputError("offerWeights", "Une offre inconnue ou une option ne peut pas être un forfait de base.");
  for (const family of ["reporting_operations", "guadeloupe"] as const) {
    if (!(SALES_OFFERS.filter((offer) => offer.family === family).reduce((total, offer) => total + (parsed.offerWeights[offer.id] ?? 0), 0) > 0)) {
      throw new ProspectValuationInputError("offerWeights", "Chaque famille doit conserver au moins un poids strictement positif.");
    }
  }
  for (const id of identifiers) {
    const item = parsed.economics[id], original = defaults.economics[id];
    const differs = item.oneTimeRevenue !== original.oneTimeRevenue || item.deliveryDays !== original.deliveryDays || item.recurringEligible !== original.recurringEligible;
    if (differs) parsed.economics[id] = { ...item, source: "user_assumption", note: (item.note.startsWith("Hypothèse utilisateur.") ? item.note : `Hypothèse utilisateur. ${item.note}`).slice(0, 4_000) };
    else parsed.economics[id] = { ...item, source: original.source };
  }
  return parsed;
}

const ACCOUNT_SELECT = `SELECT p.*,i.name AS valuation_icp_name,v.version AS valuation_override_version,v.override_json
  FROM prospect_factory_prospects p
  LEFT JOIN prospect_factory_icp_segments seg ON seg.id=p.segment_id
  LEFT JOIN prospect_factory_icps i ON i.id=seg.icp_id
  LEFT JOIN prospect_valuation_overrides v ON v.account_id=p.id`;
function mapAccount(row: Row): ValuationAccountInput {
  let signals: string[] = [];
  try { const parsed: unknown = JSON.parse(String(row.operational_signals_json ?? "[]")); if (Array.isArray(parsed)) signals = parsed.filter((value): value is string => typeof value === "string"); } catch { /* Unknown stays empty. */ }
  return { id: String(row.id), companyName: String(row.commercial_name || row.company_name), status: String(row.qualification_status) as ProspectQualificationStatus,
    territory: String(row.territory), country: String(row.country), owner: s(row.owner), manualProbability: n(row.probability), manualPotential: n(row.potential_value),
    expectedCloseAt: s(row.expected_close_at), employeeRange: s(row.source_employee_range), employeeCountEstimate: n(row.employee_count_estimate),
    businessSummary: s(row.business_summary), offerHypothesis: s(row.offer_hypothesis), notes: String(row.notes ?? ""), activityDetail: s(row.source_activity_detail),
    operationalSignals: signals, icpName: s(row.valuation_icp_name),
    override: row.override_json ? { ...emptyValuationOverride(), ...JSON.parse(String(row.override_json)), version: Number(row.valuation_override_version) } : emptyValuationOverride() };
}
function readPortfolio(db: DatabaseSync): ValuationAccountInput[] {
  return (db.prepare(`${ACCOUNT_SELECT} ORDER BY p.id`).all() as Row[]).map(mapAccount);
}
export function getProspectValuation(asOf = new Date().toISOString()): ProspectValuationResponse {
  return database((db) => valueProspects(readPortfolio(db), readSettings(db), asOf));
}

export function updateValuationSettings(raw: unknown, actor: Actor = {}): ProspectValuationResponse {
  const input = patchValuationSettingsSchema.parse(raw);
  database((db) => transaction(db, () => {
    const current = readSettings(db);
    if (current.version !== input.expectedVersion) throw new ProspectValuationConflictError();
    const { version: _version, updatedAt: _updated, ...before } = current; void _version; void _updated;
    const next = validateParameters({ ...before, ...input.settings });
    const timestamp = new Date().toISOString();
    const changed = db.prepare("UPDATE prospect_valuation_settings SET settings_json=?,version=version+1,updated_at=? WHERE id=1 AND version=?")
      .run(JSON.stringify(next), timestamp, input.expectedVersion).changes;
    if (!changed) throw new ProspectValuationConflictError();
    db.prepare("INSERT INTO prospect_valuation_settings_history(id,version,before_json,after_json,actor_id,actor_role,occurred_at) VALUES(?,?,?,?,?,?,?)")
      .run(randomUUID(), input.expectedVersion + 1, JSON.stringify(before), JSON.stringify(next), actor.actorId ?? null, actor.actorRole ?? "DATA_ADMIN", timestamp);
  }));
  return getProspectValuation();
}

export function updateProspectValuation(accountId: string, raw: unknown, actor: Actor = {}): ProspectValuationResponse {
  const input = patchProspectValuationSchema.parse(raw);
  database((db) => transaction(db, () => {
    const accountRow = db.prepare(`${ACCOUNT_SELECT} WHERE p.id=?`).get(accountId) as Row | undefined;
    if (!accountRow) throw new ProspectValuationNotFoundError();
    const current = readOverride(db, accountId);
    if (current.version !== input.expectedVersion) throw new ProspectValuationConflictError();
    const next: ProspectValuationOverride = { ...current, ...input.override, version: current.version + 1 };
    const settings = readSettings(db); const identifiers = Object.keys(settings.economics);
    if (next.offerWeights && Object.keys(next.offerWeights).some((id) => !identifiers.includes(id))) throw new ProspectValuationInputError("offerWeights", "Poids associé à une offre inconnue.");
    if (next.economics && Object.keys(next.economics).some((id) => !identifiers.includes(id))) throw new ProspectValuationInputError("economics", "Hypothèse économique associée à une offre inconnue.");
    if (next.offerWeights && !(Object.values(next.offerWeights).reduce((total, weight) => total + weight, 0) > 0)) throw new ProspectValuationInputError("offerWeights", "Conservez au moins une offre à poids positif, ou effacez la surcharge pour utiliser le mix du modèle.");
    // Run the same pure model on this account before storing: no ambiguous empty
    // family mix or invalid scenario can be committed and poison later reads.
    const prospective = mapAccount(accountRow); prospective.override = next;
    try { valueProspects([prospective], { ...settings, simulations: 256 }); }
    catch (error) { throw new ProspectValuationInputError("offerWeights", error instanceof Error ? error.message : "Mix d’offres invalide."); }
    const timestamp = new Date().toISOString();
    db.prepare(`INSERT INTO prospect_valuation_overrides(account_id,version,override_json,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET version=excluded.version,override_json=excluded.override_json,updated_at=excluded.updated_at`)
      .run(accountId, next.version, JSON.stringify(next), timestamp);
    db.prepare("INSERT INTO prospect_valuation_override_history(id,account_id,version,before_json,after_json,actor_id,actor_role,occurred_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(randomUUID(), accountId, next.version, JSON.stringify(current), JSON.stringify(next), actor.actorId ?? null, actor.actorRole ?? "DATA_ADMIN", timestamp);
  }));
  return getProspectValuation();
}
