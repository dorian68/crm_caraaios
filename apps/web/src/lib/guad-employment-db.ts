import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { NextRequest } from "next/server";
import { resolveEmploymentContext, type EmploymentContext } from "@/lib/guad-employment-auth";
import {
  ApprovalRequestSchema,
  AuditEventSchema,
  CandidateProfileSchema,
  CvExportSchema,
  CvSuggestionSchema,
  CvVariantSchema,
  CvWorkspaceSchema,
  EmploymentApplicationSchema,
  EmploymentBillingEntitlementSchema,
  GeneratedArtifactSchema,
  ProductSpecSchema,
  ShortlistEntrySchema,
  SourceSnapshotSchema,
  type ApprovalRequest,
  type AuditEvent,
  type CandidateProfile,
  type CvExport,
  type CvSuggestion,
  type CvVariant,
  type CvWorkspace,
  type EmploymentApplication,
  type EmploymentBillingEntitlement,
  type GeneratedArtifact,
  type MatchResult,
  type MatchRun,
  type ProductSpec,
  type ShortlistEntry,
  type SourceSnapshot
} from "@/lib/guad-employment-contracts";

export type { EmploymentContext } from "@/lib/guad-employment-auth";

const env = (process as unknown as { env: Record<string, string | undefined> }).env;
const databasePath = env.EMPLOYMENT_DB_PATH ?? resolve((process as unknown as { cwd(): string }).cwd(), "data/employment.sqlite");
let database: DatabaseSync | null = null;

export function getEmploymentContext(request: NextRequest): EmploymentContext {
  const resolution = resolveEmploymentContext(request);
  if (!resolution.ok) throw new Error(resolution.code);
  return resolution.context;
}

export function employmentStorageIsReady() {
  try {
    const row = getDatabase().prepare("SELECT 1 AS ready").get() as { ready?: number } | undefined;
    return row?.ready === 1;
  } catch {
    return false;
  }
}

function now() {
  return new Date().toISOString();
}

