import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool, type PoolConfig, type QueryResultRow } from "pg";
import type { EmploymentContext } from "@/lib/guad-employment-auth";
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
  MatchResultSchema,
  MatchRunSchema,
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
import { assertEmploymentPostgresContext, assertEmploymentPostgresRole, withEmploymentPostgresScope, type EmploymentPostgresClient } from "@/lib/guad-employment-postgres-scope";

const env = (process as unknown as { env: Record<string, string | undefined> }).env;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DAY_MS = 24 * 60 * 60 * 1000;

type ProfileInput = Omit<CandidateProfile, "tenantId" | "workspaceId" | "userId" | "id" | "createdAt" | "updatedAt" | "version" | "retentionDeadline"> & Partial<Pick<CandidateProfile, "id" | "version" | "createdAt" | "updatedAt" | "retentionDeadline">>;
type SpecInput = ProductSpec | Omit<ProductSpec, "id" | "tenantId" | "workspaceId" | "userId" | "createdAt">;
type RunInput = Omit<MatchRun, "id" | "tenantId" | "workspaceId" | "userId" | "createdAt" | "updatedAt" | "retentionDeadline"> & Partial<Pick<MatchRun, "id" | "createdAt" | "updatedAt" | "retentionDeadline">>;

type RunRow = {
  id: string;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  product_spec_id: string;
  candidate_profile_id: string;
  candidate_profile_version: number;
  status: MatchRun["status"];
  current_step: string;
  completed_steps: unknown;
  active_tools: unknown;
  source_snapshot_ids: unknown;
  result_ids: unknown;
  artifact_ids: unknown;
  budgets_used: unknown;
  attempt: number;
  error_code: string | null;
  error_message: string | null;
  idempotency_key: string;
  request_hash: string;
  retention_deadline: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
};

type ArtifactRow = {
  id: string;
  lineage_id: string;
  parent_artifact_id: string | null;
  rollback_of_artifact_id: string | null;
  tenant_id: string;
  workspace_id: string;
  user_id: string;
  run_id: string;
  artifact_type: GeneratedArtifact["type"];
  artifact_version: number;
  content: string;
  provenance: unknown;
  generated_diff: string;
  sentence_claims: unknown;
  preview_version: string;
  approval_status: GeneratedArtifact["approvalStatus"];
  created_at: Date | string;
  updated_at: Date | string;
};

let pool: Pool | null = null;
let roleSafety: Promise<string> | null = null;

function integerSetting(name: string, fallback: number, minimum: number, maximum: number) {
  const parsed = Number.parseInt(env[name] ?? "", 10);
  return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

function postgresConfig(): PoolConfig {
  const connectionString = env.EMPLOYMENT_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("EMPLOYMENT_DATABASE_URL_REQUIRED");
  let url: URL;
  try { url = new URL(connectionString); }
  catch { throw new Error("EMPLOYMENT_DATABASE_URL_INVALID"); }
  if (!new Set(["postgres:", "postgresql:"]).has(url.protocol) || !url.hostname) throw new Error("EMPLOYMENT_DATABASE_URL_INVALID");
  for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert"]) {
    if (url.searchParams.has(key)) throw new Error("EMPLOYMENT_POSTGRES_SSL_CONFIG_AMBIGUOUS");
  }
  const sslMode = env.EMPLOYMENT_POSTGRES_SSL_MODE?.trim() || "require";
  let ssl: PoolConfig["ssl"];
  if (sslMode === "disable") {
    if (!LOOPBACK_HOSTS.has(url.hostname) || env.EMPLOYMENT_ALLOW_INSECURE_LOOPBACK_POSTGRES !== "1") throw new Error("EMPLOYMENT_POSTGRES_TLS_REQUIRED");
    ssl = false;
  } else if (sslMode === "require") {
    const caPath = env.EMPLOYMENT_POSTGRES_CA_PATH?.trim();
    ssl = { rejectUnauthorized: true, ...(caPath ? { ca: readFileSync(caPath, "utf8") } : {}) };
  } else {
    throw new Error("EMPLOYMENT_POSTGRES_SSL_MODE_INVALID");
  }
  return {
    connectionString: url.toString(),
    ssl,
    max: integerSetting("EMPLOYMENT_POSTGRES_POOL_MAX", 10, 1, 50),
    connectionTimeoutMillis: integerSetting("EMPLOYMENT_POSTGRES_CONNECT_TIMEOUT_MS", 5_000, 500, 30_000),
    idleTimeoutMillis: integerSetting("EMPLOYMENT_POSTGRES_IDLE_TIMEOUT_MS", 10_000, 1_000, 120_000),
    statement_timeout: integerSetting("EMPLOYMENT_POSTGRES_STATEMENT_TIMEOUT_MS", 30_000, 1_000, 120_000),
    query_timeout: integerSetting("EMPLOYMENT_POSTGRES_QUERY_TIMEOUT_MS", 35_000, 1_000, 125_000),
    application_name: "guad-employment"
  };
}

function getPool() {
  if (pool) return pool;
  pool = new Pool(postgresConfig());
  pool.on("error", () => { roleSafety = null; });
  return pool;
}

async function ensureSafeRole() {
  if (!roleSafety) {
    roleSafety = (async () => {
      const client = await getPool().connect();
      try { return await assertEmploymentPostgresRole(client); }
      finally { client.release(); }
    })().catch((error) => {
      roleSafety = null;
      throw error;
    });
  }
  return roleSafety;
}

async function scoped<Result>(context: EmploymentContext, operation: (client: EmploymentPostgresClient) => Promise<Result>) {
  assertEmploymentPostgresContext(context);
  await ensureSafeRole();
  return withEmploymentPostgresScope(getPool(), context, operation);
}

function now() {
  return new Date().toISOString();
}

function retentionDeadline(days = 30) {
  return new Date(Date.now() + days * DAY_MS).toISOString();
}

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function asJson<T>(value: unknown): T {
  if (typeof value === "string") return JSON.parse(value) as T;
  return value as T;
}

function asIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rowsOf<Row extends QueryResultRow>(result: { rows: Row[] }) {
  return result.rows;
}

function normalizeProfile(value: unknown) {
  const parsed = CandidateProfileSchema.safeParse({ ...asJson<Record<string, unknown>>(value), attestedClaims: asJson<Record<string, unknown>>(value)?.attestedClaims ?? [] });
  return parsed.success ? parsed.data : null;
}

function normalizeSpec(value: unknown) {
  const parsed = ProductSpecSchema.safeParse(asJson<unknown>(value));
  return parsed.success ? parsed.data : null;
}

function normalizeResult(value: unknown) {
  const parsed = MatchResultSchema.safeParse(asJson<unknown>(value));
  return parsed.success ? parsed.data : null;
}

function normalizeCvWorkspace(value: unknown) {
  const parsed = CvWorkspaceSchema.safeParse(asJson<unknown>(value));
  return parsed.success ? parsed.data : null;
}

function normalizeCvVariant(value: unknown) {
  const parsed = CvVariantSchema.safeParse(asJson<unknown>(value));
  return parsed.success ? parsed.data : null;
}

function normalizeCvSuggestion(value: unknown) {
  const parsed = CvSuggestionSchema.safeParse(asJson<unknown>(value));
  return parsed.success ? parsed.data : null;
}

