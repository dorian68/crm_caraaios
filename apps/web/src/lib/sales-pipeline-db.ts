import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withAccountMapDatabase } from "./prospect-factory-crm-db";
import { getSalesOffer, SALES_OFFERS } from "./sales-offers";
import {
  createSalesDealSchema, patchSalesDealSchema, pipelineActivitySchema, SALES_OPEN_STAGES, SALES_STAGE_LABELS, SALES_STAGES,
  type CreateSalesDealInput, type PatchSalesDealInput, type SalesDeal, type SalesPipelineActivityInput,
  type SalesPipelineConversion, type SalesPipelineEvent, type SalesPipelineFilters, type SalesPipelineResponse,
  type SalesPipelineRisk, type SalesStage
} from "./sales-pipeline-contract";

type Row = Record<string, unknown>;
type Actor = { actorId?: string | null; actorRole?: string };
const initialized = new WeakSet<DatabaseSync>();
const DAY = 86_400_000;
const STALE_DAYS = 14;
const STALLED_DAYS = 21;
const nullable = (value: unknown): string | null => value === null || value === undefined ? null : String(value);
const numberOrNull = (value: unknown): number | null => value === null || value === undefined ? null : Number(value);
const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const closed = (stage: SalesStage) => stage === "won" || stage === "lost";
const canonicalDate = (value: string | null) => value ? new Date(value).toISOString() : null;

export class SalesPipelineInputError extends Error {
  constructor(readonly field: string, message: string) { super(message); this.name = "SalesPipelineInputError"; }
}
export class SalesPipelineConflictError extends Error {
  constructor(message = "Cette affaire a été modifiée. Actualisez-la avant de réessayer.") { super(message); this.name = "SalesPipelineConflictError"; }
}