function retentionDeadline(days = 30) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function ensureSqliteColumn(db: DatabaseSync, table: string, column: string, definition: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function getDatabase() {
  if (database) return database;
  mkdirSync(dirname(databasePath), { recursive: true });
  database = new DatabaseSync(databasePath);
  database.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS employment_profiles (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      profile_version INTEGER NOT NULL,
      source_document_ref TEXT NOT NULL,
      source_document_hash TEXT,
      structured_profile_json TEXT NOT NULL,
      confirmation_status TEXT NOT NULL,
      consent_json TEXT NOT NULL,
      retention_deadline TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS employment_profiles_scope_idx ON employment_profiles(tenant_id, workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS employment_specs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      candidate_profile_id TEXT NOT NULL REFERENCES employment_profiles(id) ON DELETE CASCADE,
      spec_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_specs_scope_idx ON employment_specs(tenant_id, workspace_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS employment_runs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      product_spec_id TEXT NOT NULL REFERENCES employment_specs(id) ON DELETE CASCADE,
      candidate_profile_id TEXT NOT NULL REFERENCES employment_profiles(id) ON DELETE CASCADE,
      run_json TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_fingerprint TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, workspace_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS employment_runs_scope_idx ON employment_runs(tenant_id, workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS employment_results (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_results_run_idx ON employment_results(tenant_id, workspace_id, run_id, created_at);
    CREATE TABLE IF NOT EXISTS employment_source_snapshots (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      source_type TEXT NOT NULL,
      source_identifier TEXT NOT NULL,
      source_url TEXT,
      content_hash TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      retention_deadline TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_source_snapshots_scope_idx ON employment_source_snapshots(tenant_id, workspace_id, user_id, run_id, observed_at);
    CREATE TABLE IF NOT EXISTS employment_evidence_claims (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      claim_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_evidence_claims_scope_idx ON employment_evidence_claims(tenant_id, workspace_id, run_id, created_at);
    CREATE TABLE IF NOT EXISTS employment_market_signals (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      signal_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_market_signals_scope_idx ON employment_market_signals(tenant_id, workspace_id, run_id, created_at);
    CREATE TABLE IF NOT EXISTS employment_run_steps (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      name TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      detail TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS employment_run_steps_scope_idx ON employment_run_steps(tenant_id, workspace_id, run_id, started_at);
    CREATE TABLE IF NOT EXISTS employment_artifacts (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      artifact_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_artifacts_scope_idx ON employment_artifacts(tenant_id, workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS employment_audit_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      run_id TEXT,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      metadata_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS employment_approvals (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      artifact_id TEXT NOT NULL REFERENCES employment_artifacts(id) ON DELETE CASCADE,
      approval_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_approvals_scope_idx ON employment_approvals(tenant_id, workspace_id, artifact_id, created_at);
    CREATE TABLE IF NOT EXISTS employment_shortlist (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
      result_id TEXT NOT NULL REFERENCES employment_results(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('saved', 'rejected')),
      reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, workspace_id, run_id, result_id)
    );
    CREATE INDEX IF NOT EXISTS employment_shortlist_scope_idx ON employment_shortlist(tenant_id, workspace_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS employment_idempotency (
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      response_json TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, workspace_id, operation, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS employment_idempotency_created_idx ON employment_idempotency(tenant_id, workspace_id, created_at);
    CREATE TABLE IF NOT EXISTS employment_idempotency_v2 (
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      response_json TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      request_fingerprint TEXT,
      created_at TEXT NOT NULL,
      expires_at TEXT,
      PRIMARY KEY (tenant_id, workspace_id, user_id, operation, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS employment_idempotency_v2_created_idx ON employment_idempotency_v2(tenant_id, workspace_id, user_id, created_at);
    CREATE TABLE IF NOT EXISTS employment_rate_limits (
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      window_start TEXT NOT NULL,
      request_count INTEGER NOT NULL CHECK(request_count >= 0),
      expires_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, workspace_id, user_id, operation, window_start)
    );
    CREATE INDEX IF NOT EXISTS employment_rate_limits_expiry_idx ON employment_rate_limits(expires_at);
    CREATE TABLE IF NOT EXISTS employment_cv_workspaces (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      candidate_profile_id TEXT NOT NULL REFERENCES employment_profiles(id) ON DELETE CASCADE,
      active_variant_id TEXT,
      status TEXT NOT NULL,
      workspace_json TEXT NOT NULL,
      retention_deadline TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_cv_workspaces_scope_idx ON employment_cv_workspaces(tenant_id, workspace_id, user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS employment_cv_variants (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
      lineage_id TEXT NOT NULL,
      variant_version INTEGER NOT NULL,
      variant_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(cv_workspace_id, variant_version)
    );
    CREATE INDEX IF NOT EXISTS employment_cv_variants_scope_idx ON employment_cv_variants(tenant_id, workspace_id, user_id, cv_workspace_id, variant_version DESC);
    CREATE TABLE IF NOT EXISTS employment_cv_suggestions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
      source_variant_id TEXT NOT NULL REFERENCES employment_cv_variants(id) ON DELETE CASCADE,
      priority INTEGER NOT NULL CHECK(priority BETWEEN 1 AND 3),
      status TEXT NOT NULL,
      suggestion_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );
    CREATE INDEX IF NOT EXISTS employment_cv_suggestions_scope_idx ON employment_cv_suggestions(tenant_id, workspace_id, user_id, cv_workspace_id, priority, created_at);
    CREATE TABLE IF NOT EXISTS employment_cv_exports (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
      variant_id TEXT NOT NULL REFERENCES employment_cv_variants(id) ON DELETE CASCADE,
      export_json TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS employment_cv_exports_scope_idx ON employment_cv_exports(tenant_id, workspace_id, user_id, cv_workspace_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS employment_applications (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      application_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, workspace_id, user_id, cv_workspace_id)
    );
    CREATE INDEX IF NOT EXISTS employment_applications_scope_idx ON employment_applications(tenant_id, workspace_id, user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS employment_billing_entitlements (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL,
      entitlement_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, workspace_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS employment_billing_entitlements_scope_idx ON employment_billing_entitlements(tenant_id, workspace_id, user_id, updated_at DESC);
  `);
  ensureSqliteColumn(database, "employment_runs", "request_fingerprint", "TEXT");
  ensureSqliteColumn(database, "employment_idempotency_v2", "request_fingerprint", "TEXT");
  ensureSqliteColumn(database, "employment_idempotency_v2", "expires_at", "TEXT");
  return database;
}

function parseJson<T>(value: string | undefined | null): T | null {
  if (!value) return null;
  try { return JSON.parse(value) as T; } catch { return null; }
}

function normalizeArtifact(value: string | undefined | null) {
  const parsed = parseJson<Record<string, unknown>>(value);
  if (!parsed || typeof parsed.id !== "string") return null;
  const candidate = {
    ...parsed,
    lineageId: parsed.lineageId ?? parsed.id,
    parentArtifactId: parsed.parentArtifactId ?? null,
    rollbackOfArtifactId: parsed.rollbackOfArtifactId ?? null,
    sentenceClaims: parsed.sentenceClaims ?? []
  };
  const validated = GeneratedArtifactSchema.safeParse(candidate);
  return validated.success ? validated.data : null;
}

function normalizeProfile(value: string | undefined | null) {
  const parsed = parseJson<Record<string, unknown>>(value);
  if (!parsed) return null;
  const validated = CandidateProfileSchema.safeParse({ ...parsed, attestedClaims: parsed.attestedClaims ?? [] });
  return validated.success ? validated.data : null;
}

function normalizeCvWorkspace(value: string | undefined | null) {
  const parsed = parseJson<unknown>(value);
  const validated = CvWorkspaceSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

function normalizeCvVariant(value: string | undefined | null) {
  const parsed = parseJson<unknown>(value);
  const validated = CvVariantSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

function normalizeCvSuggestion(value: string | undefined | null) {
  const parsed = parseJson<unknown>(value);
  const validated = CvSuggestionSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

function normalizeCvExport(value: string | undefined | null) {
  const parsed = parseJson<unknown>(value);
  const validated = CvExportSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

function hashRef(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function licenseForSource(sourceType: string): SourceSnapshot["licenseMetadata"] {
  if (/sirene|insee/i.test(sourceType)) return { name: "Licence Ouverte / Open Licence 2.0", url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/", status: "known" };
  if (/france\s*travail|offre d['’]?emploi/i.test(sourceType)) return { name: "Conditions d’utilisation des API France Travail", url: "https://francetravail.io/produits-partages/catalogue", status: "restricted" };
  return { name: "Licence non qualifiée — vérifier avant réutilisation", url: null, status: "unknown" };
}

function sourceSnapshotFromClaim(context: EmploymentContext, run: MatchRun, claim: MatchResult["evidence"][number]): SourceSnapshot {
  const snapshot = {
    kind: "normalized_evidence_fragment" as const,
    claimId: claim.id,
    claimType: claim.claimType,
    value: claim.value,
    evidenceFragment: claim.evidenceFragment,
    status: claim.status,
    validFrom: claim.validFrom,
    validTo: claim.validTo
  };
  return SourceSnapshotSchema.parse({
    id: claim.sourceSnapshot,
    tenantId: context.tenantId,
    workspaceId: context.workspaceId,
    userId: context.userId,
    runId: run.id,
    entityId: claim.entityId,
    sourceType: claim.sourceType,
    sourceIdentifier: claim.sourceId,
    sourceUrl: claim.sourceUrl,
    licenseMetadata: licenseForSource(claim.sourceType),
    observedAt: claim.observedAt,
    contentHash: hashRef(JSON.stringify(snapshot)),
    snapshot,
    untrustedContent: true,
    retentionDeadline: run.retentionDeadline,
    createdAt: run.createdAt
  });
}

export function createProfile(context: EmploymentContext, profile: Omit<CandidateProfile, "tenantId" | "workspaceId" | "userId" | "id" | "createdAt" | "updatedAt" | "version" | "retentionDeadline"> & Partial<Pick<CandidateProfile, "id" | "version" | "createdAt" | "updatedAt" | "retentionDeadline">>) {
  const db = getDatabase();
  const id = profile.id ?? `profile_${randomUUID()}`;
  const timestamp = profile.createdAt ?? now();
  const result: CandidateProfile = {
    ...profile,
    id,
    tenantId: context.tenantId,
    workspaceId: context.workspaceId,
    userId: context.userId,
    version: profile.version ?? 1,
    createdAt: timestamp,
    updatedAt: profile.updatedAt ?? timestamp,
    retentionDeadline: profile.retentionDeadline ?? retentionDeadline(),
    sourceDocumentHash: profile.sourceDocumentHash ?? hashRef(profile.sourceDocumentRef)
  };
  db.prepare(`INSERT INTO employment_profiles(id, tenant_id, workspace_id, user_id, profile_version, source_document_ref, source_document_hash, structured_profile_json, confirmation_status, consent_json, retention_deadline, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(result.id, result.tenantId, result.workspaceId, result.userId, result.version, result.sourceDocumentRef, result.sourceDocumentHash, JSON.stringify(result), result.confirmationStatus, JSON.stringify(result.consent), result.retentionDeadline, result.createdAt, result.updatedAt);
  return result;
}

export function getProfile(context: EmploymentContext, profileId: string) {
  const row = getDatabase().prepare("SELECT structured_profile_json FROM employment_profiles WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? AND deleted_at IS NULL AND retention_deadline > ?").get(profileId, context.tenantId, context.workspaceId, context.userId, now()) as { structured_profile_json?: string } | undefined;
  return normalizeProfile(row?.structured_profile_json);
}

export function listProfiles(context: EmploymentContext) {
  const rows = getDatabase().prepare("SELECT structured_profile_json FROM employment_profiles WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND deleted_at IS NULL AND retention_deadline > ? ORDER BY updated_at DESC").all(context.tenantId, context.workspaceId, context.userId, now()) as Array<{ structured_profile_json: string }>;
  return rows.map((row) => normalizeProfile(row.structured_profile_json)).filter((profile): profile is NonNullable<ReturnType<typeof normalizeProfile>> => Boolean(profile));
}

export function updateProfile(context: EmploymentContext, profile: CandidateProfile) {
  if (profile.tenantId !== context.tenantId || profile.workspaceId !== context.workspaceId || profile.userId !== context.userId) return null;
  const updated: CandidateProfile = { ...profile, version: profile.version + 1, updatedAt: now(), retentionDeadline: retentionDeadline() };
  getDatabase().prepare("UPDATE employment_profiles SET profile_version = ?, structured_profile_json = ?, confirmation_status = ?, updated_at = ?, retention_deadline = ? WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? AND deleted_at IS NULL").run(updated.version, JSON.stringify(updated), updated.confirmationStatus, updated.updatedAt, updated.retentionDeadline, updated.id, context.tenantId, context.workspaceId, context.userId);
  return updated;
}

export function createProductSpec(context: EmploymentContext, spec: ProductSpec | Omit<ProductSpec, "id" | "tenantId" | "workspaceId" | "userId" | "createdAt">) {
  const result: ProductSpec = { ...(spec as ProductSpec), id: `spec_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, createdAt: now() };
  getDatabase().prepare("INSERT INTO employment_specs(id, tenant_id, workspace_id, user_id, candidate_profile_id, spec_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(result.id, result.tenantId, result.workspaceId, result.userId, result.candidateProfileId, JSON.stringify(result), result.createdAt);
  return result;
}

export function getProductSpec(context: EmploymentContext, specId: string) {
  const row = getDatabase().prepare("SELECT spec_json FROM employment_specs WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").get(specId, context.tenantId, context.workspaceId, context.userId) as { spec_json?: string } | undefined;
  const parsed = parseJson<unknown>(row?.spec_json);
  const validated = ProductSpecSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

export function createRun(context: EmploymentContext, run: Omit<MatchRun, "id" | "tenantId" | "workspaceId" | "userId" | "createdAt" | "updatedAt" | "retentionDeadline"> & Partial<Pick<MatchRun, "id" | "createdAt" | "updatedAt" | "retentionDeadline">>, idempotencyKey: string, requestFingerprint: string | null = null) {
  const db = getDatabase();
  const existing = db.prepare("SELECT run_json, request_fingerprint FROM employment_runs WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND idempotency_key = ?").get(context.tenantId, context.workspaceId, context.userId, idempotencyKey) as { run_json?: string; request_fingerprint?: string | null } | undefined;
  if (existing?.run_json) {
    if (requestFingerprint && existing.request_fingerprint && requestFingerprint !== existing.request_fingerprint) return { run: null, created: false, conflict: true };
    if (requestFingerprint && !existing.request_fingerprint) db.prepare("UPDATE employment_runs SET request_fingerprint = ? WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND idempotency_key = ?").run(requestFingerprint, context.tenantId, context.workspaceId, context.userId, idempotencyKey);
    return { run: parseJson<MatchRun>(existing.run_json), created: false, conflict: false };
  }
  const timestamp = run.createdAt ?? now();
  const result: MatchRun = { ...run, id: run.id ?? `run_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, createdAt: timestamp, updatedAt: run.updatedAt ?? timestamp, retentionDeadline: run.retentionDeadline ?? retentionDeadline() };
  db.prepare("INSERT INTO employment_runs(id, tenant_id, workspace_id, user_id, product_spec_id, candidate_profile_id, run_json, idempotency_key, request_fingerprint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(result.id, result.tenantId, result.workspaceId, result.userId, result.productSpecId, result.candidateProfileId, JSON.stringify(result), idempotencyKey, requestFingerprint, result.createdAt, result.updatedAt);
  return { run: result, created: true, conflict: false };
}

export function getRun(context: EmploymentContext, runId: string) {
  const row = getDatabase().prepare("SELECT run_json FROM employment_runs WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").get(runId, context.tenantId, context.workspaceId, context.userId) as { run_json?: string } | undefined;
  return parseJson<MatchRun>(row?.run_json);
}

export function updateRun(context: EmploymentContext, run: MatchRun) {
  if (run.tenantId !== context.tenantId || run.workspaceId !== context.workspaceId || run.userId !== context.userId) return null;
  const updated = { ...run, updatedAt: now() };
  getDatabase().prepare("UPDATE employment_runs SET run_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").run(JSON.stringify(updated), updated.updatedAt, updated.id, context.tenantId, context.workspaceId, context.userId);
  return updated;
}

export function saveMatchResult(context: EmploymentContext, result: MatchResult) {
  const run = getRun(context, result.runId);
  if (!run) return null;
  const db = getDatabase();
  const createdAt = now();
  db.prepare("INSERT OR REPLACE INTO employment_results(id, run_id, tenant_id, workspace_id, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(result.id, result.runId, context.tenantId, context.workspaceId, JSON.stringify(result), createdAt);
  for (const claim of result.evidence) {
    const snapshot = sourceSnapshotFromClaim(context, run, claim);
    db.prepare("INSERT OR REPLACE INTO employment_source_snapshots(id, run_id, tenant_id, workspace_id, user_id, entity_id, source_type, source_identifier, source_url, content_hash, snapshot_json, observed_at, retention_deadline, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(snapshot.id, snapshot.runId, snapshot.tenantId, snapshot.workspaceId, snapshot.userId, snapshot.entityId, snapshot.sourceType, snapshot.sourceIdentifier, snapshot.sourceUrl, snapshot.contentHash, JSON.stringify(snapshot), snapshot.observedAt, snapshot.retentionDeadline, snapshot.createdAt);
    db.prepare("INSERT OR REPLACE INTO employment_evidence_claims(id, run_id, tenant_id, workspace_id, claim_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(claim.id, result.runId, context.tenantId, context.workspaceId, JSON.stringify(claim), createdAt);
  }
  for (const signal of result.signals) db.prepare("INSERT OR REPLACE INTO employment_market_signals(id, run_id, tenant_id, workspace_id, signal_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(signal.id, result.runId, context.tenantId, context.workspaceId, JSON.stringify(signal), createdAt);
  return result;
}

export function recordRunStep(context: EmploymentContext, runId: string, name: string, status: "running" | "completed" | "failed", detail?: string, attempt = 0) {
  if (!getRun(context, runId)) return null;
  const startedAt = now();
  const finishedAt = status === "running" ? null : startedAt;
  const id = `step_${runId}_${name}_${attempt}`;
  getDatabase().prepare("INSERT OR REPLACE INTO employment_run_steps(id, run_id, tenant_id, workspace_id, name, status, attempt, detail, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, runId, context.tenantId, context.workspaceId, name, status, attempt, detail ?? null, startedAt, finishedAt);
  return { id, runId, name, status, attempt, detail: detail ?? null, startedAt, finishedAt };
}

export function getRunSteps(context: EmploymentContext, runId: string) {
  if (!getRun(context, runId)) return [];
  return getDatabase().prepare("SELECT id, run_id AS runId, name, status, attempt, detail, started_at AS startedAt, finished_at AS finishedAt FROM employment_run_steps WHERE run_id = ? AND tenant_id = ? AND workspace_id = ? ORDER BY started_at ASC").all(runId, context.tenantId, context.workspaceId);
}

export function getMatchResults(context: EmploymentContext, runId: string) {
  if (!getRun(context, runId)) return [];
  const rows = getDatabase().prepare("SELECT result_json FROM employment_results WHERE run_id = ? AND tenant_id = ? AND workspace_id = ? ORDER BY created_at ASC").all(runId, context.tenantId, context.workspaceId) as Array<{ result_json: string }>;
  return rows.map((row) => parseJson<MatchResult>(row.result_json)).filter((row): row is MatchResult => Boolean(row));
}

export function getSourceSnapshots(context: EmploymentContext, runId: string) {
  if (!getRun(context, runId)) return [];
  const rows = getDatabase().prepare("SELECT snapshot_json FROM employment_source_snapshots WHERE run_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY observed_at ASC, id ASC").all(runId, context.tenantId, context.workspaceId, context.userId) as Array<{ snapshot_json: string }>;
  return rows.map((row) => SourceSnapshotSchema.safeParse(parseJson<unknown>(row.snapshot_json))).filter((row) => row.success).map((row) => row.data);
}

export function saveArtifact(context: EmploymentContext, artifact: GeneratedArtifact) {
  if (artifact.tenantId !== context.tenantId || artifact.workspaceId !== context.workspaceId || artifact.userId !== context.userId || !getRun(context, artifact.runId)) return null;
  const validated = GeneratedArtifactSchema.parse(artifact);
  getDatabase().prepare("INSERT OR REPLACE INTO employment_artifacts(id, run_id, tenant_id, workspace_id, artifact_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(validated.id, validated.runId, context.tenantId, context.workspaceId, JSON.stringify(validated), validated.createdAt, validated.updatedAt);
  return validated;
}

export function getArtifact(context: EmploymentContext, artifactId: string) {
  const row = getDatabase().prepare("SELECT a.artifact_json FROM employment_artifacts a JOIN employment_runs r ON r.id = a.run_id WHERE a.id = ? AND a.tenant_id = ? AND a.workspace_id = ? AND r.user_id = ?").get(artifactId, context.tenantId, context.workspaceId, context.userId) as { artifact_json?: string } | undefined;
  return normalizeArtifact(row?.artifact_json);
}

export function getArtifactsForRun(context: EmploymentContext, runId: string) {
  if (!getRun(context, runId)) return [];
  const rows = getDatabase().prepare("SELECT artifact_json FROM employment_artifacts WHERE run_id = ? AND tenant_id = ? AND workspace_id = ? ORDER BY created_at ASC").all(runId, context.tenantId, context.workspaceId) as Array<{ artifact_json: string }>;
  return rows.map((row) => normalizeArtifact(row.artifact_json)).filter((row): row is GeneratedArtifact => Boolean(row));
}

export function getArtifactVersions(context: EmploymentContext, lineageId: string) {
  return getDatabase().prepare("SELECT a.artifact_json FROM employment_artifacts a JOIN employment_runs r ON r.id = a.run_id WHERE a.tenant_id = ? AND a.workspace_id = ? AND r.user_id = ? ORDER BY a.created_at ASC").all(context.tenantId, context.workspaceId, context.userId)
    .map((row) => normalizeArtifact((row as { artifact_json: string }).artifact_json))
    .filter((row): row is GeneratedArtifact => Boolean(row))
    .filter((row) => row.lineageId === lineageId)
    .sort((a, b) => a.version - b.version);
}

export function saveApproval(context: EmploymentContext, artifactId: string, status: ApprovalRequest["status"], reason: string | null = null) {
  if (!getArtifact(context, artifactId)) return null;
  const timestamp = now();
  const approval = ApprovalRequestSchema.parse({
    id: `approval_${randomUUID()}`,
    tenantId: context.tenantId,
    workspaceId: context.workspaceId,
    userId: context.userId,
    artifactId,
    type: "artifact_approval",
    status,
    requestedAt: timestamp,
    decidedAt: status === "pending" ? null : timestamp,
    reason
  });
  getDatabase().prepare("INSERT INTO employment_approvals(id, tenant_id, workspace_id, user_id, artifact_id, approval_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(approval.id, approval.tenantId, approval.workspaceId, approval.userId, approval.artifactId, JSON.stringify(approval), timestamp);
  return approval;
}

export function getApprovals(context: EmploymentContext, artifactId: string) {
  if (!getArtifact(context, artifactId)) return [];
  const rows = getDatabase().prepare("SELECT approval_json FROM employment_approvals WHERE artifact_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at ASC").all(artifactId, context.tenantId, context.workspaceId, context.userId) as Array<{ approval_json: string }>;
  return rows.map((row) => ApprovalRequestSchema.safeParse(parseJson<unknown>(row.approval_json))).filter((row) => row.success).map((row) => row.data);
}

export function saveShortlistEntry(context: EmploymentContext, runId: string, resultId: string, status: ShortlistEntry["status"], reason: string | null = null) {
  const run = getRun(context, runId);
  const result = getMatchResults(context, runId).find((item) => item.id === resultId);
  if (!run || !result) return null;
  const db = getDatabase();
  const existing = db.prepare("SELECT id, created_at FROM employment_shortlist WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND run_id = ? AND result_id = ?").get(context.tenantId, context.workspaceId, context.userId, runId, resultId) as { id?: string; created_at?: string } | undefined;
  const timestamp = now();
  const entry = ShortlistEntrySchema.parse({ id: existing?.id ?? `shortlist_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, runId, resultId, status, reason, createdAt: existing?.created_at ?? timestamp, updatedAt: timestamp });
  db.prepare("INSERT INTO employment_shortlist(id, tenant_id, workspace_id, user_id, run_id, result_id, status, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, workspace_id, run_id, result_id) DO UPDATE SET status = excluded.status, reason = excluded.reason, updated_at = excluded.updated_at").run(entry.id, entry.tenantId, entry.workspaceId, entry.userId, entry.runId, entry.resultId, entry.status, entry.reason, entry.createdAt, entry.updatedAt);
  return entry;
}

export function getShortlist(context: EmploymentContext, runId: string) {
  if (!getRun(context, runId)) return [];
  const rows = getDatabase().prepare("SELECT id, tenant_id AS tenantId, workspace_id AS workspaceId, user_id AS userId, run_id AS runId, result_id AS resultId, status, reason, created_at AS createdAt, updated_at AS updatedAt FROM employment_shortlist WHERE run_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY updated_at DESC").all(runId, context.tenantId, context.workspaceId, context.userId);
  return rows.map((row) => ShortlistEntrySchema.safeParse(row)).filter((row) => row.success).map((row) => row.data);
}

export function logAudit(context: EmploymentContext, event: Omit<AuditEvent, "id" | "tenantId" | "workspaceId" | "userId" | "createdAt">) {
  const result = AuditEventSchema.parse({ ...event, id: `audit_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, createdAt: now() });
  getDatabase().prepare("INSERT INTO employment_audit_events(id, tenant_id, workspace_id, user_id, run_id, action, resource_type, resource_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(result.id, result.tenantId, result.workspaceId, result.userId, result.runId, result.action, result.resourceType, result.resourceId, JSON.stringify(result.metadata), result.createdAt);
  return result;
}

export function getIdempotentResponse(context: EmploymentContext, operation: string, idempotencyKey: string, requestFingerprint: string) {
  const db = getDatabase();
  db.prepare("DELETE FROM employment_idempotency_v2 WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now());
  const row = db.prepare("SELECT response_json, status_code, request_fingerprint, expires_at FROM employment_idempotency_v2 WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND operation = ? AND idempotency_key = ?").get(context.tenantId, context.workspaceId, context.userId, operation, idempotencyKey) as { response_json?: string; status_code?: number; request_fingerprint?: string | null; expires_at?: string | null } | undefined;
  const body = parseJson<Record<string, unknown>>(row?.response_json);
  if (!body || typeof row?.status_code !== "number") return null;
  if (row.request_fingerprint && row.request_fingerprint !== requestFingerprint) return { body: null, status: 409, conflict: true as const };
  if (!row.request_fingerprint) db.prepare("UPDATE employment_idempotency_v2 SET request_fingerprint = ?, expires_at = COALESCE(expires_at, ?) WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND operation = ? AND idempotency_key = ?").run(requestFingerprint, new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), context.tenantId, context.workspaceId, context.userId, operation, idempotencyKey);
  return { body, status: row.status_code, conflict: false as const };
}

export function saveIdempotentResponse(context: EmploymentContext, operation: string, idempotencyKey: string, requestFingerprint: string, body: Record<string, unknown>, status: number) {
  const createdAt = now();
  getDatabase().prepare("INSERT OR REPLACE INTO employment_idempotency_v2(tenant_id, workspace_id, user_id, operation, idempotency_key, response_json, status_code, request_fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(context.tenantId, context.workspaceId, context.userId, operation, idempotencyKey, JSON.stringify(body), status, requestFingerprint, createdAt, new Date(Date.parse(createdAt) + 24 * 60 * 60 * 1000).toISOString());
  return { body, status };
}

export function consumeEmploymentRateLimit(context: EmploymentContext, operation: string, limit: number, windowMs: number, currentTime = Date.now()) {
  const db = getDatabase();
  const windowStartMs = Math.floor(currentTime / windowMs) * windowMs;
  const windowStart = new Date(windowStartMs).toISOString();
  const resetAt = new Date(windowStartMs + windowMs).toISOString();
  db.prepare("DELETE FROM employment_rate_limits WHERE expires_at <= ?").run(new Date(currentTime).toISOString());
  db.prepare("INSERT INTO employment_rate_limits(tenant_id, workspace_id, user_id, operation, window_start, request_count, expires_at) VALUES (?, ?, ?, ?, ?, 1, ?) ON CONFLICT(tenant_id, workspace_id, user_id, operation, window_start) DO UPDATE SET request_count = request_count + 1").run(context.tenantId, context.workspaceId, context.userId, operation, windowStart, resetAt);
  const row = db.prepare("SELECT request_count FROM employment_rate_limits WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND operation = ? AND window_start = ?").get(context.tenantId, context.workspaceId, context.userId, operation, windowStart) as { request_count?: number } | undefined;
  const count = row?.request_count ?? limit + 1;
  return { allowed: count <= limit, limit, remaining: Math.max(0, limit - count), resetAt, retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(resetAt) - currentTime) / 1000)) };
}

export function createCvWorkspaceBundle(context: EmploymentContext, workspace: CvWorkspace, variant: CvVariant, suggestions: CvSuggestion[]) {
  const validatedWorkspace = CvWorkspaceSchema.parse(workspace);
  const validatedVariant = CvVariantSchema.parse(variant);
  const validatedSuggestions = suggestions.map((suggestion) => CvSuggestionSchema.parse(suggestion));
  const scopedValues = [validatedWorkspace, validatedVariant, ...validatedSuggestions];
  if (scopedValues.some((value) => value.tenantId !== context.tenantId || value.workspaceId !== context.workspaceId || value.userId !== context.userId)) return null;
  if (validatedWorkspace.activeVariantId !== validatedVariant.id || validatedVariant.cvWorkspaceId !== validatedWorkspace.id || validatedSuggestions.some((suggestion) => suggestion.cvWorkspaceId !== validatedWorkspace.id || suggestion.sourceVariantId !== validatedVariant.id)) return null;
  const profile = getProfile(context, validatedWorkspace.candidateProfileId);
  if (!profile || profile.version !== validatedWorkspace.candidateProfileVersion) return null;
  const db = getDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT INTO employment_cv_workspaces(id, tenant_id, workspace_id, user_id, candidate_profile_id, active_variant_id, status, workspace_json, retention_deadline, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(validatedWorkspace.id, validatedWorkspace.tenantId, validatedWorkspace.workspaceId, validatedWorkspace.userId, validatedWorkspace.candidateProfileId, validatedWorkspace.activeVariantId, validatedWorkspace.status, JSON.stringify(validatedWorkspace), validatedWorkspace.retentionDeadline, validatedWorkspace.createdAt, validatedWorkspace.updatedAt);
    db.prepare("INSERT INTO employment_cv_variants(id, tenant_id, workspace_id, user_id, cv_workspace_id, lineage_id, variant_version, variant_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(validatedVariant.id, validatedVariant.tenantId, validatedVariant.workspaceId, validatedVariant.userId, validatedVariant.cvWorkspaceId, validatedVariant.lineageId, validatedVariant.version, JSON.stringify(validatedVariant), validatedVariant.createdAt);
    const insertSuggestion = db.prepare("INSERT INTO employment_cv_suggestions(id, tenant_id, workspace_id, user_id, cv_workspace_id, source_variant_id, priority, status, suggestion_json, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    for (const suggestion of validatedSuggestions) insertSuggestion.run(suggestion.id, suggestion.tenantId, suggestion.workspaceId, suggestion.userId, suggestion.cvWorkspaceId, suggestion.sourceVariantId, suggestion.priority, suggestion.status, JSON.stringify(suggestion), suggestion.createdAt, suggestion.decidedAt);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { workspace: validatedWorkspace, variant: validatedVariant, suggestions: validatedSuggestions };
}

export function getCvWorkspaceBundle(context: EmploymentContext, cvWorkspaceId: string) {
  const row = getDatabase().prepare("SELECT workspace_json FROM employment_cv_workspaces WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? AND retention_deadline > ?").get(cvWorkspaceId, context.tenantId, context.workspaceId, context.userId, now()) as { workspace_json?: string } | undefined;
  const workspace = normalizeCvWorkspace(row?.workspace_json);
  if (!workspace) return null;
  const variantRows = getDatabase().prepare("SELECT variant_json FROM employment_cv_variants WHERE cv_workspace_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY variant_version ASC").all(cvWorkspaceId, context.tenantId, context.workspaceId, context.userId) as Array<{ variant_json: string }>;
  const variants = variantRows.map((item) => normalizeCvVariant(item.variant_json)).filter((item): item is CvVariant => Boolean(item));
  const suggestionRows = getDatabase().prepare("SELECT suggestion_json FROM employment_cv_suggestions WHERE cv_workspace_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY priority ASC, created_at ASC").all(cvWorkspaceId, context.tenantId, context.workspaceId, context.userId) as Array<{ suggestion_json: string }>;
  const suggestions = suggestionRows.map((item) => normalizeCvSuggestion(item.suggestion_json)).filter((item): item is CvSuggestion => Boolean(item));
  const exportRows = getDatabase().prepare("SELECT export_json FROM employment_cv_exports WHERE cv_workspace_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at DESC").all(cvWorkspaceId, context.tenantId, context.workspaceId, context.userId) as Array<{ export_json: string }>;
  const exports = exportRows.map((item) => normalizeCvExport(item.export_json)).filter((item): item is CvExport => Boolean(item));
  const activeVariant = variants.find((item) => item.id === workspace.activeVariantId) ?? null;
  return { workspace, activeVariant, variants, suggestions, exports };
}

export function listCvWorkspaces(context: EmploymentContext) {
  const rows = getDatabase().prepare("SELECT workspace_json FROM employment_cv_workspaces WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND retention_deadline > ? AND status <> 'deleted' ORDER BY updated_at DESC").all(context.tenantId, context.workspaceId, context.userId, now()) as Array<{ workspace_json: string }>;
  return rows.map((item) => normalizeCvWorkspace(item.workspace_json)).filter((item): item is CvWorkspace => Boolean(item));
}

export function saveCvVariantRevision(context: EmploymentContext, workspace: CvWorkspace, variant: CvVariant, suggestions: CvSuggestion[], expectedActiveVariantId: string) {
  const validatedWorkspace = CvWorkspaceSchema.parse(workspace);
  const validatedVariant = CvVariantSchema.parse(variant);
  const validatedSuggestions = suggestions.map((suggestion) => CvSuggestionSchema.parse(suggestion));
  if ([validatedWorkspace, validatedVariant, ...validatedSuggestions].some((value) => value.tenantId !== context.tenantId || value.workspaceId !== context.workspaceId || value.userId !== context.userId)) return { status: "scope_violation" as const, bundle: null };
  if (validatedWorkspace.activeVariantId !== validatedVariant.id || validatedVariant.cvWorkspaceId !== validatedWorkspace.id || validatedVariant.parentVariantId !== expectedActiveVariantId) return { status: "invalid" as const, bundle: null };
  const db = getDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = db.prepare("SELECT active_variant_id FROM employment_cv_workspaces WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").get(validatedWorkspace.id, context.tenantId, context.workspaceId, context.userId) as { active_variant_id?: string } | undefined;
    if (!current || current.active_variant_id !== expectedActiveVariantId) {
      db.exec("ROLLBACK");
      return { status: "version_conflict" as const, bundle: null };
    }
    db.prepare("INSERT INTO employment_cv_variants(id, tenant_id, workspace_id, user_id, cv_workspace_id, lineage_id, variant_version, variant_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(validatedVariant.id, validatedVariant.tenantId, validatedVariant.workspaceId, validatedVariant.userId, validatedVariant.cvWorkspaceId, validatedVariant.lineageId, validatedVariant.version, JSON.stringify(validatedVariant), validatedVariant.createdAt);
    const updateSuggestion = db.prepare("UPDATE employment_cv_suggestions SET status = ?, suggestion_json = ?, decided_at = ? WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? AND cv_workspace_id = ?");
    for (const suggestion of validatedSuggestions) updateSuggestion.run(suggestion.status, JSON.stringify(suggestion), suggestion.decidedAt, suggestion.id, context.tenantId, context.workspaceId, context.userId, validatedWorkspace.id);
    const changed = db.prepare("UPDATE employment_cv_workspaces SET active_variant_id = ?, status = ?, workspace_json = ?, retention_deadline = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? AND active_variant_id = ?").run(validatedWorkspace.activeVariantId, validatedWorkspace.status, JSON.stringify(validatedWorkspace), validatedWorkspace.retentionDeadline, validatedWorkspace.updatedAt, validatedWorkspace.id, context.tenantId, context.workspaceId, context.userId, expectedActiveVariantId);
    if (changed.changes !== 1) throw new Error("VERSION_CONFLICT");
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { status: "saved" as const, bundle: { workspace: validatedWorkspace, variant: validatedVariant, suggestions: validatedSuggestions } };
}

export function saveCvExportRecord(context: EmploymentContext, cvExport: CvExport) {
  const validated = CvExportSchema.parse(cvExport);
  if (validated.tenantId !== context.tenantId || validated.workspaceId !== context.workspaceId || validated.userId !== context.userId) return null;
  const bundle = getCvWorkspaceBundle(context, validated.cvWorkspaceId);
  if (!bundle || !bundle.variants.some((variant) => variant.id === validated.variantId)) return null;
  getDatabase().prepare("INSERT INTO employment_cv_exports(id, tenant_id, workspace_id, user_id, cv_workspace_id, variant_id, export_json, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(validated.id, validated.tenantId, validated.workspaceId, validated.userId, validated.cvWorkspaceId, validated.variantId, JSON.stringify(validated), validated.status, validated.createdAt, validated.expiresAt);
  return validated;
}

export function deleteCvWorkspace(context: EmploymentContext, cvWorkspaceId: string) {
  const deleted = getDatabase().prepare("DELETE FROM employment_cv_workspaces WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").run(cvWorkspaceId, context.tenantId, context.workspaceId, context.userId);
  return deleted.changes === 1;
}

export function saveEmploymentApplication(context: EmploymentContext, application: EmploymentApplication) {
  const validated = EmploymentApplicationSchema.parse(application);
  if (validated.tenantId !== context.tenantId || validated.workspaceId !== context.workspaceId || validated.userId !== context.userId) return null;
  const cvWorkspace = getDatabase().prepare("SELECT 1 FROM employment_cv_workspaces WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").get(validated.cvWorkspaceId, context.tenantId, context.workspaceId, context.userId);
  if (!cvWorkspace) return null;
  getDatabase().prepare(`INSERT INTO employment_applications(id, tenant_id, workspace_id, user_id, cv_workspace_id, status, application_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, workspace_id, user_id, cv_workspace_id) DO UPDATE SET status = excluded.status, application_json = excluded.application_json, updated_at = excluded.updated_at`)
    .run(validated.id, validated.tenantId, validated.workspaceId, validated.userId, validated.cvWorkspaceId, validated.status, JSON.stringify(validated), validated.createdAt, validated.updatedAt);
  return validated;
}

export function getEmploymentApplication(context: EmploymentContext, applicationId: string) {
  const row = getDatabase().prepare("SELECT application_json FROM employment_applications WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").get(applicationId, context.tenantId, context.workspaceId, context.userId) as { application_json?: string } | undefined;
  return EmploymentApplicationSchema.safeParse(parseJson(row?.application_json)).success ? EmploymentApplicationSchema.parse(parseJson(row?.application_json)) : null;
}

export function listEmploymentApplications(context: EmploymentContext) {
  const rows = getDatabase().prepare("SELECT application_json FROM employment_applications WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY updated_at DESC").all(context.tenantId, context.workspaceId, context.userId) as Array<{ application_json: string }>;
  return rows.map((row) => EmploymentApplicationSchema.safeParse(parseJson(row.application_json))).filter((result) => result.success).map((result) => result.data);
}

export function saveEmploymentBillingEntitlement(context: EmploymentContext, entitlement: EmploymentBillingEntitlement) {
  const validated = EmploymentBillingEntitlementSchema.parse(entitlement);
  if (validated.tenantId !== context.tenantId || validated.workspaceId !== context.workspaceId || validated.userId !== context.userId) return null;
  getDatabase().prepare(`INSERT INTO employment_billing_entitlements(id, tenant_id, workspace_id, user_id, status, entitlement_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, workspace_id, user_id) DO UPDATE SET status=excluded.status, entitlement_json=excluded.entitlement_json, updated_at=excluded.updated_at`)
    .run(validated.id, validated.tenantId, validated.workspaceId, validated.userId, validated.status, JSON.stringify(validated), validated.updatedAt);
  return validated;
}

export function getEmploymentBillingEntitlement(context: EmploymentContext) {
  const row = getDatabase().prepare("SELECT entitlement_json FROM employment_billing_entitlements WHERE tenant_id = ? AND workspace_id = ? AND user_id = ?").get(context.tenantId, context.workspaceId, context.userId) as { entitlement_json?: string } | undefined;
  const parsed = EmploymentBillingEntitlementSchema.safeParse(parseJson(row?.entitlement_json));
  return parsed.success ? parsed.data : null;
}

export function exportProfileData(context: EmploymentContext, profileId: string) {
  const profile = getProfile(context, profileId);
  if (!profile) return null;
  const runs = getDatabase().prepare("SELECT run_json FROM employment_runs WHERE candidate_profile_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").all(profileId, context.tenantId, context.workspaceId, context.userId) as Array<{ run_json: string }>;
  const runIds = runs.map((row) => parseJson<MatchRun>(row.run_json)?.id).filter((value): value is string => Boolean(value));
  const results = runIds.flatMap((runId) => getMatchResults(context, runId));
  const artifacts = runIds.flatMap((runId) => getArtifactsForRun(context, runId));
  const shortlist = runIds.flatMap((runId) => getShortlist(context, runId));
  const approvals = artifacts.flatMap((artifact) => getApprovals(context, artifact.id));
  const sourceSnapshots = runIds.flatMap((runId) => getSourceSnapshots(context, runId));
  const cvWorkspaceRows = getDatabase().prepare("SELECT id FROM employment_cv_workspaces WHERE candidate_profile_id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ? ORDER BY created_at ASC").all(profileId, context.tenantId, context.workspaceId, context.userId) as Array<{ id: string }>;
  const cvWorkspaces = cvWorkspaceRows.map((row) => getCvWorkspaceBundle(context, row.id)).filter((row): row is NonNullable<ReturnType<typeof getCvWorkspaceBundle>> => Boolean(row));
  const cvWorkspaceIds = new Set(cvWorkspaceRows.map((row) => row.id));
  const applications = listEmploymentApplications(context).filter((application) => cvWorkspaceIds.has(application.cvWorkspaceId));
  const billingEntitlement = getEmploymentBillingEntitlement(context);
  return { profile, runs: runs.map((row) => parseJson<MatchRun>(row.run_json)).filter((row): row is MatchRun => Boolean(row)), results, sourceSnapshots, artifacts, approvals, shortlist, cvWorkspaces, applications, billingEntitlement };
}

export function deleteProfileData(context: EmploymentContext, profileId: string) {
  const db = getDatabase();
  const profile = getProfile(context, profileId);
  if (!profile) return false;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("DELETE FROM employment_audit_events WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND (resource_id = ? OR run_id IN (SELECT id FROM employment_runs WHERE candidate_profile_id = ? AND user_id = ?))").run(context.tenantId, context.workspaceId, context.userId, profileId, profileId, context.userId);
    db.prepare("DELETE FROM employment_approvals WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND artifact_id IN (SELECT id FROM employment_artifacts WHERE run_id IN (SELECT id FROM employment_runs WHERE candidate_profile_id = ? AND user_id = ?))").run(context.tenantId, context.workspaceId, context.userId, profileId, context.userId);
    db.prepare("DELETE FROM employment_shortlist WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND run_id IN (SELECT id FROM employment_runs WHERE candidate_profile_id = ? AND user_id = ?)").run(context.tenantId, context.workspaceId, context.userId, profileId, context.userId);
    db.prepare("DELETE FROM employment_idempotency WHERE tenant_id = ? AND workspace_id = ? AND response_json LIKE ?").run(context.tenantId, context.workspaceId, `%${profileId}%`);
    db.prepare("DELETE FROM employment_idempotency_v2 WHERE tenant_id = ? AND workspace_id = ? AND user_id = ? AND response_json LIKE ?").run(context.tenantId, context.workspaceId, context.userId, `%${profileId}%`);
    db.prepare("DELETE FROM employment_profiles WHERE id = ? AND tenant_id = ? AND workspace_id = ? AND user_id = ?").run(profileId, context.tenantId, context.workspaceId, context.userId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

export function closeEmploymentDatabaseForTests() {
  if (env.NODE_ENV !== "test") throw new Error("Test-only database close is disabled outside NODE_ENV=test");
  if (database) (database as unknown as { close(): void }).close();
  database = null;
}