function normalizeCvExport(value: unknown) {
  const parsed = CvExportSchema.safeParse(asJson<unknown>(value));
  return parsed.success ? parsed.data : null;
}

function runFromRow(row: RunRow | undefined) {
  if (!row) return null;
  const parsed = MatchRunSchema.safeParse({
    id: row.id,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    productSpecId: row.product_spec_id,
    candidateProfileId: row.candidate_profile_id,
    candidateProfileVersion: row.candidate_profile_version,
    status: row.status,
    currentStep: row.current_step,
    completedSteps: asJson<unknown>(row.completed_steps),
    activeTools: asJson<unknown>(row.active_tools),
    resultIds: asJson<unknown>(row.result_ids),
    artifactIds: asJson<unknown>(row.artifact_ids),
    sourceSnapshotIds: asJson<unknown>(row.source_snapshot_ids),
    idempotencyKey: row.idempotency_key,
    attempt: row.attempt,
    budgetsUsed: asJson<unknown>(row.budgets_used),
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at),
    retentionDeadline: asIso(row.retention_deadline)
  });
  return parsed.success ? parsed.data : null;
}

function artifactFromRow(row: ArtifactRow | undefined) {
  if (!row) return null;
  const provenance = asJson<Record<string, unknown>>(row.provenance);
  const parsed = GeneratedArtifactSchema.safeParse({
    id: row.id,
    lineageId: row.lineage_id,
    parentArtifactId: row.parent_artifact_id,
    rollbackOfArtifactId: row.rollback_of_artifact_id,
    runId: row.run_id,
    tenantId: row.tenant_id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    type: row.artifact_type,
    version: row.artifact_version,
    content: row.content,
    sourceProfileVersion: provenance.sourceProfileVersion,
    matchResultVersion: provenance.matchResultVersion,
    allowedClaimIds: provenance.allowedClaimIds,
    promptTemplateVersion: provenance.promptTemplateVersion,
    modelIdentifier: provenance.modelIdentifier,
    toolPolicyVersion: provenance.toolPolicyVersion,
    generatedDiff: row.generated_diff,
    sentenceClaims: asJson<unknown>(row.sentence_claims),
    previewVersion: row.preview_version,
    approvalStatus: row.approval_status,
    createdAt: asIso(row.created_at),
    updatedAt: asIso(row.updated_at)
  });
  return parsed.success ? parsed.data : null;
}

function licenseForSource(sourceType: string): SourceSnapshot["licenseMetadata"] {
  if (/sirene|insee/i.test(sourceType)) return { name: "Licence Ouverte / Open Licence 2.0", url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/", status: "known" };
  if (/france\s*travail|offre d['’]?emploi/i.test(sourceType)) return { name: "Conditions d’utilisation des API France Travail", url: "https://francetravail.io/produits-partages/catalogue", status: "restricted" };
  return { name: "Licence non qualifiée — vérifier avant réutilisation", url: null, status: "unknown" };
}

function sourceSnapshotFromClaim(context: EmploymentContext, run: MatchRun, claim: MatchResult["evidence"][number]): SourceSnapshot {
  const snapshot = { kind: "normalized_evidence_fragment" as const, claimId: claim.id, claimType: claim.claimType, value: claim.value, evidenceFragment: claim.evidenceFragment, status: claim.status, validFrom: claim.validFrom, validTo: claim.validTo };
  return SourceSnapshotSchema.parse({ id: claim.sourceSnapshot, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, runId: run.id, entityId: claim.entityId, sourceType: claim.sourceType, sourceIdentifier: claim.sourceId, sourceUrl: claim.sourceUrl, licenseMetadata: licenseForSource(claim.sourceType), observedAt: claim.observedAt, contentHash: hash(JSON.stringify(snapshot)), snapshot, untrustedContent: true, retentionDeadline: run.retentionDeadline, createdAt: run.createdAt });
}

export async function postgresStorageIsReady() {
  try {
    await ensureSafeRole();
    const client = await getPool().connect();
    try {
      const result = await client.query<{ ready: boolean }>("SELECT to_regclass('employment_profiles') IS NOT NULL AND to_regclass('employment_runs') IS NOT NULL AS ready");
      return result.rows[0]?.ready === true;
    } finally { client.release(); }
  } catch {
    return false;
  }
}

export async function createPostgresProfile(context: EmploymentContext, profile: ProfileInput) {
  const id = profile.id ?? `profile_${randomUUID()}`;
  const timestamp = profile.createdAt ?? now();
  const result = CandidateProfileSchema.parse({ ...profile, id, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, version: profile.version ?? 1, createdAt: timestamp, updatedAt: profile.updatedAt ?? timestamp, retentionDeadline: profile.retentionDeadline ?? retentionDeadline(), sourceDocumentHash: profile.sourceDocumentHash ?? hash(profile.sourceDocumentRef) });
  await scoped(context, async (client) => {
    await client.query(`INSERT INTO employment_profiles(id, tenant_id, workspace_id, user_id, source_document_ref, source_document_hash, profile_version, structured_profile, confirmation_status, consent, redaction_report, retention_deadline, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11::jsonb,$12,$13,$14)`, [result.id, result.tenantId, result.workspaceId, result.userId, result.sourceDocumentRef, result.sourceDocumentHash, result.version, JSON.stringify(result), result.confirmationStatus, JSON.stringify(result.consent), JSON.stringify(result.redactionReport), result.retentionDeadline, result.createdAt, result.updatedAt]);
  });
  return result;
}

export async function getPostgresProfile(context: EmploymentContext, profileId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<{ structured_profile: unknown }>("SELECT structured_profile FROM employment_profiles WHERE id = $1 AND deleted_at IS NULL AND retention_deadline > now()", [profileId]);
    return result.rows[0] ? normalizeProfile(result.rows[0].structured_profile) : null;
  });
}

export async function listPostgresProfiles(context: EmploymentContext) {
  return scoped(context, async (client) => {
    const result = await client.query<{ structured_profile: unknown }>("SELECT structured_profile FROM employment_profiles WHERE deleted_at IS NULL AND retention_deadline > now() ORDER BY updated_at DESC");
    return result.rows.map((row) => normalizeProfile(row.structured_profile)).filter((profile): profile is NonNullable<ReturnType<typeof normalizeProfile>> => Boolean(profile));
  });
}

export async function updatePostgresProfile(context: EmploymentContext, profile: CandidateProfile) {
  if (profile.tenantId !== context.tenantId || profile.workspaceId !== context.workspaceId || profile.userId !== context.userId) return null;
  const updated = CandidateProfileSchema.parse({ ...profile, version: profile.version + 1, updatedAt: now(), retentionDeadline: retentionDeadline() });
  return scoped(context, async (client) => {
    const result = await client.query("UPDATE employment_profiles SET profile_version=$1, structured_profile=$2::jsonb, confirmation_status=$3, consent=$4::jsonb, redaction_report=$5::jsonb, updated_at=$6, retention_deadline=$7 WHERE id=$8 AND deleted_at IS NULL RETURNING id", [updated.version, JSON.stringify(updated), updated.confirmationStatus, JSON.stringify(updated.consent), JSON.stringify(updated.redactionReport), updated.updatedAt, updated.retentionDeadline, updated.id]);
    return result.rows.length === 1 ? updated : null;
  });
}

export async function createPostgresProductSpec(context: EmploymentContext, spec: SpecInput) {
  const result = ProductSpecSchema.parse({ ...(spec as ProductSpec), id: `spec_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, createdAt: now() });
  await scoped(context, async (client) => {
    await client.query("INSERT INTO employment_specs(id, tenant_id, workspace_id, user_id, candidate_profile_id, schema_version, spec, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)", [result.id, result.tenantId, result.workspaceId, result.userId, result.candidateProfileId, result.schemaVersion, JSON.stringify(result), result.createdAt]);
  });
  return result;
}

export async function getPostgresProductSpec(context: EmploymentContext, specId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<{ spec: unknown }>("SELECT spec FROM employment_specs WHERE id=$1", [specId]);
    return result.rows[0] ? normalizeSpec(result.rows[0].spec) : null;
  });
}

export async function createPostgresRun(context: EmploymentContext, run: RunInput, idempotencyKey: string, requestFingerprint: string | null = null) {
  return scoped(context, async (client) => {
    const existing = await client.query<RunRow>("SELECT * FROM employment_runs WHERE idempotency_key=$1", [idempotencyKey]);
    if (existing.rows[0]) {
      if (requestFingerprint && existing.rows[0].request_hash !== requestFingerprint) return { run: null, created: false, conflict: true };
      return { run: runFromRow(existing.rows[0]), created: false, conflict: false };
    }
    const timestamp = run.createdAt ?? now();
    const result = MatchRunSchema.parse({ ...run, id: run.id ?? `run_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, createdAt: timestamp, updatedAt: run.updatedAt ?? timestamp, retentionDeadline: run.retentionDeadline ?? retentionDeadline() });
    const requestHash = requestFingerprint ?? hash(`${idempotencyKey}:${JSON.stringify(result)}`);
    const inserted = await client.query<RunRow>(`INSERT INTO employment_runs(id, tenant_id, workspace_id, user_id, product_spec_id, candidate_profile_id, candidate_profile_version, status, current_step, completed_steps, active_tools, source_snapshot_ids, result_ids, artifact_ids, budgets_used, attempt, error_code, error_message, idempotency_key, request_hash, retention_deadline, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16,$17,$18,$19,$20,$21,$22,$23)
      ON CONFLICT (tenant_id, workspace_id, user_id, idempotency_key) DO NOTHING RETURNING *`, [result.id, result.tenantId, result.workspaceId, result.userId, result.productSpecId, result.candidateProfileId, result.candidateProfileVersion, result.status, result.currentStep, JSON.stringify(result.completedSteps), JSON.stringify(result.activeTools), JSON.stringify(result.sourceSnapshotIds), JSON.stringify(result.resultIds), JSON.stringify(result.artifactIds), JSON.stringify(result.budgetsUsed), result.attempt, result.errorCode, result.errorMessage, idempotencyKey, requestHash, result.retentionDeadline, result.createdAt, result.updatedAt]);
    if (inserted.rows[0]) return { run: runFromRow(inserted.rows[0]), created: true, conflict: false };
    const raced = await client.query<RunRow>("SELECT * FROM employment_runs WHERE idempotency_key=$1", [idempotencyKey]);
    if (!raced.rows[0] || raced.rows[0].request_hash !== requestHash) return { run: null, created: false, conflict: true };
    return { run: runFromRow(raced.rows[0]), created: false, conflict: false };
  });
}