/** Additive sidecar, sharing the map's opportunity identities and existing CRM connection. */
function ensureSchema(db: DatabaseSync) {
  if (initialized.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS sales_pipeline_deals (
      opportunity_id TEXT PRIMARY KEY REFERENCES prospect_factory_map_opportunities(id) ON DELETE CASCADE,
      offer_id TEXT, stage TEXT NOT NULL CHECK(stage IN ('qualification','discovery','proposal','negotiation','won','lost')),
      owner TEXT, amount REAL CHECK(amount IS NULL OR amount>=0), probability REAL CHECK(probability IS NULL OR probability BETWEEN 0 AND 100),
      final_signed_amount REAL CHECK(final_signed_amount IS NULL OR final_signed_amount>=0),
      one_time_amount REAL, monthly_amount REAL, duration_months INTEGER,
      expected_close_at TEXT, actual_closed_at TEXT, next_action_at TEXT, next_action_label TEXT,
      last_commercial_activity_at TEXT, lost_reason TEXT, stage_entered_at TEXT NOT NULL,
      history_start_at TEXT NOT NULL, opened_at TEXT, origin TEXT NOT NULL CHECK(origin IN ('manual','map','legacy'))
    );
    CREATE INDEX IF NOT EXISTS sales_pipeline_deals_stage_idx ON sales_pipeline_deals(stage,owner,offer_id);
    CREATE TABLE IF NOT EXISTS sales_pipeline_events (
      id TEXT PRIMARY KEY, deal_id TEXT NOT NULL REFERENCES sales_pipeline_deals(opportunity_id) ON DELETE CASCADE,
      event_type TEXT NOT NULL, occurred_at TEXT NOT NULL, actor_id TEXT, actor_role TEXT NOT NULL,
      before_json TEXT, after_json TEXT NOT NULL, changed_fields_json TEXT NOT NULL, note TEXT
    );
    CREATE INDEX IF NOT EXISTS sales_pipeline_events_deal_idx ON sales_pipeline_events(deal_id,occurred_at);
    CREATE TRIGGER IF NOT EXISTS sales_pipeline_events_immutable BEFORE UPDATE ON sales_pipeline_events
      BEGIN SELECT RAISE(ABORT,'Pipeline history is immutable'); END;
    CREATE TABLE IF NOT EXISTS sales_pipeline_requests (
      request_key TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, deal_id TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sales_pipeline_legacy_imports (
      account_id TEXT PRIMARY KEY REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
      deal_id TEXT NOT NULL REFERENCES sales_pipeline_deals(opportunity_id) ON DELETE CASCADE,
      source_version INTEGER NOT NULL, source_amount REAL, imported_at TEXT NOT NULL
    );
  `);
  if (!(db.prepare("PRAGMA table_info(sales_pipeline_deals)").all() as Row[]).some((row) => row.name === "opened_at")) {
    db.exec("ALTER TABLE sales_pipeline_deals ADD COLUMN opened_at TEXT");
  }
  initialized.add(db);
}

function database<T>(fn: (db: DatabaseSync) => T): T {
  return withAccountMapDatabase((db) => { ensureSchema(db); return fn(db); });
}
const DEAL_SELECT = `SELECT o.*,p.company_name,d.* FROM sales_pipeline_deals d
  JOIN prospect_factory_map_opportunities o ON o.id=d.opportunity_id
  JOIN prospect_factory_prospects p ON p.id=o.prospect_id`;
function mapDeal(row: Row): SalesDeal {
  return {
    id: String(row.opportunity_id), accountId: String(row.prospect_id), accountName: String(row.company_name),
    name: String(row.name), description: String(row.description), offerId: nullable(row.offer_id),
    stage: row.stage as SalesStage, owner: nullable(row.owner), amount: numberOrNull(row.amount),
    probability: numberOrNull(row.probability), finalSignedAmount: numberOrNull(row.final_signed_amount),
    oneTimeAmount: numberOrNull(row.one_time_amount), monthlyAmount: numberOrNull(row.monthly_amount), durationMonths: numberOrNull(row.duration_months),
    expectedCloseAt: nullable(row.expected_close_at), actualClosedAt: nullable(row.actual_closed_at),
    nextActionAt: nullable(row.next_action_at), nextActionLabel: nullable(row.next_action_label),
    lastCommercialActivityAt: nullable(row.last_commercial_activity_at), lostReason: nullable(row.lost_reason),
    createdAt: String(row.opened_at ?? row.created_at), openedAt: nullable(row.opened_at), updatedAt: String(row.updated_at), stageEnteredAt: String(row.stage_entered_at),
    historyStartAt: String(row.history_start_at), origin: row.origin as SalesDeal["origin"], version: Number(row.version)
  };
}
function readDeal(db: DatabaseSync, id: string): SalesDeal | null {
  const row = db.prepare(`${DEAL_SELECT} WHERE d.opportunity_id=?`).get(id) as Row | undefined;
  return row ? mapDeal(row) : null;
}
function mapEvent(row: Row): SalesPipelineEvent {
  return { id: String(row.id), dealId: String(row.deal_id), type: row.event_type as SalesPipelineEvent["type"],
    occurredAt: String(row.occurred_at), actorId: nullable(row.actor_id), actorRole: String(row.actor_role),
    before: row.before_json ? JSON.parse(String(row.before_json)) : null, after: JSON.parse(String(row.after_json)),
    changedFields: JSON.parse(String(row.changed_fields_json)), note: nullable(row.note) };
}
function readEvents(db: DatabaseSync, id?: string): SalesPipelineEvent[] {
  return (db.prepare(`SELECT * FROM sales_pipeline_events ${id ? "WHERE deal_id=?" : ""} ORDER BY occurred_at,rowid`)
    .all(...(id ? [id] : [])) as Row[]).map(mapEvent);
}
function appendEvent(db: DatabaseSync, before: SalesDeal | null, after: SalesDeal, type: SalesPipelineEvent["type"], timestamp: string, actor: Actor, note: string | null = null) {
  const changedFields = (Object.keys(after) as Array<keyof SalesDeal>).filter((key) => !before || before[key] !== after[key]);
  db.prepare(`INSERT INTO sales_pipeline_events(id,deal_id,event_type,occurred_at,actor_id,actor_role,before_json,after_json,changed_fields_json,note)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), after.id, type, timestamp, actor.actorId ?? null, actor.actorRole ?? "DATA_ADMIN",
    before ? JSON.stringify(before) : null, JSON.stringify(after), JSON.stringify(changedFields), note);
}
function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try { const result = fn(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}
function stableHash(input: unknown) {
  const normalize = (value: unknown): unknown => Array.isArray(value) ? value.map(normalize) : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "idempotencyKey").sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, normalize(item)])) : value;
  return createHash("sha256").update(JSON.stringify(normalize(input))).digest("hex");
}
function replay(db: DatabaseSync, key: string | undefined, input: unknown): SalesDeal | null {
  if (!key) return null;
  const row = db.prepare("SELECT * FROM sales_pipeline_requests WHERE request_key=?").get(key) as Row | undefined;
  if (!row) return null;
  if (row.payload_hash !== stableHash(input)) throw new SalesPipelineConflictError("Cette clé de requête a déjà été utilisée avec un contenu différent.");
  const deal = readDeal(db, String(row.deal_id));
  if (!deal) throw new SalesPipelineConflictError("L’affaire associée à cette requête n’est plus disponible.");
  return deal;
}
function remember(db: DatabaseSync, key: string | undefined, input: unknown, deal: SalesDeal, timestamp: string) {
  if (key) db.prepare("INSERT INTO sales_pipeline_requests(request_key,payload_hash,deal_id,created_at) VALUES(?,?,?,?)")
    .run(key, stableHash(input), deal.id, timestamp);
}

