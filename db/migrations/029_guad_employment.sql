-- GUAD Employment v2 durable private-data contract.
-- IDs are TEXT because runtime IDs are namespaced (profile_*, run-*, anonymous:*).
-- Raw CV bytes and raw CV text must never be stored in these tables.

CREATE TABLE IF NOT EXISTS employment_profiles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  source_document_ref TEXT NOT NULL,
  source_document_hash TEXT,
  profile_version INTEGER NOT NULL CHECK (profile_version > 0),
  structured_profile JSONB NOT NULL,
  confirmation_status TEXT NOT NULL CHECK (confirmation_status IN ('draft', 'awaiting_confirmation', 'confirmed', 'expired', 'deleted')),
  consent JSONB NOT NULL,
  redaction_report JSONB NOT NULL,
  retention_deadline TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS employment_specs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  candidate_profile_id TEXT NOT NULL REFERENCES employment_profiles(id) ON DELETE CASCADE,
  schema_version TEXT NOT NULL,
  spec JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employment_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  product_spec_id TEXT NOT NULL REFERENCES employment_specs(id) ON DELETE CASCADE,
  candidate_profile_id TEXT NOT NULL REFERENCES employment_profiles(id) ON DELETE CASCADE,
  candidate_profile_version INTEGER NOT NULL CHECK (candidate_profile_version > 0),
  status TEXT NOT NULL,
  current_step TEXT NOT NULL,
  completed_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  active_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_snapshot_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  result_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  artifact_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  budgets_used JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 5),
  error_code TEXT,
  error_message TEXT,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  retention_deadline TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, user_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS employment_source_snapshots (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_identifier TEXT NOT NULL,
  source_url TEXT,
  license_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  observed_at TIMESTAMPTZ NOT NULL,
  content_hash TEXT NOT NULL,
  snapshot JSONB NOT NULL,
  untrusted_content BOOLEAN NOT NULL DEFAULT true,
  retention_deadline TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employment_evidence_claims (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  scope TEXT NOT NULL,
  claim_type TEXT NOT NULL,
  value TEXT NOT NULL,
  polarity TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_snapshot_id TEXT NOT NULL,
  source_url TEXT,
  observed_at TIMESTAMPTZ NOT NULL,
  valid_from TIMESTAMPTZ,
  valid_to TIMESTAMPTZ,
  evidence_fragment TEXT NOT NULL,
  identity_confidence NUMERIC(5, 4) NOT NULL CHECK (identity_confidence BETWEEN 0 AND 1),
  claim_confidence NUMERIC(5, 4) NOT NULL CHECK (claim_confidence BETWEEN 0 AND 1),
  freshness NUMERIC(5, 4) NOT NULL CHECK (freshness BETWEEN 0 AND 1),
  status TEXT NOT NULL,
  contradiction_links JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employment_market_signals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  signal_type TEXT NOT NULL,
  signal JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employment_match_results (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL,
  establishment_id TEXT,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employment_run_steps (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled')),
  attempt INTEGER NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 5),
  detail TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  UNIQUE (tenant_id, workspace_id, run_id, name, attempt)
);

CREATE TABLE IF NOT EXISTS employment_artifacts (
  id TEXT PRIMARY KEY,
  lineage_id TEXT NOT NULL,
  parent_artifact_id TEXT REFERENCES employment_artifacts(id) ON DELETE SET NULL,
  rollback_of_artifact_id TEXT REFERENCES employment_artifacts(id) ON DELETE SET NULL,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  artifact_type TEXT NOT NULL CHECK (artifact_type IN ('tailored_cv', 'outreach_draft', 'seven_day_plan')),
  artifact_version INTEGER NOT NULL CHECK (artifact_version > 0),
  content TEXT NOT NULL,
  provenance JSONB NOT NULL,
  generated_diff TEXT NOT NULL,
  sentence_claims JSONB NOT NULL DEFAULT '[]'::jsonb,
  preview_version TEXT NOT NULL,
  approval_status TEXT NOT NULL CHECK (approval_status IN ('draft', 'approved', 'rejected', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, lineage_id, artifact_version)
);

CREATE TABLE IF NOT EXISTS employment_approvals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL REFERENCES employment_artifacts(id) ON DELETE CASCADE,
  approval_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  reason TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS employment_shortlist (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES employment_runs(id) ON DELETE CASCADE,
  result_id TEXT NOT NULL REFERENCES employment_match_results(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('saved', 'rejected')),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, run_id, result_id)
);

CREATE TABLE IF NOT EXISTS employment_audit_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT REFERENCES employment_runs(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employment_idempotency (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  response JSONB NOT NULL,
  status_code INTEGER NOT NULL CHECK (status_code BETWEEN 100 AND 599),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, user_id, operation, idempotency_key)
);

CREATE TABLE IF NOT EXISTS employment_rate_limits (
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, workspace_id, user_id, operation, window_start)
);

CREATE INDEX IF NOT EXISTS employment_profiles_scope_idx ON employment_profiles(tenant_id, workspace_id, user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS employment_claims_entity_idx ON employment_evidence_claims(tenant_id, workspace_id, entity_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS employment_snapshots_run_idx ON employment_source_snapshots(tenant_id, workspace_id, run_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS employment_runs_scope_idx ON employment_runs(tenant_id, workspace_id, user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS employment_results_run_idx ON employment_match_results(tenant_id, workspace_id, run_id, created_at);
CREATE INDEX IF NOT EXISTS employment_run_steps_scope_idx ON employment_run_steps(tenant_id, workspace_id, run_id, started_at);
CREATE INDEX IF NOT EXISTS employment_artifacts_scope_idx ON employment_artifacts(tenant_id, workspace_id, run_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS employment_approvals_scope_idx ON employment_approvals(tenant_id, workspace_id, artifact_id, requested_at);
CREATE INDEX IF NOT EXISTS employment_shortlist_scope_idx ON employment_shortlist(tenant_id, workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS employment_idempotency_expiry_idx ON employment_idempotency(expires_at);
CREATE INDEX IF NOT EXISTS employment_rate_limits_expiry_idx ON employment_rate_limits(expires_at);

CREATE OR REPLACE FUNCTION guad_employment_tenant_id() RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '') $$;

CREATE OR REPLACE FUNCTION guad_employment_workspace_id() RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.workspace_id', true), '') $$;

CREATE OR REPLACE FUNCTION guad_employment_user_id() RETURNS TEXT
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT NULLIF(current_setting('app.user_id', true), '') $$;

ALTER TABLE employment_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_profiles FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_profiles FROM PUBLIC;
DROP POLICY IF EXISTS employment_profiles_scope_policy ON employment_profiles;
CREATE POLICY employment_profiles_scope_policy ON employment_profiles
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_specs ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_specs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_specs FROM PUBLIC;
DROP POLICY IF EXISTS employment_specs_scope_policy ON employment_specs;
CREATE POLICY employment_specs_scope_policy ON employment_specs
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_runs FROM PUBLIC;
DROP POLICY IF EXISTS employment_runs_scope_policy ON employment_runs;
CREATE POLICY employment_runs_scope_policy ON employment_runs
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_source_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_source_snapshots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_source_snapshots FROM PUBLIC;
DROP POLICY IF EXISTS employment_source_snapshots_scope_policy ON employment_source_snapshots;
CREATE POLICY employment_source_snapshots_scope_policy ON employment_source_snapshots
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_evidence_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_evidence_claims FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_evidence_claims FROM PUBLIC;
DROP POLICY IF EXISTS employment_evidence_claims_scope_policy ON employment_evidence_claims;
CREATE POLICY employment_evidence_claims_scope_policy ON employment_evidence_claims
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_market_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_market_signals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_market_signals FROM PUBLIC;
DROP POLICY IF EXISTS employment_market_signals_scope_policy ON employment_market_signals;
CREATE POLICY employment_market_signals_scope_policy ON employment_market_signals
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_match_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_match_results FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_match_results FROM PUBLIC;
DROP POLICY IF EXISTS employment_match_results_scope_policy ON employment_match_results;
CREATE POLICY employment_match_results_scope_policy ON employment_match_results
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_run_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_run_steps FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_run_steps FROM PUBLIC;
DROP POLICY IF EXISTS employment_run_steps_scope_policy ON employment_run_steps;
CREATE POLICY employment_run_steps_scope_policy ON employment_run_steps
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_artifacts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_artifacts FROM PUBLIC;
DROP POLICY IF EXISTS employment_artifacts_scope_policy ON employment_artifacts;
CREATE POLICY employment_artifacts_scope_policy ON employment_artifacts
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_approvals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_approvals FROM PUBLIC;
DROP POLICY IF EXISTS employment_approvals_scope_policy ON employment_approvals;
CREATE POLICY employment_approvals_scope_policy ON employment_approvals
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_shortlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_shortlist FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_shortlist FROM PUBLIC;
DROP POLICY IF EXISTS employment_shortlist_scope_policy ON employment_shortlist;
CREATE POLICY employment_shortlist_scope_policy ON employment_shortlist
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_audit_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_audit_events FROM PUBLIC;
DROP POLICY IF EXISTS employment_audit_events_scope_policy ON employment_audit_events;
CREATE POLICY employment_audit_events_scope_policy ON employment_audit_events
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_idempotency FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_idempotency FROM PUBLIC;
DROP POLICY IF EXISTS employment_idempotency_scope_policy ON employment_idempotency;
CREATE POLICY employment_idempotency_scope_policy ON employment_idempotency
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

ALTER TABLE employment_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_rate_limits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_rate_limits FROM PUBLIC;
DROP POLICY IF EXISTS employment_rate_limits_scope_policy ON employment_rate_limits;
CREATE POLICY employment_rate_limits_scope_policy ON employment_rate_limits
  FOR ALL
  USING (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  )
  WITH CHECK (
    tenant_id = guad_employment_tenant_id()
    AND workspace_id = guad_employment_workspace_id()
    AND user_id = guad_employment_user_id()
  );

-- Deliberately no GRANT here: deployment must grant only the required DML privileges
-- to a non-owner, NOBYPASSRLS application role after setting app.tenant_id,
-- app.workspace_id and app.user_id for every transaction.