export async function getPostgresRun(context: EmploymentContext, runId: string) {
  return scoped(context, async (client) => runFromRow(rowsOf(await client.query<RunRow>("SELECT * FROM employment_runs WHERE id=$1", [runId]))[0]));
}

export async function updatePostgresRun(context: EmploymentContext, run: MatchRun) {
  if (run.tenantId !== context.tenantId || run.workspaceId !== context.workspaceId || run.userId !== context.userId) return null;
  const updated = MatchRunSchema.parse({ ...run, updatedAt: now() });
  return scoped(context, async (client) => {
    const result = await client.query(`UPDATE employment_runs SET status=$1, current_step=$2, completed_steps=$3::jsonb, active_tools=$4::jsonb, source_snapshot_ids=$5::jsonb, result_ids=$6::jsonb, artifact_ids=$7::jsonb, budgets_used=$8::jsonb, attempt=$9, error_code=$10, error_message=$11, retention_deadline=$12, updated_at=$13 WHERE id=$14 RETURNING id`, [updated.status, updated.currentStep, JSON.stringify(updated.completedSteps), JSON.stringify(updated.activeTools), JSON.stringify(updated.sourceSnapshotIds), JSON.stringify(updated.resultIds), JSON.stringify(updated.artifactIds), JSON.stringify(updated.budgetsUsed), updated.attempt, updated.errorCode, updated.errorMessage, updated.retentionDeadline, updated.updatedAt, updated.id]);
    return result.rows.length === 1 ? updated : null;
  });
}

export async function savePostgresMatchResult(context: EmploymentContext, result: MatchResult) {
  return scoped(context, async (client) => {
    const run = runFromRow(rowsOf(await client.query<RunRow>("SELECT * FROM employment_runs WHERE id=$1", [result.runId]))[0]);
    if (!run) return null;
    const validated = MatchResultSchema.parse(result);
    const createdAt = now();
    await client.query(`INSERT INTO employment_match_results(id, tenant_id, workspace_id, user_id, run_id, company_id, establishment_id, result, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT (id) DO UPDATE SET result=EXCLUDED.result, company_id=EXCLUDED.company_id, establishment_id=EXCLUDED.establishment_id`, [validated.id, context.tenantId, context.workspaceId, context.userId, validated.runId, validated.companyId, validated.establishmentId, JSON.stringify(validated), createdAt]);
    for (const claim of validated.evidence) {
      const snapshot = sourceSnapshotFromClaim(context, run, claim);
      await client.query(`INSERT INTO employment_source_snapshots(id, tenant_id, workspace_id, user_id, run_id, entity_id, source_type, source_identifier, source_url, license_metadata, observed_at, content_hash, snapshot, untrusted_content, retention_deadline, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13::jsonb,true,$14,$15) ON CONFLICT (id) DO UPDATE SET snapshot=EXCLUDED.snapshot, content_hash=EXCLUDED.content_hash, observed_at=EXCLUDED.observed_at`, [snapshot.id, snapshot.tenantId, snapshot.workspaceId, snapshot.userId, snapshot.runId, snapshot.entityId, snapshot.sourceType, snapshot.sourceIdentifier, snapshot.sourceUrl, JSON.stringify(snapshot.licenseMetadata), snapshot.observedAt, snapshot.contentHash, JSON.stringify(snapshot.snapshot), snapshot.retentionDeadline, snapshot.createdAt]);
      await client.query(`INSERT INTO employment_evidence_claims(id, tenant_id, workspace_id, user_id, run_id, entity_id, entity_type, scope, claim_type, value, polarity, source_type, source_id, source_snapshot_id, source_url, observed_at, valid_from, valid_to, evidence_fragment, identity_confidence, claim_confidence, freshness, status, contradiction_links, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25) ON CONFLICT (id) DO UPDATE SET value=EXCLUDED.value, status=EXCLUDED.status, contradiction_links=EXCLUDED.contradiction_links`, [claim.id, context.tenantId, context.workspaceId, context.userId, validated.runId, claim.entityId, claim.entityType, claim.scope, claim.claimType, claim.value, claim.polarity, claim.sourceType, claim.sourceId, claim.sourceSnapshot, claim.sourceUrl, claim.observedAt, claim.validFrom, claim.validTo, claim.evidenceFragment, claim.identityConfidence, claim.claimConfidence, claim.freshness, claim.status, JSON.stringify(claim.contradictionLinks), createdAt]);
    }
    for (const signal of validated.signals) {
      await client.query(`INSERT INTO employment_market_signals(id, tenant_id, workspace_id, user_id, run_id, entity_id, signal_type, signal, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) ON CONFLICT (id) DO UPDATE SET signal=EXCLUDED.signal, signal_type=EXCLUDED.signal_type`, [signal.id, context.tenantId, context.workspaceId, context.userId, validated.runId, signal.entityId, signal.type, JSON.stringify(signal), createdAt]);
    }
    return validated;
  });
}