function normalizeTerms(deal: SalesDeal, supplied: Record<string, unknown>, timestamp: string): SalesDeal {
  if (deal.offerId && !getSalesOffer(deal.offerId)) throw new SalesPipelineInputError("offerId", "Offre inconnue.");
  const componentEdited = ["oneTimeAmount", "monthlyAmount", "durationMonths"].some((field) => Object.prototype.hasOwnProperty.call(supplied, field));
  const hasComponents = deal.oneTimeAmount !== null || deal.monthlyAmount !== null;
  if (componentEdited || (hasComponents && supplied.amount !== undefined)) {
    const derived = !hasComponents ? (supplied.amount === undefined ? null : deal.amount) : deal.monthlyAmount === null ? deal.oneTimeAmount : deal.durationMonths === null ? null
      : money((deal.oneTimeAmount ?? 0) + deal.monthlyAmount * deal.durationMonths);
    if (hasComponents && supplied.amount !== undefined && supplied.amount !== null && (derived === null || money(Number(supplied.amount)) !== derived)) {
      throw new SalesPipelineInputError("amount", "Le total doit correspondre au montant initial et aux mensualités sur la durée renseignée. Renseignez la durée du contrat ou retirez la ventilation.");
    }
    deal.amount = derived;
  }
  for (const key of ["amount", "oneTimeAmount", "monthlyAmount", "finalSignedAmount"] as const) if (deal[key] !== null) deal[key] = money(deal[key]!);
  if (deal.amount !== null && deal.amount > 1_000_000_000) throw new SalesPipelineInputError("amount", "Montant contractuel trop élevé.");
  for (const key of ["expectedCloseAt", "actualClosedAt", "nextActionAt", "lastCommercialActivityAt"] as const) deal[key] = canonicalDate(deal[key]);
  if (deal.lastCommercialActivityAt && deal.lastCommercialActivityAt > timestamp) throw new SalesPipelineInputError("lastCommercialActivityAt", "Une activité réalisée ne peut pas être datée dans le futur.");
  if (closed(deal.stage)) {
    if (!deal.actualClosedAt) throw new SalesPipelineInputError("actualClosedAt", "Renseignez la date réelle de clôture.");
    if (deal.actualClosedAt > timestamp || deal.actualClosedAt < deal.createdAt) throw new SalesPipelineInputError("actualClosedAt", "La clôture doit être comprise entre la création de l’affaire et aujourd’hui.");
    deal.probability = deal.stage === "won" ? 100 : 0;
    if (deal.stage === "won" && deal.finalSignedAmount === null) throw new SalesPipelineInputError("finalSignedAmount", "Renseignez le montant réellement signé, y compris zéro le cas échéant.");
    if (deal.stage === "lost" && !deal.lostReason) throw new SalesPipelineInputError("lostReason", "Renseignez le motif de perte.");
    if (deal.stage === "lost") deal.finalSignedAmount = null;
    if (deal.stage === "won") deal.lostReason = null;
  } else {
    deal.actualClosedAt = null;
    deal.finalSignedAmount = null;
    deal.lostReason = null;
  }
  return deal;
}

function persistCommercial(db: DatabaseSync, deal: SalesDeal) {
  db.prepare(`INSERT INTO sales_pipeline_deals(opportunity_id,offer_id,stage,owner,amount,probability,final_signed_amount,
    one_time_amount,monthly_amount,duration_months,expected_close_at,actual_closed_at,next_action_at,next_action_label,
    last_commercial_activity_at,lost_reason,stage_entered_at,history_start_at,opened_at,origin)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(opportunity_id) DO UPDATE SET offer_id=excluded.offer_id,stage=excluded.stage,owner=excluded.owner,
    amount=excluded.amount,probability=excluded.probability,final_signed_amount=excluded.final_signed_amount,
    one_time_amount=excluded.one_time_amount,monthly_amount=excluded.monthly_amount,duration_months=excluded.duration_months,
    expected_close_at=excluded.expected_close_at,actual_closed_at=excluded.actual_closed_at,next_action_at=excluded.next_action_at,
    next_action_label=excluded.next_action_label,last_commercial_activity_at=excluded.last_commercial_activity_at,
    lost_reason=excluded.lost_reason,stage_entered_at=excluded.stage_entered_at`)
    .run(deal.id, deal.offerId, deal.stage, deal.owner, deal.amount, deal.probability, deal.finalSignedAmount,
      deal.oneTimeAmount, deal.monthlyAmount, deal.durationMonths, deal.expectedCloseAt, deal.actualClosedAt,
      deal.nextActionAt, deal.nextActionLabel, deal.lastCommercialActivityAt, deal.lostReason, deal.stageEnteredAt, deal.historyStartAt, deal.openedAt, deal.origin);
}

