import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const WORKSPACE_COOKIE = "guad_workspace";
const COOKIE_TOKEN_PATTERN = /^[a-f0-9]{64}$/;

export type WorkspaceCandidate = {
  establishmentId: string;
  siren: string;
  siret: string;
  name: string;
  legalName: string;
  commune: string;
  sector: string;
  nafCode: string;
  address: string;
  description: string;
  workforceBand?: string | null;
  workforceYear?: number | null;
  isHeadOffice?: boolean;
  url: string;
};

export type WorkspaceSavedSearch = {
  id: string;
  name: string;
  query: string;
  sector: string;
  commune: string;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceShortlist = {
  id: string;
  name: string;
  items: WorkspaceCandidate[];
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceDraft = {
  id: string;
  type: "cv" | "proposal";
  title: string;
  targetSiren: string | null;
  content: string;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceLeadStatus = "qualifier" | "a_contacter" | "contacte" | "relance" | "opportunite" | "gagne" | "perdu";

export type WorkspaceLead = {
  id: string;
  siren: string;
  companyName: string;
  commune: string;
  sector: string;
  status: WorkspaceLeadStatus;
  priority: "high" | "normal" | "low";
  notes: string;
  nextActionAt: string | null;
  lastContactedAt: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
};

export const WORKSPACE_LEAD_ACTIVITY_TYPES = [
  "created",
  "updated",
  "status_changed",
  "approach",
  "next_action_scheduled",
  "manual_activity"
] as const;
export type WorkspaceLeadActivityType = (typeof WORKSPACE_LEAD_ACTIVITY_TYPES)[number];

export type WorkspaceLeadActivity = {
  id: string;
  workspaceId: string;
  leadId: string;
  siren: string;
  type: WorkspaceLeadActivityType;
  occurredAt: string;
  createdAt: string;
  details: Record<string, unknown>;
};

export type WorkspaceLeadActivityStats = {
  from: string;
  to: string;
  totalActions: number;
  approachEvents: number;
  approachedProspects: number;
  byDay: Array<{
    date: string;
    actions: number;
    approachEvents: number;
    approachedProspects: number;
  }>;
  byType: Record<WorkspaceLeadActivityType, number>;
};

export type WorkspaceAlert = {
  id: string;
  name: string;
  query: string;
  sector: string;
  commune: string;
  enabled: boolean;
  frequency: "daily" | "weekly";
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WorkspaceSnapshot = {
  savedSearches: WorkspaceSavedSearch[];
  shortlists: WorkspaceShortlist[];
  drafts: WorkspaceDraft[];
  leads: WorkspaceLead[];
  alerts: WorkspaceAlert[];
};

export type WorkspaceContext = {
  workspaceId: string;
  token: string;
  isNew: boolean;
};

const env = (process as unknown as { env: Record<string, string | undefined> }).env;
const databasePath = env.WORKSPACE_DB_PATH ?? resolve((process as unknown as { cwd(): string }).cwd(), "data/workspaces.sqlite");
let database: DatabaseSync | null = null;

function now() {
  return new Date().toISOString();
}

function canonicalDateTime(value: string) {
  return new Date(value).toISOString();
}

function canonicalOptionalDate(value: string | null | undefined) {
  return value == null ? null : canonicalDateTime(value);
}

export function getWorkspaceRetentionDays() {
  const value = Number(env.WORKSPACE_RETENTION_DAYS ?? "180");
  return Number.isInteger(value) && value >= 1 && value <= 730 ? value : 180;
}

function expiresAt() {
  return new Date(Date.now() + getWorkspaceRetentionDays() * 24 * 60 * 60 * 1000).toISOString();
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function getDatabase() {
  if (database) return database;
  mkdirSync(dirname(databasePath), { recursive: true });
  database = new DatabaseSync(databasePath);
  const db = database;
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS workspace_sessions (
      workspace_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT
    );
    CREATE TABLE IF NOT EXISTS workspace_saved_searches (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace_sessions(workspace_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      query TEXT NOT NULL DEFAULT '',
      sector TEXT NOT NULL DEFAULT '',
      commune TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workspace_saved_searches_workspace_idx
      ON workspace_saved_searches(workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS workspace_shortlists (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace_sessions(workspace_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      items_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workspace_shortlists_workspace_idx
      ON workspace_shortlists(workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS workspace_drafts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace_sessions(workspace_id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('cv', 'proposal')),
      title TEXT NOT NULL,
      target_siren TEXT,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workspace_drafts_workspace_idx
      ON workspace_drafts(workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS workspace_leads (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace_sessions(workspace_id) ON DELETE CASCADE,
      siren TEXT NOT NULL,
      company_name TEXT NOT NULL,
      commune TEXT NOT NULL DEFAULT '',
      sector TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'qualifier' CHECK (status IN ('qualifier', 'a_contacter', 'contacte', 'relance', 'opportunite', 'gagne', 'perdu')),
      priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
      notes TEXT NOT NULL DEFAULT '',
      next_action_at TEXT,
      last_contacted_at TEXT,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, siren)
    );
    CREATE INDEX IF NOT EXISTS workspace_leads_workspace_idx
      ON workspace_leads(workspace_id, status, priority, updated_at DESC);
    CREATE TABLE IF NOT EXISTS workspace_lead_activities (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace_sessions(workspace_id) ON DELETE CASCADE,
      lead_id TEXT NOT NULL REFERENCES workspace_leads(id) ON DELETE CASCADE,
      siren TEXT NOT NULL,
      activity_type TEXT NOT NULL CHECK (activity_type IN ('created', 'updated', 'status_changed', 'approach', 'next_action_scheduled', 'manual_activity')),
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS workspace_lead_activities_workspace_idx
      ON workspace_lead_activities(workspace_id, occurred_at DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS workspace_lead_activities_lead_idx
      ON workspace_lead_activities(lead_id, occurred_at DESC, created_at DESC);
    CREATE INDEX IF NOT EXISTS workspace_lead_activities_type_idx
      ON workspace_lead_activities(workspace_id, activity_type, occurred_at DESC);
    CREATE TABLE IF NOT EXISTS workspace_alerts (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspace_sessions(workspace_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      query TEXT NOT NULL DEFAULT '',
      sector TEXT NOT NULL DEFAULT '',
      commune TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      frequency TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily', 'weekly')),
      last_run_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS workspace_alerts_workspace_idx
      ON workspace_alerts(workspace_id, enabled, updated_at DESC);
  `);
  const sessionColumns = db.prepare("PRAGMA table_info(workspace_sessions)").all() as Array<{ name: string }>;
  if (!sessionColumns.some((column) => column.name === "expires_at")) db.exec("ALTER TABLE workspace_sessions ADD COLUMN expires_at TEXT");
  return db;
}

export function closeWorkspaceDatabase() {
  (database as unknown as { close?: () => void } | null)?.close?.();
  database = null;
}

function newToken() {
  return randomBytes(32).toString("hex");
}

export function ensureWorkspace(tokenValue: string | undefined): WorkspaceContext {
  const db = getDatabase();
  const candidate = tokenValue && COOKIE_TOKEN_PATTERN.test(tokenValue) ? tokenValue : null;
  if (candidate) {
    const existing = db.prepare("SELECT workspace_id, expires_at FROM workspace_sessions WHERE token_hash = ?").get(tokenHash(candidate)) as { workspace_id: string; expires_at: string | null } | undefined;
    if (existing) {
      if (existing.expires_at && existing.expires_at <= now()) {
        db.prepare("DELETE FROM workspace_sessions WHERE workspace_id = ?").run(existing.workspace_id);
      } else {
        db.prepare("UPDATE workspace_sessions SET updated_at = ?, expires_at = ? WHERE workspace_id = ?").run(now(), expiresAt(), existing.workspace_id);
        return { workspaceId: existing.workspace_id, token: candidate, isNew: false };
      }
    }
  }
  const token = newToken();
  const workspaceId = randomUUID();
  const timestamp = now();
  db.prepare("INSERT INTO workspace_sessions(workspace_id, token_hash, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?)").run(workspaceId, tokenHash(token), timestamp, timestamp, expiresAt());
  return { workspaceId, token, isNew: true };
}

function parseItems(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed as WorkspaceCandidate[] : [];
  } catch {
    return [];
  }
}

function parseTags(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 20) : [];
  } catch {
    return [];
  }
}

function parseDetails(value: string) {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

type WorkspaceLeadRow = {
  id: string;
  workspace_id: string;
  siren: string;
  company_name: string;
  commune: string;
  sector: string;
  status: WorkspaceLeadStatus;
  priority: "high" | "normal" | "low";
  notes: string;
  next_action_at: string | null;
  last_contacted_at: string | null;
  tags_json: string;
  created_at: string;
  updated_at: string;
};

function mapWorkspaceLeadRow(row: WorkspaceLeadRow): WorkspaceLead {
  return {
    id: row.id,
    siren: row.siren,
    companyName: row.company_name,
    commune: row.commune,
    sector: row.sector,
    status: row.status,
    priority: row.priority,
    notes: row.notes,
    nextActionAt: row.next_action_at,
    lastContactedAt: row.last_contacted_at,
    tags: parseTags(row.tags_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapWorkspaceLeadActivityRow(row: {
  id: string;
  workspace_id: string;
  lead_id: string;
  siren: string;
  activity_type: WorkspaceLeadActivityType;
  occurred_at: string;
  created_at: string;
  details_json: string;
}): WorkspaceLeadActivity {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    leadId: row.lead_id,
    siren: row.siren,
    type: row.activity_type,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
    details: parseDetails(row.details_json)
  };
}

function appendWorkspaceLeadActivity(
  db: DatabaseSync,
  workspaceId: string,
  leadId: string,
  siren: string,
  type: WorkspaceLeadActivityType,
  occurredAt: string,
  createdAt: string,
  details: Record<string, unknown> = {}
) {
  const id = randomUUID();
  db.prepare(`
    INSERT INTO workspace_lead_activities(
      id, workspace_id, lead_id, siren, activity_type, occurred_at, created_at, details_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, workspaceId, leadId, siren, type, occurredAt, createdAt, JSON.stringify(details));
  return id;
}

export function getWorkspaceSnapshot(workspaceId: string): WorkspaceSnapshot {
  const db = getDatabase();
  const savedSearches = db.prepare(
    "SELECT id, name, query, sector, commune, created_at, updated_at FROM workspace_saved_searches WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 30"
  ).all(workspaceId) as Array<{ id: string; name: string; query: string; sector: string; commune: string; created_at: string; updated_at: string }>;
  const shortlists = db.prepare(
    "SELECT id, name, items_json, created_at, updated_at FROM workspace_shortlists WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 30"
  ).all(workspaceId) as Array<{ id: string; name: string; items_json: string; created_at: string; updated_at: string }>;
  const drafts = db.prepare(
    "SELECT id, type, title, target_siren, content, created_at, updated_at FROM workspace_drafts WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 30"
  ).all(workspaceId) as Array<{ id: string; type: "cv" | "proposal"; title: string; target_siren: string | null; content: string; created_at: string; updated_at: string }>;
  const leads = db.prepare(
    "SELECT id, siren, company_name, commune, sector, status, priority, notes, next_action_at, last_contacted_at, tags_json, created_at, updated_at FROM workspace_leads WHERE workspace_id = ? ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, updated_at DESC LIMIT 200"
  ).all(workspaceId) as WorkspaceLeadRow[];
  const alerts = db.prepare(
    "SELECT id, name, query, sector, commune, enabled, frequency, last_run_at, created_at, updated_at FROM workspace_alerts WHERE workspace_id = ? ORDER BY updated_at DESC LIMIT 50"
  ).all(workspaceId) as Array<{ id: string; name: string; query: string; sector: string; commune: string; enabled: number; frequency: "daily" | "weekly"; last_run_at: string | null; created_at: string; updated_at: string }>;
  return {
    savedSearches: savedSearches.map((row) => ({ id: row.id, name: row.name, query: row.query, sector: row.sector, commune: row.commune, createdAt: row.created_at, updatedAt: row.updated_at })),
    shortlists: shortlists.map((row) => ({ id: row.id, name: row.name, items: parseItems(row.items_json), createdAt: row.created_at, updatedAt: row.updated_at })),
    drafts: drafts.map((row) => ({ id: row.id, type: row.type, title: row.title, targetSiren: row.target_siren, content: row.content, createdAt: row.created_at, updatedAt: row.updated_at })),
    leads: leads.map(mapWorkspaceLeadRow),
    alerts: alerts.map((row) => ({ id: row.id, name: row.name, query: row.query, sector: row.sector, commune: row.commune, enabled: Boolean(row.enabled), frequency: row.frequency, lastRunAt: row.last_run_at, createdAt: row.created_at, updatedAt: row.updated_at }))
  };
}

export function saveWorkspaceSearch(workspaceId: string, input: { name: string; query: string; sector: string; commune: string }) {
  const db = getDatabase();
  const id = randomUUID();
  const timestamp = now();
  db.prepare(
    "INSERT INTO workspace_saved_searches(id, workspace_id, name, query, sector, commune, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(id, workspaceId, input.name, input.query, input.sector, input.commune, timestamp, timestamp);
  return getWorkspaceSnapshot(workspaceId).savedSearches.find((item) => item.id === id) ?? null;
}

export function saveWorkspaceShortlist(workspaceId: string, input: { name: string; items: WorkspaceCandidate[] }) {
  const db = getDatabase();
  const id = randomUUID();
  const timestamp = now();
  db.prepare(
    "INSERT INTO workspace_shortlists(id, workspace_id, name, items_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, workspaceId, input.name, JSON.stringify(input.items), timestamp, timestamp);
  return getWorkspaceSnapshot(workspaceId).shortlists.find((item) => item.id === id) ?? null;
}

export function saveWorkspaceDraft(workspaceId: string, input: { type: "cv" | "proposal"; title: string; targetSiren: string | null; content: string }) {
  const db = getDatabase();
  const id = randomUUID();
  const timestamp = now();
  db.prepare(
    "INSERT INTO workspace_drafts(id, workspace_id, type, title, target_siren, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(id, workspaceId, input.type, input.title, input.targetSiren, input.content, timestamp, timestamp);
  return getWorkspaceSnapshot(workspaceId).drafts.find((item) => item.id === id) ?? null;
}

export type WorkspaceLeadWriteOptions = {
  source?: "pipeline_add" | "update";
  patchKeys?: readonly string[];
};

const WORKSPACE_CONTACT_STATUSES = new Set<WorkspaceLeadStatus>(["contacte", "relance"]);

export function saveWorkspaceLead(
  workspaceId: string,
  input: Omit<WorkspaceLead, "id" | "createdAt" | "updatedAt">,
  options: WorkspaceLeadWriteOptions = {}
) {
  const db = getDatabase();
  const currentRow = db.prepare(
    "SELECT * FROM workspace_leads WHERE workspace_id = ? AND siren = ?"
  ).get(workspaceId, input.siren) as WorkspaceLeadRow | undefined;
  const current = currentRow ? mapWorkspaceLeadRow(currentRow) : null;
  const source = options.source ?? "pipeline_add";
  const patchKeys = new Set(options.patchKeys ?? Object.keys(input));
  const lastContactWasExplicit = source === "update" ? patchKeys.has("lastContactedAt") : Boolean(input.lastContactedAt);
  const timestamp = now();
  const id = current?.id ?? randomUUID();

  // Clicking “Pipeline” on an already tracked company is still a user action,
  // but must never reset a qualification that was already recorded.
  if (current && source === "pipeline_add") {
    db.exec("BEGIN IMMEDIATE");
    try {
      appendWorkspaceLeadActivity(db, workspaceId, current.id, current.siren, "manual_activity", timestamp, timestamp, { source: "pipeline_add" });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return current;
  }

  const statusImpliesApproach = WORKSPACE_CONTACT_STATUSES.has(input.status)
    && (!current || current.status !== input.status)
    && (source === "update" ? patchKeys.has("status") : true)
    && !lastContactWasExplicit;
  const inferredLastContactedAt = statusImpliesApproach ? timestamp : input.lastContactedAt;
  const next = {
    ...input,
    nextActionAt: canonicalOptionalDate(input.nextActionAt),
    lastContactedAt: canonicalOptionalDate(inferredLastContactedAt)
  };
  const changedFields = current ? [
    ["companyName", current.companyName, next.companyName],
    ["commune", current.commune, next.commune],
    ["sector", current.sector, next.sector],
    ["status", current.status, next.status],
    ["priority", current.priority, next.priority],
    ["notes", current.notes, next.notes],
    ["nextActionAt", current.nextActionAt, next.nextActionAt],
    ["lastContactedAt", current.lastContactedAt, next.lastContactedAt],
    ["tags", JSON.stringify(current.tags), JSON.stringify(next.tags)]
  ].filter(([, before, after]) => !Object.is(before, after)).map(([field]) => field as string) : [];
  const statusChanged = Boolean(current && current.status !== next.status);
  const nextActionChanged = Boolean(current && current.nextActionAt !== next.nextActionAt);
  const explicitApproach = Boolean(
    next.lastContactedAt
    && (!current || current.lastContactedAt !== next.lastContactedAt)
    && lastContactWasExplicit
  );
  const approachOccurredAt = statusImpliesApproach ? timestamp : explicitApproach && next.lastContactedAt ? next.lastContactedAt : null;

  db.exec("BEGIN IMMEDIATE");
  try {
    if (current) {
      db.prepare(`
        UPDATE workspace_leads SET
          company_name = ?, commune = ?, sector = ?, status = ?, priority = ?, notes = ?,
          next_action_at = ?, last_contacted_at = ?, tags_json = ?, updated_at = ?
        WHERE workspace_id = ? AND id = ?
      `).run(next.companyName, next.commune, next.sector, next.status, next.priority, next.notes, next.nextActionAt, next.lastContactedAt, JSON.stringify(next.tags), timestamp, workspaceId, id);
    } else {
      db.prepare(`
        INSERT INTO workspace_leads(
          id, workspace_id, siren, company_name, commune, sector, status, priority, notes,
          next_action_at, last_contacted_at, tags_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, workspaceId, next.siren, next.companyName, next.commune, next.sector, next.status, next.priority, next.notes, next.nextActionAt, next.lastContactedAt, JSON.stringify(next.tags), timestamp, timestamp);
    }

    if (current) {
      appendWorkspaceLeadActivity(db, workspaceId, id, next.siren, "updated", timestamp, timestamp, { source, changedFields });
    } else {
      appendWorkspaceLeadActivity(db, workspaceId, id, next.siren, "created", timestamp, timestamp, { source });
    }
    if (statusChanged || (!current && next.status !== "qualifier")) {
      appendWorkspaceLeadActivity(db, workspaceId, id, next.siren, "status_changed", timestamp, timestamp, {
        from: current?.status ?? null,
        to: next.status,
        source
      });
    }
    if (nextActionChanged || (!current && next.nextActionAt !== null)) {
      appendWorkspaceLeadActivity(db, workspaceId, id, next.siren, "next_action_scheduled", timestamp, timestamp, {
        nextActionAt: next.nextActionAt,
        source
      });
    }
    if (approachOccurredAt) {
      appendWorkspaceLeadActivity(db, workspaceId, id, next.siren, "approach", approachOccurredAt, timestamp, {
        source: statusImpliesApproach ? "status" : "lastContactedAt",
        status: next.status
      });
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getWorkspaceLeadById(workspaceId, id);
}

export function getWorkspaceLeadById(workspaceId: string, id: string): WorkspaceLead | null {
  const row = getDatabase().prepare(
    "SELECT * FROM workspace_leads WHERE workspace_id = ? AND id = ?"
  ).get(workspaceId, id) as WorkspaceLeadRow | undefined;
  return row ? mapWorkspaceLeadRow(row) : null;
}

export function updateWorkspaceLead(workspaceId: string, id: string, input: Partial<Omit<WorkspaceLead, "id" | "siren" | "createdAt" | "updatedAt">>) {
  const current = getWorkspaceLeadById(workspaceId, id);
  if (!current) return null;
  const next = { ...current, ...input };
  return saveWorkspaceLead(workspaceId, next, { source: "update", patchKeys: Object.keys(input) });
}

export function recordWorkspaceLeadActivity(
  workspaceId: string,
  leadId: string,
  input: {
    type: Extract<WorkspaceLeadActivityType, "approach" | "manual_activity">;
    occurredAt?: string;
    details?: Record<string, unknown>;
  }
): WorkspaceLeadActivity | null {
  const lead = getWorkspaceLeadById(workspaceId, leadId);
  if (!lead) return null;
  const createdAt = now();
  const occurredAt = input.occurredAt ? canonicalDateTime(input.occurredAt) : createdAt;
  const db = getDatabase();
  let activityId: string;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (input.type === "approach") {
      db.prepare(`
        UPDATE workspace_leads
        SET last_contacted_at = CASE
          WHEN last_contacted_at IS NULL OR last_contacted_at < ? THEN ?
          ELSE last_contacted_at
        END,
        updated_at = ?
        WHERE workspace_id = ? AND id = ?
      `).run(occurredAt, occurredAt, createdAt, workspaceId, leadId);
    }
    activityId = appendWorkspaceLeadActivity(
      db,
      workspaceId,
      leadId,
      lead.siren,
      input.type,
      occurredAt,
      createdAt,
      input.details ?? { source: "api" }
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const row = db.prepare(`
    SELECT id, workspace_id, lead_id, siren, activity_type, occurred_at, created_at, details_json
    FROM workspace_lead_activities WHERE id = ?
  `).get(activityId!) as {
    id: string;
    workspace_id: string;
    lead_id: string;
    siren: string;
    activity_type: WorkspaceLeadActivityType;
    occurred_at: string;
    created_at: string;
    details_json: string;
  } | undefined;
  return row ? mapWorkspaceLeadActivityRow(row) : null;
}

export function listWorkspaceLeadActivities(workspaceId: string, leadId: string, limit = 100): WorkspaceLeadActivity[] {
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("limit must be an integer between 1 and 500.");
  const rows = getDatabase().prepare(`
    SELECT id, workspace_id, lead_id, siren, activity_type, occurred_at, created_at, details_json
    FROM workspace_lead_activities
    WHERE workspace_id = ? AND lead_id = ?
    ORDER BY occurred_at DESC, created_at DESC, rowid DESC
    LIMIT ?
  `).all(workspaceId, leadId, limit) as Array<{
    id: string;
    workspace_id: string;
    lead_id: string;
    siren: string;
    activity_type: WorkspaceLeadActivityType;
    occurred_at: string;
    created_at: string;
    details_json: string;
  }>;
  return rows.map(mapWorkspaceLeadActivityRow);
}

export function getWorkspaceLeadActivityStats(workspaceId: string, from: string, to: string): WorkspaceLeadActivityStats {
  if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) || Date.parse(to) <= Date.parse(from)) {
    throw new Error("to must be later than from.");
  }
  if (Date.parse(to) - Date.parse(from) > 366 * 24 * 60 * 60 * 1000) throw new Error("The reporting window cannot exceed 366 days.");
  const normalizedFrom = canonicalDateTime(from);
  const normalizedTo = canonicalDateTime(to);
  const db = getDatabase();
  const totals = db.prepare(`
    SELECT
      COUNT(*) AS total_actions,
      SUM(CASE WHEN activity_type = 'approach' THEN 1 ELSE 0 END) AS approach_events,
      COUNT(DISTINCT CASE WHEN activity_type = 'approach' THEN lead_id END) AS approached_prospects
    FROM workspace_lead_activities
    WHERE workspace_id = ? AND occurred_at >= ? AND occurred_at < ?
  `).get(workspaceId, normalizedFrom, normalizedTo) as { total_actions: number; approach_events: number | null; approached_prospects: number | null };
  const dayRows = db.prepare(`
    SELECT
      substr(occurred_at, 1, 10) AS date,
      COUNT(*) AS actions,
      SUM(CASE WHEN activity_type = 'approach' THEN 1 ELSE 0 END) AS approach_events,
      COUNT(DISTINCT CASE WHEN activity_type = 'approach' THEN lead_id END) AS approached_prospects
    FROM workspace_lead_activities
    WHERE workspace_id = ? AND occurred_at >= ? AND occurred_at < ?
    GROUP BY substr(occurred_at, 1, 10)
    ORDER BY date ASC
  `).all(workspaceId, normalizedFrom, normalizedTo) as Array<{ date: string; actions: number; approach_events: number | null; approached_prospects: number | null }>;
  const byType = Object.fromEntries(WORKSPACE_LEAD_ACTIVITY_TYPES.map((type) => [type, 0])) as Record<WorkspaceLeadActivityType, number>;
  const typeRows = db.prepare(`
    SELECT activity_type, COUNT(*) AS total
    FROM workspace_lead_activities
    WHERE workspace_id = ? AND occurred_at >= ? AND occurred_at < ?
    GROUP BY activity_type
  `).all(workspaceId, normalizedFrom, normalizedTo) as Array<{ activity_type: WorkspaceLeadActivityType; total: number }>;
  for (const row of typeRows) byType[row.activity_type] = Number(row.total);
  return {
    from: normalizedFrom,
    to: normalizedTo,
    totalActions: Number(totals.total_actions ?? 0),
    approachEvents: Number(totals.approach_events ?? 0),
    approachedProspects: Number(totals.approached_prospects ?? 0),
    byDay: dayRows.map((row) => ({ date: row.date, actions: Number(row.actions), approachEvents: Number(row.approach_events ?? 0), approachedProspects: Number(row.approached_prospects ?? 0) })),
    byType
  };
}

export function saveWorkspaceAlert(workspaceId: string, input: Omit<WorkspaceAlert, "id" | "createdAt" | "updatedAt" | "lastRunAt"> & { lastRunAt?: string | null }) {
  const db = getDatabase();
  const timestamp = now();
  const id = randomUUID();
  db.prepare("INSERT INTO workspace_alerts(id, workspace_id, name, query, sector, commune, enabled, frequency, last_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, workspaceId, input.name, input.query, input.sector, input.commune, input.enabled ? 1 : 0, input.frequency, input.lastRunAt ?? null, timestamp, timestamp);
  return getWorkspaceSnapshot(workspaceId).alerts.find((alert) => alert.id === id) ?? null;
}

export function updateWorkspaceAlert(workspaceId: string, id: string, input: Partial<Omit<WorkspaceAlert, "id" | "createdAt" | "updatedAt">>) {
  const current = getWorkspaceSnapshot(workspaceId).alerts.find((alert) => alert.id === id);
  if (!current) return null;
  const next = { ...current, ...input };
  const db = getDatabase();
  db.prepare("UPDATE workspace_alerts SET name = ?, query = ?, sector = ?, commune = ?, enabled = ?, frequency = ?, last_run_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?").run(next.name, next.query, next.sector, next.commune, next.enabled ? 1 : 0, next.frequency, next.lastRunAt, now(), workspaceId, id);
  return getWorkspaceSnapshot(workspaceId).alerts.find((alert) => alert.id === id) ?? null;
}

export function markWorkspaceAlertRun(workspaceId: string, id: string, runAt = now()) {
  const result = getDatabase().prepare("UPDATE workspace_alerts SET last_run_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?").run(runAt, runAt, workspaceId, id);
  return Number(result.changes) > 0;
}

export function deleteWorkspaceAlert(workspaceId: string, id: string) {
  const result = getDatabase().prepare("DELETE FROM workspace_alerts WHERE workspace_id = ? AND id = ?").run(workspaceId, id);
  return Number(result.changes) > 0;
}

export function deleteWorkspaceResource(workspaceId: string, resource: "saved-searches" | "shortlists" | "drafts", id: string) {
  const table = resource === "saved-searches" ? "workspace_saved_searches" : resource === "shortlists" ? "workspace_shortlists" : "workspace_drafts";
  const result = getDatabase().prepare(`DELETE FROM ${table} WHERE workspace_id = ? AND id = ?`).run(workspaceId, id);
  return Number(result.changes) > 0;
}

export function deleteWorkspaceLead(workspaceId: string, id: string) {
  const result = getDatabase().prepare("DELETE FROM workspace_leads WHERE workspace_id = ? AND id = ?").run(workspaceId, id);
  return Number(result.changes) > 0;
}

export function clearWorkspace(workspaceId: string) {
  const db = getDatabase();
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM workspace_saved_searches WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspace_shortlists WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspace_drafts WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspace_leads WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspace_alerts WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspace_sessions WHERE workspace_id = ?").run(workspaceId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