export async function recordPostgresRunStep(context: EmploymentContext, runId: string, name: string, status: "running" | "completed" | "failed", detail?: string, attempt = 0) {
  return scoped(context, async (client) => {
    const run = await client.query("SELECT 1 FROM employment_runs WHERE id=$1", [runId]);
    if (!run.rows.length) return null;
    const startedAt = now();
    const finishedAt = status === "running" ? null : startedAt;
    const id = `step_${runId}_${name}_${attempt}`;
    const result = await client.query<{ id: string; run_id: string; name: string; status: string; attempt: number; detail: string | null; started_at: Date | string; finished_at: Date | string | null }>(`INSERT INTO employment_run_steps(id, tenant_id, workspace_id, user_id, run_id, name, status, attempt, detail, started_at, finished_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (tenant_id, workspace_id, run_id, name, attempt) DO UPDATE SET status=EXCLUDED.status, detail=EXCLUDED.detail, finished_at=EXCLUDED.finished_at RETURNING id, run_id, name, status, attempt, detail, started_at, finished_at`, [id, context.tenantId, context.workspaceId, context.userId, runId, name, status, attempt, detail ?? null, startedAt, finishedAt]);
    const row = result.rows[0];
    return row ? { id: row.id, runId: row.run_id, name: row.name, status: row.status, attempt: row.attempt, detail: row.detail, startedAt: asIso(row.started_at), finishedAt: row.finished_at ? asIso(row.finished_at) : null } : null;
  });
}

export async function getPostgresRunSteps(context: EmploymentContext, runId: string) {
  return scoped(context, async (client) => {
    const run = await client.query("SELECT 1 FROM employment_runs WHERE id=$1", [runId]);
    if (!run.rows.length) return [];
    const result = await client.query<{ id: string; run_id: string; name: string; status: string; attempt: number; detail: string | null; started_at: Date | string; finished_at: Date | string | null }>("SELECT id, run_id, name, status, attempt, detail, started_at, finished_at FROM employment_run_steps WHERE run_id=$1 ORDER BY started_at ASC", [runId]);
    return result.rows.map((row) => ({ id: row.id, runId: row.run_id, name: row.name, status: row.status, attempt: row.attempt, detail: row.detail, startedAt: asIso(row.started_at), finishedAt: row.finished_at ? asIso(row.finished_at) : null }));
  });
}

export async function getPostgresMatchResults(context: EmploymentContext, runId: string) {
  return scoped(context, async (client) => {
    const run = await client.query("SELECT 1 FROM employment_runs WHERE id=$1", [runId]);
    if (!run.rows.length) return [];
    const result = await client.query<{ result: unknown }>("SELECT result FROM employment_match_results WHERE run_id=$1 ORDER BY created_at ASC", [runId]);
    return result.rows.map((row) => normalizeResult(row.result)).filter((row): row is MatchResult => Boolean(row));
  });
}

export async function getPostgresSourceSnapshots(context: EmploymentContext, runId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<{ id: string; tenant_id: string; workspace_id: string; user_id: string; run_id: string; entity_id: string; source_type: string; source_identifier: string; source_url: string | null; license_metadata: unknown; observed_at: Date | string; content_hash: string; snapshot: unknown; untrusted_content: boolean; retention_deadline: Date | string; created_at: Date | string }>("SELECT * FROM employment_source_snapshots WHERE run_id=$1 ORDER BY observed_at ASC, id ASC", [runId]);
    return result.rows.map((row) => SourceSnapshotSchema.safeParse({ id: row.id, tenantId: row.tenant_id, workspaceId: row.workspace_id, userId: row.user_id, runId: row.run_id, entityId: row.entity_id, sourceType: row.source_type, sourceIdentifier: row.source_identifier, sourceUrl: row.source_url, licenseMetadata: asJson<unknown>(row.license_metadata), observedAt: asIso(row.observed_at), contentHash: row.content_hash, snapshot: asJson<unknown>(row.snapshot), untrustedContent: row.untrusted_content, retentionDeadline: asIso(row.retention_deadline), createdAt: asIso(row.created_at) })).filter((row) => row.success).map((row) => row.data);
  });
}

export async function savePostgresArtifact(context: EmploymentContext, artifact: GeneratedArtifact) {
  if (artifact.tenantId !== context.tenantId || artifact.workspaceId !== context.workspaceId || artifact.userId !== context.userId) return null;
  const validated = GeneratedArtifactSchema.parse(artifact);
  return scoped(context, async (client) => {
    const run = await client.query("SELECT 1 FROM employment_runs WHERE id=$1", [validated.runId]);
    if (!run.rows.length) return null;
    const provenance = { sourceProfileVersion: validated.sourceProfileVersion, matchResultVersion: validated.matchResultVersion, allowedClaimIds: validated.allowedClaimIds, promptTemplateVersion: validated.promptTemplateVersion, modelIdentifier: validated.modelIdentifier, toolPolicyVersion: validated.toolPolicyVersion };
    await client.query(`INSERT INTO employment_artifacts(id, lineage_id, parent_artifact_id, rollback_of_artifact_id, tenant_id, workspace_id, user_id, run_id, artifact_type, artifact_version, content, provenance, generated_diff, sentence_claims, preview_version, approval_status, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14::jsonb,$15,$16,$17,$18) ON CONFLICT (id) DO UPDATE SET content=EXCLUDED.content, provenance=EXCLUDED.provenance, generated_diff=EXCLUDED.generated_diff, sentence_claims=EXCLUDED.sentence_claims, preview_version=EXCLUDED.preview_version, approval_status=EXCLUDED.approval_status, updated_at=EXCLUDED.updated_at`, [validated.id, validated.lineageId, validated.parentArtifactId, validated.rollbackOfArtifactId, validated.tenantId, validated.workspaceId, validated.userId, validated.runId, validated.type, validated.version, validated.content, JSON.stringify(provenance), validated.generatedDiff, JSON.stringify(validated.sentenceClaims), validated.previewVersion, validated.approvalStatus, validated.createdAt, validated.updatedAt]);
    return validated;
  });
}

export async function getPostgresArtifact(context: EmploymentContext, artifactId: string) {
  return scoped(context, async (client) => artifactFromRow(rowsOf(await client.query<ArtifactRow>("SELECT * FROM employment_artifacts WHERE id=$1", [artifactId]))[0]));
}

export async function getPostgresArtifactsForRun(context: EmploymentContext, runId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<ArtifactRow>("SELECT * FROM employment_artifacts WHERE run_id=$1 ORDER BY created_at ASC", [runId]);
    return result.rows.map((row) => artifactFromRow(row)).filter((row): row is GeneratedArtifact => Boolean(row));
  });
}