function createInTransaction(db: DatabaseSync, input: CreateSalesDealInput, actor: Actor, timestamp: string, originOverride?: "legacy"): SalesDeal {
  if (input.openedAt && canonicalDate(input.openedAt)! > timestamp) throw new SalesPipelineInputError("openedAt", "La date réelle d’ouverture ne peut pas être dans le futur.");
  const account = db.prepare("SELECT * FROM prospect_factory_prospects WHERE id=?").get(input.accountId) as Row | undefined;
  if (!account) throw new SalesPipelineInputError("accountId", "Compte suivi introuvable.");
  let opportunity: Row;
  if (input.opportunityId) {
    const existing = db.prepare("SELECT * FROM prospect_factory_map_opportunities WHERE id=? AND prospect_id=?").get(input.opportunityId, input.accountId) as Row | undefined;
    if (!existing) throw new SalesPipelineInputError("opportunityId", "Cette opportunité n’appartient pas au compte.");
    if (readDeal(db, input.opportunityId)) throw new SalesPipelineConflictError("Cette opportunité est déjà suivie dans le pipeline.");
    opportunity = existing;
    db.prepare("UPDATE prospect_factory_map_opportunities SET name=?,description=?,version=version+1,updated_at=? WHERE id=?")
      .run(input.name, input.description ?? String(existing.description), timestamp, input.opportunityId);
  } else {
    const id = randomUUID();
    db.prepare("INSERT INTO prospect_factory_map_opportunities(id,prospect_id,name,description,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(id, input.accountId, input.name, input.description ?? "", timestamp, timestamp);
    opportunity = { id, created_at: timestamp, version: 0 };
  }
  const deal = normalizeTerms({
    id: String(opportunity.id), accountId: input.accountId, accountName: String(account.company_name), name: input.name,
    description: input.description ?? String(opportunity.description ?? ""), offerId: input.offerId ?? null, stage: input.stage ?? "qualification",
    owner: input.owner ?? null, amount: input.amount ?? null, probability: input.probability ?? null, finalSignedAmount: input.finalSignedAmount ?? null,
    oneTimeAmount: input.oneTimeAmount ?? null, monthlyAmount: input.monthlyAmount ?? null, durationMonths: input.durationMonths ?? null,
    expectedCloseAt: input.expectedCloseAt ?? null, actualClosedAt: input.actualClosedAt ?? null, nextActionAt: input.nextActionAt ?? null,
    nextActionLabel: input.nextActionLabel ?? null, lastCommercialActivityAt: input.lastCommercialActivityAt ?? null,
    lostReason: input.lostReason ?? null, createdAt: canonicalDate(input.openedAt ?? null) ?? String(opportunity.created_at),
    openedAt: canonicalDate(input.openedAt ?? null) ?? (!originOverride && !input.opportunityId ? timestamp : null), updatedAt: timestamp,
    stageEnteredAt: timestamp, historyStartAt: timestamp, version: Number(opportunity.version) + 1,
    origin: originOverride ?? (input.openedAt ? "legacy" : input.opportunityId ? "map" : "manual")
  }, input, timestamp);
  persistCommercial(db, deal);
  const persisted = readDeal(db, deal.id)!;
  appendEvent(db, null, persisted, persisted.origin === "legacy" ? "imported" : "created", timestamp, actor,
    persisted.origin === "legacy" ? "Reprise explicite des valeurs déclarées. Aucun historique commercial antérieur reconstitué." : null);
  return persisted;
}

export function createSalesDeal(raw: CreateSalesDealInput, actor: Actor = {}): SalesDeal {
  const input = createSalesDealSchema.parse(raw);
  return database((db) => transaction(db, () => {
    const key = input.idempotencyKey ? `create:${input.idempotencyKey}` : undefined;
    const previous = replay(db, key, input); if (previous) return previous;
    const timestamp = new Date().toISOString(); const deal = createInTransaction(db, input, actor, timestamp);
    remember(db, key, input, deal, timestamp); return deal;
  }));
}

export function updateSalesDeal(id: string, raw: PatchSalesDealInput, actor: Actor = {}): SalesDeal | null {
  const input = patchSalesDealSchema.parse(raw);
  return database((db) => transaction(db, () => {
    const key = input.idempotencyKey ? `update:${id}:${input.idempotencyKey}` : undefined;
    const previous = replay(db, key, input); if (previous) return previous;
    const current = readDeal(db, id); if (!current) return null;
    if (current.version !== input.expectedVersion) throw new SalesPipelineConflictError();
    const { expectedVersion, note, idempotencyKey: _requestKey, ...fields } = input;
    void _requestKey;
    const timestamp = new Date().toISOString();
    const deal = normalizeTerms({ ...current, ...fields, updatedAt: timestamp, version: current.version + 1,
      stageEnteredAt: fields.stage !== undefined && fields.stage !== current.stage ? timestamp : current.stageEnteredAt,
      probability: fields.stage !== undefined && !closed(fields.stage) && closed(current.stage) && fields.probability === undefined ? null : fields.probability === undefined ? current.probability : fields.probability
    }, fields, timestamp);
    const changed = db.prepare("UPDATE prospect_factory_map_opportunities SET name=?,description=?,updated_at=?,version=version+1 WHERE id=? AND version=?")
      .run(deal.name, deal.description, timestamp, id, expectedVersion).changes;
    if (!changed) throw new SalesPipelineConflictError();
    persistCommercial(db, deal); const persisted = readDeal(db, id)!;
    appendEvent(db, current, persisted, "updated", timestamp, actor, note ?? null);
    remember(db, key, input, persisted, timestamp); return persisted;
  }));
}

export function addSalesPipelineActivity(id: string, raw: SalesPipelineActivityInput, actor: Actor = {}): SalesDeal | null {
  const input = pipelineActivitySchema.parse(raw);
  return database((db) => transaction(db, () => {
    const key = input.idempotencyKey ? `activity:${id}:${input.idempotencyKey}` : undefined;
    const previous = replay(db, key, input); if (previous) return previous;
    const current = readDeal(db, id); if (!current) return null;
    if (current.version !== input.expectedVersion) throw new SalesPipelineConflictError();
    const timestamp = new Date().toISOString(); const occurredAt = canonicalDate(input.occurredAt ?? timestamp)!;
    if (occurredAt > timestamp) throw new SalesPipelineInputError("occurredAt", "Une activité réalisée ne peut pas être datée dans le futur.");
    const deal = { ...current, lastCommercialActivityAt: !current.lastCommercialActivityAt || occurredAt > current.lastCommercialActivityAt ? occurredAt : current.lastCommercialActivityAt,
      updatedAt: timestamp, version: current.version + 1,
      nextActionAt: input.nextActionAt === undefined ? current.nextActionAt : canonicalDate(input.nextActionAt),
      nextActionLabel: input.nextActionLabel === undefined ? current.nextActionLabel : input.nextActionLabel };
    db.prepare("UPDATE prospect_factory_map_opportunities SET version=version+1,updated_at=? WHERE id=? AND version=?")
      .run(timestamp, id, input.expectedVersion);
    persistCommercial(db, deal); const persisted = readDeal(db, id)!;
    appendEvent(db, current, persisted, "activity", timestamp, actor, input.note);
    remember(db, key, input, persisted, timestamp); return persisted;
  }));
}

export function getSalesDeal(id: string): { deal: SalesDeal; events: SalesPipelineEvent[] } | null {
  return database((db) => { const deal = readDeal(db, id); return deal ? { deal, events: readEvents(db, id).reverse() } : null; });
}

export function importLegacySalesDeal(input: { accountId: string; expectedVersion: number; idempotencyKey: string }, actor: Actor = {}): SalesDeal {
  return database((db) => transaction(db, () => {
    const previous = replay(db, `legacy:${input.idempotencyKey}`, input); if (previous) return previous;
    const already = db.prepare("SELECT deal_id FROM sales_pipeline_legacy_imports WHERE account_id=?").get(input.accountId) as Row | undefined;
    if (already) return readDeal(db, String(already.deal_id))!;
    const account = db.prepare("SELECT * FROM prospect_factory_prospects WHERE id=?").get(input.accountId) as Row | undefined;
    if (!account) throw new SalesPipelineInputError("accountId", "Compte suivi introuvable.");
    if (Number(account.version) !== input.expectedVersion) throw new SalesPipelineConflictError("Le compte a changé depuis son affichage. Rechargez-le avant de reprendre ses valeurs.");
    if (account.qualification_status !== "opportunity") throw new SalesPipelineInputError("accountId", "La reprise rapide est réservée aux comptes au statut Opportunité. Pour une affaire clôturée, renseignez son montant final et sa date réelle dans une nouvelle affaire.");
    if (account.potential_value === null) throw new SalesPipelineInputError("amount", "Aucun montant à reprendre sur ce compte.");
    const existing = db.prepare("SELECT id,name,description FROM prospect_factory_map_opportunities WHERE prospect_id=?").all(input.accountId) as Row[];
    if (existing.length > 1 || (existing.length === 1 && readDeal(db, String(existing[0].id)))) {
      throw new SalesPipelineInputError("opportunityId", "Plusieurs affaires sont possibles ou déjà suivies : répartissez explicitement le montant dans les affaires concernées.");
    }
    const timestamp = new Date().toISOString();
    const deal = createInTransaction(db, {
      accountId: input.accountId, ...(existing.length ? { opportunityId: String(existing[0].id) } : {}),
      name: existing.length ? String(existing[0].name) : `Affaire — ${String(account.company_name)}`,
      ...(existing.length ? { description: String(existing[0].description) } : {}), stage: "qualification", amount: Number(account.potential_value),
      probability: numberOrNull(account.probability), owner: nullable(account.owner), expectedCloseAt: nullable(account.expected_close_at),
      nextActionAt: nullable(account.next_action_at), nextActionLabel: nullable(account.next_action_label),
      lastCommercialActivityAt: nullable(account.last_contacted_at)
    }, actor, timestamp, "legacy");
    db.prepare("INSERT INTO sales_pipeline_legacy_imports(account_id,deal_id,source_version,source_amount,imported_at) VALUES(?,?,?,?,?)")
      .run(input.accountId, deal.id, input.expectedVersion, account.potential_value as number, timestamp);
    remember(db, `legacy:${input.idempotencyKey}`, input, deal, timestamp); return deal;
  }));
}

function riskForDeal(deal: SalesDeal, reference: number): SalesPipelineRisk | null {
  if (closed(deal.stage)) return null;
  const reasons: SalesPipelineRisk["reasons"] = [];
  if (!deal.nextActionAt) reasons.push("no_next_action");
  else if (Date.parse(deal.nextActionAt) < reference) reasons.push("overdue_action");
  if (deal.expectedCloseAt && Date.parse(deal.expectedCloseAt) < reference) reasons.push("overdue_close");
  if (reference - Date.parse(deal.lastCommercialActivityAt ?? deal.historyStartAt) > STALE_DAYS * DAY) reasons.push("stale_activity");
  if (reference - Date.parse(deal.stageEnteredAt) > STALLED_DAYS * DAY) reasons.push("stalled_stage");
  if (!reasons.length) return null;
  const nextAction = reasons.includes("overdue_close") ? "Confirmer la décision et actualiser la date de signature."
    : reasons.includes("overdue_action") ? `Réaliser la prochaine action : ${deal.nextActionLabel ?? "relancer le contact"}.`
      : reasons.includes("no_next_action") ? "Planifier une prochaine action avec une échéance."
        : "Recontacter le champion pour vérifier les blocages et le calendrier.";
  return { dealId: deal.id, accountName: deal.accountName, name: deal.name, reasons, nextAction };
}

function stageConversions(deals: SalesDeal[], events: SalesPipelineEvent[], from: number, to: number): SalesPipelineConversion[] {
  const eligible = new Set(deals.map((deal) => deal.id));
  const milestones = new Map<string, Map<SalesStage, Array<{ time: number; order: number }>>>();
  const stageAtCutoff = new Map<string, SalesStage>();
  const progress = [...SALES_OPEN_STAGES, "won"] as SalesStage[];
  for (const [order, event] of events.entries()) {
    if (!eligible.has(event.dealId) || event.type === "activity") continue;
    if (Date.parse(event.occurredAt) < to) stageAtCutoff.set(event.dealId, event.after.stage);
    const index = progress.indexOf(event.after.stage); if (index < 0 || event.type === "imported") continue;
    if (event.before && event.before.stage === event.after.stage) continue;
    const reached = milestones.get(event.dealId) ?? new Map<SalesStage, Array<{ time: number; order: number }>>();
    const previous = event.before ? progress.indexOf(event.before.stage) : -1;
    // A forward jump observes all passed milestones; initial and backward entries
    // observe only the declared stage. Earlier stages are never manufactured.
    const start = previous >= 0 && index > previous ? previous + 1 : index;
    for (let position = start; position <= index; position++) {
      const entries = reached.get(progress[position]) ?? [];
      entries.push({ time: Date.parse(event.occurredAt), order }); reached.set(progress[position], entries);
    }
    milestones.set(event.dealId, reached);
  }
  return progress.slice(0, -1).map((stage, index) => {
    let entered = 0; let converted = 0; let pending = 0;
    for (const deal of deals) {
      const reached = milestones.get(deal.id); const entry = reached?.get(stage)?.[0];
      if (entry === undefined || entry.time < from || entry.time >= to) continue;
      entered++;
      if (reached?.get(progress[index + 1])?.some((target) => target.time >= entry.time && target.order >= entry.order && target.time < to)) converted++;
      else if (stageAtCutoff.has(deal.id) && !closed(stageAtCutoff.get(deal.id)!)) pending++;
    }
    return { fromStage: stage, toStage: progress[index + 1], entered, converted, rate: entered ? converted / entered : null, pending };
  });
}

function matches(deal: SalesDeal, filters: SalesPipelineFilters) {
  return (!filters.owner || deal.owner === filters.owner) && (!filters.offerId || deal.offerId === filters.offerId) && (!filters.accountId || deal.accountId === filters.accountId);
}
function makeTrend(events: SalesPipelineEvent[], filters: SalesPipelineFilters, from: number, to: number, asOf: number): SalesPipelineResponse["trend"] {
  if (!events.length) return [];
  const beginning = Math.max(from, Date.parse(events[0].occurredAt));
  const end = Math.min(to, asOf + 1);
  if (beginning >= end) return [];
  const state = new Map<string, SalesDeal>(); const result: SalesPipelineResponse["trend"] = [];
  let eventIndex = 0;
  for (let day = Date.parse(new Date(beginning).toISOString().slice(0, 10)); day < end; day += DAY) {
    const cutoff = Math.min(day + DAY, end);
    while (eventIndex < events.length && Date.parse(events[eventIndex].occurredAt) < cutoff) {
      const event = events[eventIndex++]; state.set(event.dealId, event.after);
    }
    const open = [...state.values()].filter((deal) => matches(deal, filters) && !closed(deal.stage));
    result.push({ date: new Date(day).toISOString().slice(0, 10), openCount: open.length,
      pipelineValue: money(open.reduce((sum, deal) => sum + (deal.amount ?? 0), 0)),
      weightedPipelineValue: money(open.reduce((sum, deal) => sum + (deal.amount !== null && deal.probability !== null ? deal.amount * deal.probability / 100 : 0), 0)) });
  }
  return result;
}

export function getSalesPipeline(filters: SalesPipelineFilters = {}, referenceTime = new Date().toISOString()): SalesPipelineResponse {
  const reference = new Date(referenceTime); const asOf = reference.toISOString();
  const fromText = filters.from ?? new Date(Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth(), 1)).toISOString();
  const toText = filters.to ?? new Date(Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth() + 1, 1)).toISOString();
  const from = Date.parse(fromText); const to = Date.parse(toText);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > 366 * DAY) throw new SalesPipelineInputError("period", "Choisissez une période valide, d’au plus 366 jours.");
  return database((db) => {
    const currentDeals = (db.prepare(`${DEAL_SELECT} ORDER BY o.updated_at DESC,o.id`).all() as Row[]).map(mapDeal);
    const events = readEvents(db).filter((event) => Date.parse(event.occurredAt) <= reference.getTime());
    const observed = new Map<string, SalesDeal>();
    for (const event of events) observed.set(event.dealId, event.after);
    const allDeals = currentDeals.flatMap((deal) => { const snapshot = observed.get(deal.id); return snapshot ? [snapshot] : []; });
    const eligible = allDeals.filter((deal) => matches(deal, filters));
    const deals = eligible.filter((deal) => !filters.stage || deal.stage === filters.stage);
    const open = eligible.filter((deal) => !closed(deal.stage));
    const closedInPeriod = eligible.filter((deal) => closed(deal.stage) && deal.actualClosedAt && Date.parse(deal.actualClosedAt) >= from && Date.parse(deal.actualClosedAt) < to);
    const won = closedInPeriod.filter((deal) => deal.stage === "won");
    const lost = closedInPeriod.filter((deal) => deal.stage === "lost");
    const wonKnown = won.filter((deal) => deal.finalSignedAmount !== null);
    const cycles = won.filter((deal) => deal.openedAt && deal.actualClosedAt && Date.parse(deal.actualClosedAt) >= Date.parse(deal.openedAt));
    const risks = eligible.map((deal) => riskForDeal(deal, reference.getTime())).filter((risk): risk is SalesPipelineRisk => Boolean(risk));
    const legacyRows = db.prepare(`SELECT p.*,
      (SELECT COUNT(*) FROM prospect_factory_map_opportunities o WHERE o.prospect_id=p.id) AS opportunity_count,
      (SELECT COUNT(*) FROM sales_pipeline_deals d JOIN prospect_factory_map_opportunities o ON o.id=d.opportunity_id WHERE o.prospect_id=p.id) AS sales_count
      FROM prospect_factory_prospects p LEFT JOIN sales_pipeline_legacy_imports i ON i.account_id=p.id
      WHERE i.account_id IS NULL AND p.potential_value IS NOT NULL ORDER BY p.company_name`).all() as Row[];
    const legacyAccounts = legacyRows.filter((row) => (!filters.accountId || row.id === filters.accountId) && (!filters.owner || row.owner === filters.owner) && !filters.offerId).map((row) => ({
      accountId: String(row.id), accountName: String(row.company_name), amount: numberOrNull(row.potential_value), status: String(row.qualification_status), version: Number(row.version),
      canImport: row.qualification_status === "opportunity" && Number(row.opportunity_count) <= 1 && Number(row.sales_count) === 0,
      reason: row.qualification_status !== "opportunity" ? "Vérifier la qualification ou renseigner la clôture réelle avant de créer l’affaire."
        : Number(row.opportunity_count) > 1 ? "Répartir explicitement le montant entre les opportunités du compte."
          : "Montant du compte à reprendre explicitement dans une affaire."
    }));
    return {
      asOf, period: { from: new Date(from).toISOString(), to: new Date(to).toISOString() }, deals, offers: [...SALES_OFFERS],
      metrics: {
        openCount: open.length, pipelineValue: money(open.reduce((sum, deal) => sum + (deal.amount ?? 0), 0)),
        weightedPipelineValue: money(open.reduce((sum, deal) => sum + (deal.amount !== null && deal.probability !== null ? deal.amount * deal.probability / 100 : 0), 0)),
        amountKnownCount: open.filter((deal) => deal.amount !== null).length,
        weightedKnownCount: open.filter((deal) => deal.amount !== null && deal.probability !== null).length,
        wonCount: won.length, lostCount: lost.length, wonValue: money(wonKnown.reduce((sum, deal) => sum + deal.finalSignedAmount!, 0)),
        wonAmountKnownCount: wonKnown.length, winRate: closedInPeriod.length ? won.length / closedInPeriod.length : null,
        averageWonValue: wonKnown.length ? money(wonKnown.reduce((sum, deal) => sum + deal.finalSignedAmount!, 0) / wonKnown.length) : null,
        averageCycleDays: cycles.length ? cycles.reduce((sum, deal) => sum + (Date.parse(deal.actualClosedAt!) - Date.parse(deal.openedAt!)) / DAY, 0) / cycles.length : null,
        cycleSampleCount: cycles.length, atRiskCount: risks.length
      },
      stages: SALES_STAGES.map((stage) => { const members = eligible.filter((deal) => deal.stage === stage); return {
        stage, label: SALES_STAGE_LABELS[stage], count: members.length,
        amount: money(members.reduce((sum, deal) => sum + (stage === "won" ? deal.finalSignedAmount ?? 0 : deal.amount ?? 0), 0)),
        amountKnownCount: members.filter((deal) => stage === "won" ? deal.finalSignedAmount !== null : deal.amount !== null).length
      }; }),
      conversions: stageConversions(eligible, events, from, Math.min(to, reference.getTime() + 1)),
      trend: makeTrend(events, filters, from, to, reference.getTime()), risks,
      legacy: { accountCount: legacyAccounts.length, knownValue: money(legacyAccounts.reduce((sum, item) => sum + (item.amount ?? 0), 0)), accounts: legacyAccounts },
      filterOptions: { owners: [...new Set(allDeals.map((deal) => deal.owner).filter((value): value is string => Boolean(value)))].sort(),
        accounts: (db.prepare("SELECT id,company_name FROM prospect_factory_prospects ORDER BY company_name LIMIT 5000").all() as Row[]).map((row) => ({ id: String(row.id), name: String(row.company_name) })),
        opportunities: (db.prepare(`SELECT o.id,o.prospect_id,o.name FROM prospect_factory_map_opportunities o
          LEFT JOIN sales_pipeline_deals d ON d.opportunity_id=o.id WHERE d.opportunity_id IS NULL ORDER BY o.name`).all() as Row[])
          .map((row) => ({ id: String(row.id), accountId: String(row.prospect_id), name: String(row.name) })) },
      methodology: {
        conversion: "Cohorte des premières entrées observées pendant la période, progression observée jusqu’à sa fin. Les sauts vers une étape ultérieure comptent une fois ; les étapes antérieures à la première observation ne sont pas inventées. Les reprises historiques sont exclues jusqu’à un changement observé. Le filtre étape agit sur la liste uniquement.",
        trend: "État quotidien reconstitué depuis le journal immuable, uniquement depuis le début de l’observation. Les filtres responsable et offre sont appliqués aux valeurs historiques.",
        currency: "EUR", amounts: "Montants contractuels HT connus ; les mensualités exigent une durée explicite. Le stock est actuel ; signatures et taux de gain sont calculés sur les clôtures réelles de la période [début,fin). Le cycle moyen couvre les affaires avec date réelle d’ouverture connue. Les anciens montants des comptes sont présentés séparément.",
        staleDays: STALE_DAYS, stalledDays: STALLED_DAYS
      }
    };
  });
}