export async function getPostgresArtifactVersions(context: EmploymentContext, lineageId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<ArtifactRow>("SELECT * FROM employment_artifacts WHERE lineage_id=$1 ORDER BY artifact_version ASC", [lineageId]);
    return result.rows.map((row) => artifactFromRow(row)).filter((row): row is GeneratedArtifact => Boolean(row));
  });
}

export async function savePostgresApproval(context: EmploymentContext, artifactId: string, status: ApprovalRequest["status"], reason: string | null = null) {
  return scoped(context, async (client) => {
    const artifact = await client.query("SELECT 1 FROM employment_artifacts WHERE id=$1", [artifactId]);
    if (!artifact.rows.length) return null;
    const timestamp = now();
    const approval = ApprovalRequestSchema.parse({ id: `approval_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, artifactId, type: "artifact_approval", status, requestedAt: timestamp, decidedAt: status === "pending" ? null : timestamp, reason });
    await client.query("INSERT INTO employment_approvals(id, tenant_id, workspace_id, user_id, artifact_id, approval_type, status, reason, requested_at, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [approval.id, approval.tenantId, approval.workspaceId, approval.userId, approval.artifactId, approval.type, approval.status, approval.reason, approval.requestedAt, approval.decidedAt]);
    return approval;
  });
}

export async function getPostgresApprovals(context: EmploymentContext, artifactId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<{ id: string; tenant_id: string; workspace_id: string; user_id: string; artifact_id: string; approval_type: string; status: string; reason: string | null; requested_at: Date | string; decided_at: Date | string | null }>("SELECT * FROM employment_approvals WHERE artifact_id=$1 ORDER BY requested_at ASC", [artifactId]);
    return result.rows.map((row) => ApprovalRequestSchema.safeParse({ id: row.id, tenantId: row.tenant_id, workspaceId: row.workspace_id, userId: row.user_id, artifactId: row.artifact_id, type: row.approval_type, status: row.status, reason: row.reason, requestedAt: asIso(row.requested_at), decidedAt: row.decided_at ? asIso(row.decided_at) : null })).filter((row) => row.success).map((row) => row.data);
  });
}

export async function savePostgresShortlistEntry(context: EmploymentContext, runId: string, resultId: string, status: ShortlistEntry["status"], reason: string | null = null) {
  return scoped(context, async (client) => {
    const linked = await client.query<{ ready: boolean }>("SELECT EXISTS(SELECT 1 FROM employment_runs WHERE id=$1) AND EXISTS(SELECT 1 FROM employment_match_results WHERE id=$2 AND run_id=$1) AS ready", [runId, resultId]);
    if (!linked.rows[0]?.ready) return null;
    const existing = await client.query<{ id: string; created_at: Date | string }>("SELECT id, created_at FROM employment_shortlist WHERE run_id=$1 AND result_id=$2", [runId, resultId]);
    const timestamp = now();
    const entry = ShortlistEntrySchema.parse({ id: existing.rows[0]?.id ?? `shortlist_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, runId, resultId, status, reason, createdAt: existing.rows[0] ? asIso(existing.rows[0].created_at) : timestamp, updatedAt: timestamp });
    await client.query(`INSERT INTO employment_shortlist(id, tenant_id, workspace_id, user_id, run_id, result_id, status, reason, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (tenant_id, workspace_id, run_id, result_id) DO UPDATE SET status=EXCLUDED.status, reason=EXCLUDED.reason, updated_at=EXCLUDED.updated_at`, [entry.id, entry.tenantId, entry.workspaceId, entry.userId, entry.runId, entry.resultId, entry.status, entry.reason, entry.createdAt, entry.updatedAt]);
    return entry;
  });
}

export async function getPostgresShortlist(context: EmploymentContext, runId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<{ id: string; tenant_id: string; workspace_id: string; user_id: string; run_id: string; result_id: string; status: string; reason: string | null; created_at: Date | string; updated_at: Date | string }>("SELECT * FROM employment_shortlist WHERE run_id=$1 ORDER BY updated_at DESC", [runId]);
    return result.rows.map((row) => ShortlistEntrySchema.safeParse({ id: row.id, tenantId: row.tenant_id, workspaceId: row.workspace_id, userId: row.user_id, runId: row.run_id, resultId: row.result_id, status: row.status, reason: row.reason, createdAt: asIso(row.created_at), updatedAt: asIso(row.updated_at) })).filter((row) => row.success).map((row) => row.data);
  });
}

export async function logPostgresAudit(context: EmploymentContext, event: Omit<AuditEvent, "id" | "tenantId" | "workspaceId" | "userId" | "createdAt">) {
  const result = AuditEventSchema.parse({ ...event, id: `audit_${randomUUID()}`, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, createdAt: now() });
  await scoped(context, async (client) => {
    await client.query("INSERT INTO employment_audit_events(id, tenant_id, workspace_id, user_id, run_id, action, resource_type, resource_id, metadata, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)", [result.id, result.tenantId, result.workspaceId, result.userId, result.runId, result.action, result.resourceType, result.resourceId, JSON.stringify(result.metadata), result.createdAt]);
  });
  return result;
}

export async function createPostgresCvWorkspaceBundle(context: EmploymentContext, workspace: CvWorkspace, variant: CvVariant, suggestions: CvSuggestion[]) {
  const validatedWorkspace = CvWorkspaceSchema.parse(workspace);
  const validatedVariant = CvVariantSchema.parse(variant);
  const validatedSuggestions = suggestions.map((suggestion) => CvSuggestionSchema.parse(suggestion));
  if ([validatedWorkspace, validatedVariant, ...validatedSuggestions].some((value) => value.tenantId !== context.tenantId || value.workspaceId !== context.workspaceId || value.userId !== context.userId)) return null;
  if (validatedWorkspace.activeVariantId !== validatedVariant.id || validatedVariant.cvWorkspaceId !== validatedWorkspace.id || validatedSuggestions.some((suggestion) => suggestion.cvWorkspaceId !== validatedWorkspace.id || suggestion.sourceVariantId !== validatedVariant.id)) return null;
  return scoped(context, async (client) => {
    const profile = await client.query<{ profile_version: number }>("SELECT profile_version FROM employment_profiles WHERE id=$1 AND deleted_at IS NULL AND retention_deadline > now()", [validatedWorkspace.candidateProfileId]);
    if (profile.rows[0]?.profile_version !== validatedWorkspace.candidateProfileVersion) return null;
    await client.query(`INSERT INTO employment_cv_workspaces(id, tenant_id, workspace_id, user_id, candidate_profile_id, active_variant_id, status, workspace, retention_deadline, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`, [validatedWorkspace.id, validatedWorkspace.tenantId, validatedWorkspace.workspaceId, validatedWorkspace.userId, validatedWorkspace.candidateProfileId, validatedWorkspace.activeVariantId, validatedWorkspace.status, JSON.stringify(validatedWorkspace), validatedWorkspace.retentionDeadline, validatedWorkspace.createdAt, validatedWorkspace.updatedAt]);
    await client.query(`INSERT INTO employment_cv_variants(id, tenant_id, workspace_id, user_id, cv_workspace_id, lineage_id, variant_version, variant, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`, [validatedVariant.id, validatedVariant.tenantId, validatedVariant.workspaceId, validatedVariant.userId, validatedVariant.cvWorkspaceId, validatedVariant.lineageId, validatedVariant.version, JSON.stringify(validatedVariant), validatedVariant.createdAt]);
    for (const suggestion of validatedSuggestions) await client.query(`INSERT INTO employment_cv_suggestions(id, tenant_id, workspace_id, user_id, cv_workspace_id, source_variant_id, priority, status, suggestion, created_at, decided_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)`, [suggestion.id, suggestion.tenantId, suggestion.workspaceId, suggestion.userId, suggestion.cvWorkspaceId, suggestion.sourceVariantId, suggestion.priority, suggestion.status, JSON.stringify(suggestion), suggestion.createdAt, suggestion.decidedAt]);
    return { workspace: validatedWorkspace, variant: validatedVariant, suggestions: validatedSuggestions };
  });
}

export async function getPostgresCvWorkspaceBundle(context: EmploymentContext, cvWorkspaceId: string) {
  return scoped(context, async (client) => {
    const workspaceRow = await client.query<{ workspace: unknown }>("SELECT workspace FROM employment_cv_workspaces WHERE id=$1 AND retention_deadline > now()", [cvWorkspaceId]);
    const workspace = workspaceRow.rows[0] ? normalizeCvWorkspace(workspaceRow.rows[0].workspace) : null;
    if (!workspace) return null;
    const variantRows = await client.query<{ variant: unknown }>("SELECT variant FROM employment_cv_variants WHERE cv_workspace_id=$1 ORDER BY variant_version ASC", [cvWorkspaceId]);
    const variants = variantRows.rows.map((row) => normalizeCvVariant(row.variant)).filter((row): row is CvVariant => Boolean(row));
    const suggestionRows = await client.query<{ suggestion: unknown }>("SELECT suggestion FROM employment_cv_suggestions WHERE cv_workspace_id=$1 ORDER BY priority ASC, created_at ASC", [cvWorkspaceId]);
    const suggestions = suggestionRows.rows.map((row) => normalizeCvSuggestion(row.suggestion)).filter((row): row is CvSuggestion => Boolean(row));
    const exportRows = await client.query<{ export_record: unknown }>("SELECT export_record FROM employment_cv_exports WHERE cv_workspace_id=$1 ORDER BY created_at DESC", [cvWorkspaceId]);
    const exports = exportRows.rows.map((row) => normalizeCvExport(row.export_record)).filter((row): row is CvExport => Boolean(row));
    return { workspace, activeVariant: variants.find((variant) => variant.id === workspace.activeVariantId) ?? null, variants, suggestions, exports };
  });
}

export async function listPostgresCvWorkspaces(context: EmploymentContext) {
  return scoped(context, async (client) => {
    const rows = await client.query<{ workspace: unknown }>("SELECT workspace FROM employment_cv_workspaces WHERE retention_deadline > now() AND status <> 'deleted' ORDER BY updated_at DESC");
    return rows.rows.map((row) => normalizeCvWorkspace(row.workspace)).filter((row): row is CvWorkspace => Boolean(row));
  });
}

export async function savePostgresCvVariantRevision(context: EmploymentContext, workspace: CvWorkspace, variant: CvVariant, suggestions: CvSuggestion[], expectedActiveVariantId: string) {
  const validatedWorkspace = CvWorkspaceSchema.parse(workspace);
  const validatedVariant = CvVariantSchema.parse(variant);
  const validatedSuggestions = suggestions.map((suggestion) => CvSuggestionSchema.parse(suggestion));
  if ([validatedWorkspace, validatedVariant, ...validatedSuggestions].some((value) => value.tenantId !== context.tenantId || value.workspaceId !== context.workspaceId || value.userId !== context.userId)) return { status: "scope_violation" as const, bundle: null };
  if (validatedWorkspace.activeVariantId !== validatedVariant.id || validatedVariant.cvWorkspaceId !== validatedWorkspace.id || validatedVariant.parentVariantId !== expectedActiveVariantId) return { status: "invalid" as const, bundle: null };
  return scoped(context, async (client) => {
    const current = await client.query<{ active_variant_id: string | null }>("SELECT active_variant_id FROM employment_cv_workspaces WHERE id=$1 FOR UPDATE", [validatedWorkspace.id]);
    if (!current.rows[0] || current.rows[0].active_variant_id !== expectedActiveVariantId) return { status: "version_conflict" as const, bundle: null };
    await client.query(`INSERT INTO employment_cv_variants(id, tenant_id, workspace_id, user_id, cv_workspace_id, lineage_id, variant_version, variant, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`, [validatedVariant.id, validatedVariant.tenantId, validatedVariant.workspaceId, validatedVariant.userId, validatedVariant.cvWorkspaceId, validatedVariant.lineageId, validatedVariant.version, JSON.stringify(validatedVariant), validatedVariant.createdAt]);
    for (const suggestion of validatedSuggestions) await client.query("UPDATE employment_cv_suggestions SET status=$1, suggestion=$2::jsonb, decided_at=$3 WHERE id=$4 AND cv_workspace_id=$5", [suggestion.status, JSON.stringify(suggestion), suggestion.decidedAt, suggestion.id, validatedWorkspace.id]);
    await client.query("UPDATE employment_cv_workspaces SET active_variant_id=$1, status=$2, workspace=$3::jsonb, retention_deadline=$4, updated_at=$5 WHERE id=$6", [validatedWorkspace.activeVariantId, validatedWorkspace.status, JSON.stringify(validatedWorkspace), validatedWorkspace.retentionDeadline, validatedWorkspace.updatedAt, validatedWorkspace.id]);
    return { status: "saved" as const, bundle: { workspace: validatedWorkspace, variant: validatedVariant, suggestions: validatedSuggestions } };
  });
}

export async function savePostgresCvExportRecord(context: EmploymentContext, cvExport: CvExport) {
  const validated = CvExportSchema.parse(cvExport);
  if (validated.tenantId !== context.tenantId || validated.workspaceId !== context.workspaceId || validated.userId !== context.userId) return null;
  return scoped(context, async (client) => {
    const variant = await client.query("SELECT 1 FROM employment_cv_variants WHERE id=$1 AND cv_workspace_id=$2", [validated.variantId, validated.cvWorkspaceId]);
    if (!variant.rows.length) return null;
    await client.query(`INSERT INTO employment_cv_exports(id, tenant_id, workspace_id, user_id, cv_workspace_id, variant_id, export_record, status, created_at, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`, [validated.id, validated.tenantId, validated.workspaceId, validated.userId, validated.cvWorkspaceId, validated.variantId, JSON.stringify(validated), validated.status, validated.createdAt, validated.expiresAt]);
    return validated;
  });
}

export async function deletePostgresCvWorkspace(context: EmploymentContext, cvWorkspaceId: string) {
  return scoped(context, async (client) => {
    const deleted = await client.query("DELETE FROM employment_cv_workspaces WHERE id=$1 RETURNING id", [cvWorkspaceId]);
    return deleted.rows.length === 1;
  });
}

export async function savePostgresEmploymentApplication(context: EmploymentContext, application: EmploymentApplication) {
  const validated = EmploymentApplicationSchema.parse(application);
  if (validated.tenantId !== context.tenantId || validated.workspaceId !== context.workspaceId || validated.userId !== context.userId) return null;
  return scoped(context, async (client) => {
    const cvWorkspace = await client.query("SELECT 1 FROM employment_cv_workspaces WHERE id=$1", [validated.cvWorkspaceId]);
    if (!cvWorkspace.rows.length) return null;
    await client.query(`INSERT INTO employment_applications(id, tenant_id, workspace_id, user_id, cv_workspace_id, status, application, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
      ON CONFLICT(tenant_id, workspace_id, user_id, cv_workspace_id) DO UPDATE SET status=excluded.status, application=excluded.application, updated_at=excluded.updated_at`, [validated.id, validated.tenantId, validated.workspaceId, validated.userId, validated.cvWorkspaceId, validated.status, JSON.stringify(validated), validated.createdAt, validated.updatedAt]);
    return validated;
  });
}

export async function getPostgresEmploymentApplication(context: EmploymentContext, applicationId: string) {
  return scoped(context, async (client) => {
    const result = await client.query<{ application: unknown }>("SELECT application FROM employment_applications WHERE id=$1", [applicationId]);
    const parsed = EmploymentApplicationSchema.safeParse(result.rows[0]?.application);
    return parsed.success ? parsed.data : null;
  });
}

export async function listPostgresEmploymentApplications(context: EmploymentContext) {
  return scoped(context, async (client) => {
    const result = await client.query<{ application: unknown }>("SELECT application FROM employment_applications ORDER BY updated_at DESC");
    return result.rows.map((row) => EmploymentApplicationSchema.safeParse(row.application)).filter((parsed) => parsed.success).map((parsed) => parsed.data);
  });
}

export async function savePostgresEmploymentBillingEntitlement(context: EmploymentContext, entitlement: EmploymentBillingEntitlement) {
  const validated = EmploymentBillingEntitlementSchema.parse(entitlement);
  if (validated.tenantId !== context.tenantId || validated.workspaceId !== context.workspaceId || validated.userId !== context.userId) return null;
  return scoped(context, async (client) => {
    await client.query(`INSERT INTO employment_billing_entitlements(id, tenant_id, workspace_id, user_id, status, entitlement, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
      ON CONFLICT(tenant_id, workspace_id, user_id) DO UPDATE SET status=excluded.status, entitlement=excluded.entitlement, updated_at=excluded.updated_at`, [validated.id, validated.tenantId, validated.workspaceId, validated.userId, validated.status, JSON.stringify(validated), validated.updatedAt]);
    return validated;
  });
}

export async function getPostgresEmploymentBillingEntitlement(context: EmploymentContext) {
  return scoped(context, async (client) => {
    const result = await client.query<{ entitlement: unknown }>("SELECT entitlement FROM employment_billing_entitlements WHERE tenant_id=$1 AND workspace_id=$2 AND user_id=$3", [context.tenantId, context.workspaceId, context.userId]);
    const parsed = EmploymentBillingEntitlementSchema.safeParse(result.rows[0]?.entitlement);
    return parsed.success ? parsed.data : null;
  });
}

export async function getPostgresIdempotentResponse(context: EmploymentContext, operation: string, idempotencyKey: string, requestFingerprint: string) {
  return scoped(context, async (client) => {
    await client.query("DELETE FROM employment_idempotency WHERE expires_at <= now()");
    const result = await client.query<{ response: unknown; status_code: number; request_hash: string }>("SELECT response, status_code, request_hash FROM employment_idempotency WHERE operation=$1 AND idempotency_key=$2", [operation, idempotencyKey]);
    const row = result.rows[0];
    if (!row) return null;
    if (row.request_hash !== requestFingerprint) return { body: null, status: 409, conflict: true as const };
    return { body: asJson<Record<string, unknown>>(row.response), status: row.status_code, conflict: false as const };
  });
}

export async function savePostgresIdempotentResponse(context: EmploymentContext, operation: string, idempotencyKey: string, requestFingerprint: string, body: Record<string, unknown>, status: number) {
  const createdAt = now();
  await scoped(context, async (client) => {
    await client.query(`INSERT INTO employment_idempotency(tenant_id, workspace_id, user_id, operation, idempotency_key, request_hash, response, status_code, created_at, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10) ON CONFLICT (tenant_id, workspace_id, user_id, operation, idempotency_key) DO NOTHING`, [context.tenantId, context.workspaceId, context.userId, operation, idempotencyKey, requestFingerprint, JSON.stringify(body), status, createdAt, new Date(Date.parse(createdAt) + DAY_MS).toISOString()]);
  });
  return { body, status };
}

export async function consumePostgresRateLimit(context: EmploymentContext, operation: string, limit: number, windowMs: number, currentTime = Date.now()) {
  const windowStartMs = Math.floor(currentTime / windowMs) * windowMs;
  const windowStart = new Date(windowStartMs).toISOString();
  const resetAt = new Date(windowStartMs + windowMs).toISOString();
  return scoped(context, async (client) => {
    await client.query("DELETE FROM employment_rate_limits WHERE expires_at <= now()");
    const result = await client.query<{ request_count: number }>(`INSERT INTO employment_rate_limits(tenant_id, workspace_id, user_id, operation, window_start, request_count, expires_at)
      VALUES ($1,$2,$3,$4,$5,1,$6) ON CONFLICT (tenant_id, workspace_id, user_id, operation, window_start) DO UPDATE SET request_count=employment_rate_limits.request_count+1, expires_at=EXCLUDED.expires_at RETURNING request_count`, [context.tenantId, context.workspaceId, context.userId, operation, windowStart, resetAt]);
    const count = result.rows[0]?.request_count ?? limit + 1;
    return { allowed: count <= limit, limit, remaining: Math.max(0, limit - count), resetAt, retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(resetAt) - currentTime) / 1000)) };
  });
}

export async function exportPostgresProfileData(context: EmploymentContext, profileId: string) {
  return scoped(context, async (client) => {
    const profileRow = await client.query<{ structured_profile: unknown }>("SELECT structured_profile FROM employment_profiles WHERE id=$1 AND deleted_at IS NULL AND retention_deadline > now()", [profileId]);
    const profile = profileRow.rows[0] ? normalizeProfile(profileRow.rows[0].structured_profile) : null;
    if (!profile) return null;
    const runRows = await client.query<RunRow>("SELECT * FROM employment_runs WHERE candidate_profile_id=$1 ORDER BY created_at ASC", [profileId]);
    const runs = runRows.rows.map((row) => runFromRow(row)).filter((row): row is MatchRun => Boolean(row));
    const runIds = runs.map((run) => run.id);
    const cvWorkspaceRows = await client.query<{ id: string; workspace: unknown }>("SELECT id, workspace FROM employment_cv_workspaces WHERE candidate_profile_id=$1 ORDER BY created_at ASC", [profileId]);
    const cvWorkspaceIds = cvWorkspaceRows.rows.map((row) => row.id);
    const cvVariantRows = cvWorkspaceIds.length ? await client.query<{ cv_workspace_id: string; variant: unknown }>("SELECT cv_workspace_id, variant FROM employment_cv_variants WHERE cv_workspace_id=ANY($1::text[]) ORDER BY variant_version ASC", [cvWorkspaceIds]) : { rows: [] };
    const cvSuggestionRows = cvWorkspaceIds.length ? await client.query<{ cv_workspace_id: string; suggestion: unknown }>("SELECT cv_workspace_id, suggestion FROM employment_cv_suggestions WHERE cv_workspace_id=ANY($1::text[]) ORDER BY priority ASC, created_at ASC", [cvWorkspaceIds]) : { rows: [] };
    const cvExportRows = cvWorkspaceIds.length ? await client.query<{ cv_workspace_id: string; export_record: unknown }>("SELECT cv_workspace_id, export_record FROM employment_cv_exports WHERE cv_workspace_id=ANY($1::text[]) ORDER BY created_at ASC", [cvWorkspaceIds]) : { rows: [] };
    const cvWorkspaces = cvWorkspaceRows.rows.map((row) => {
      const workspace = normalizeCvWorkspace(row.workspace);
      if (!workspace) return null;
      const variants = cvVariantRows.rows.filter((item) => item.cv_workspace_id === row.id).map((item) => normalizeCvVariant(item.variant)).filter((item): item is CvVariant => Boolean(item));
      const suggestions = cvSuggestionRows.rows.filter((item) => item.cv_workspace_id === row.id).map((item) => normalizeCvSuggestion(item.suggestion)).filter((item): item is CvSuggestion => Boolean(item));
      const exports = cvExportRows.rows.filter((item) => item.cv_workspace_id === row.id).map((item) => normalizeCvExport(item.export_record)).filter((item): item is CvExport => Boolean(item));
      return { workspace, activeVariant: variants.find((variant) => variant.id === workspace.activeVariantId) ?? null, variants, suggestions, exports };
    }).filter((item): item is NonNullable<typeof item> => Boolean(item));
    const applicationRows = cvWorkspaceIds.length ? await client.query<{ application: unknown }>("SELECT application FROM employment_applications WHERE cv_workspace_id=ANY($1::text[]) ORDER BY updated_at DESC", [cvWorkspaceIds]) : { rows: [] };
    const applications = applicationRows.rows.map((row) => EmploymentApplicationSchema.safeParse(row.application)).filter((row) => row.success).map((row) => row.data);
    const billingRow = await client.query<{ entitlement: unknown }>("SELECT entitlement FROM employment_billing_entitlements ORDER BY updated_at DESC LIMIT 1");
    const billingEntitlementResult = EmploymentBillingEntitlementSchema.safeParse(billingRow.rows[0]?.entitlement);
    const billingEntitlement = billingEntitlementResult.success ? billingEntitlementResult.data : null;
    if (!runIds.length) return { profile, runs, results: [], sourceSnapshots: [], artifacts: [], approvals: [], shortlist: [], cvWorkspaces, applications, billingEntitlement };
    const resultRows = await client.query<{ result: unknown }>("SELECT result FROM employment_match_results WHERE run_id=ANY($1::text[]) ORDER BY created_at ASC", [runIds]);
    const results = resultRows.rows.map((row) => normalizeResult(row.result)).filter((row): row is MatchResult => Boolean(row));
    const artifactRows = await client.query<ArtifactRow>("SELECT * FROM employment_artifacts WHERE run_id=ANY($1::text[]) ORDER BY created_at ASC", [runIds]);
    const artifacts = artifactRows.rows.map((row) => artifactFromRow(row)).filter((row): row is GeneratedArtifact => Boolean(row));
    const approvalRows = artifacts.length ? await client.query<{ id: string; tenant_id: string; workspace_id: string; user_id: string; artifact_id: string; approval_type: string; status: string; reason: string | null; requested_at: Date | string; decided_at: Date | string | null }>("SELECT * FROM employment_approvals WHERE artifact_id=ANY($1::text[]) ORDER BY requested_at ASC", [artifacts.map((artifact) => artifact.id)]) : { rows: [] };
    const approvals = approvalRows.rows.map((row) => ApprovalRequestSchema.safeParse({ id: row.id, tenantId: row.tenant_id, workspaceId: row.workspace_id, userId: row.user_id, artifactId: row.artifact_id, type: row.approval_type, status: row.status, reason: row.reason, requestedAt: asIso(row.requested_at), decidedAt: row.decided_at ? asIso(row.decided_at) : null })).filter((row) => row.success).map((row) => row.data);
    const shortlistRows = await client.query<{ id: string; tenant_id: string; workspace_id: string; user_id: string; run_id: string; result_id: string; status: string; reason: string | null; created_at: Date | string; updated_at: Date | string }>("SELECT * FROM employment_shortlist WHERE run_id=ANY($1::text[]) ORDER BY updated_at DESC", [runIds]);
    const shortlist = shortlistRows.rows.map((row) => ShortlistEntrySchema.safeParse({ id: row.id, tenantId: row.tenant_id, workspaceId: row.workspace_id, userId: row.user_id, runId: row.run_id, resultId: row.result_id, status: row.status, reason: row.reason, createdAt: asIso(row.created_at), updatedAt: asIso(row.updated_at) })).filter((row) => row.success).map((row) => row.data);
    const snapshotRows = await client.query<{ id: string; tenant_id: string; workspace_id: string; user_id: string; run_id: string; entity_id: string; source_type: string; source_identifier: string; source_url: string | null; license_metadata: unknown; observed_at: Date | string; content_hash: string; snapshot: unknown; untrusted_content: boolean; retention_deadline: Date | string; created_at: Date | string }>("SELECT * FROM employment_source_snapshots WHERE run_id=ANY($1::text[]) ORDER BY observed_at ASC", [runIds]);
    const sourceSnapshots = snapshotRows.rows.map((row) => SourceSnapshotSchema.safeParse({ id: row.id, tenantId: row.tenant_id, workspaceId: row.workspace_id, userId: row.user_id, runId: row.run_id, entityId: row.entity_id, sourceType: row.source_type, sourceIdentifier: row.source_identifier, sourceUrl: row.source_url, licenseMetadata: asJson<unknown>(row.license_metadata), observedAt: asIso(row.observed_at), contentHash: row.content_hash, snapshot: asJson<unknown>(row.snapshot), untrustedContent: row.untrusted_content, retentionDeadline: asIso(row.retention_deadline), createdAt: asIso(row.created_at) })).filter((row) => row.success).map((row) => row.data);
    return { profile, runs, results, sourceSnapshots, artifacts, approvals, shortlist, cvWorkspaces, applications, billingEntitlement };
  });
}

export async function deletePostgresProfileData(context: EmploymentContext, profileId: string) {
  return scoped(context, async (client) => {
    const profile = await client.query("SELECT 1 FROM employment_profiles WHERE id=$1 AND deleted_at IS NULL AND retention_deadline > now()", [profileId]);
    if (!profile.rows.length) return false;
    await client.query("DELETE FROM employment_audit_events WHERE resource_id=$1 OR run_id IN (SELECT id FROM employment_runs WHERE candidate_profile_id=$1)", [profileId]);
    await client.query("DELETE FROM employment_idempotency WHERE response::text LIKE $1", [`%${profileId}%`]);
    const deleted = await client.query("DELETE FROM employment_profiles WHERE id=$1 RETURNING id", [profileId]);
    return deleted.rows.length === 1;
  });
}

export async function closeEmploymentPostgresPoolForTests() {
  if (env.NODE_ENV !== "test") throw new Error("Test-only pool close is disabled outside NODE_ENV=test");
  const current = pool;
  pool = null;
  roleSafety = null;
  if (current) await current.end();
}
