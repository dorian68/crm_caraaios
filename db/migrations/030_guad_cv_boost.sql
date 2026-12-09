BEGIN;

CREATE TABLE IF NOT EXISTS employment_cv_workspaces (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  candidate_profile_id TEXT NOT NULL REFERENCES employment_profiles(id) ON DELETE CASCADE,
  active_variant_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('onboarding', 'active', 'export_ready', 'archived', 'deleted')),
  workspace JSONB NOT NULL CHECK (jsonb_typeof(workspace) = 'object'),
  retention_deadline TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS employment_cv_workspaces_scope_idx
  ON employment_cv_workspaces(tenant_id, workspace_id, user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS employment_cv_variants (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
  lineage_id TEXT NOT NULL,
  variant_version INTEGER NOT NULL CHECK (variant_version > 0),
  variant JSONB NOT NULL CHECK (jsonb_typeof(variant) = 'object'),
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE(cv_workspace_id, variant_version)
);

CREATE INDEX IF NOT EXISTS employment_cv_variants_scope_idx
  ON employment_cv_variants(tenant_id, workspace_id, user_id, cv_workspace_id, variant_version DESC);

CREATE TABLE IF NOT EXISTS employment_cv_suggestions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
  source_variant_id TEXT NOT NULL REFERENCES employment_cv_variants(id) ON DELETE CASCADE,
  priority INTEGER NOT NULL CHECK (priority BETWEEN 1 AND 3),
  status TEXT NOT NULL CHECK (status IN ('open', 'accepted', 'modified', 'rejected', 'ignored')),
  suggestion JSONB NOT NULL CHECK (jsonb_typeof(suggestion) = 'object'),
  created_at TIMESTAMPTZ NOT NULL,
  decided_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS employment_cv_suggestions_scope_idx
  ON employment_cv_suggestions(tenant_id, workspace_id, user_id, cv_workspace_id, priority, created_at);

CREATE TABLE IF NOT EXISTS employment_cv_exports (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
  variant_id TEXT NOT NULL REFERENCES employment_cv_variants(id) ON DELETE CASCADE,
  export_record JSONB NOT NULL CHECK (jsonb_typeof(export_record) = 'object'),
  status TEXT NOT NULL CHECK (status IN ('prepared', 'downloaded', 'expired', 'failed')),
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS employment_cv_exports_scope_idx
  ON employment_cv_exports(tenant_id, workspace_id, user_id, cv_workspace_id, created_at DESC);

ALTER TABLE employment_cv_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_cv_workspaces FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_cv_workspaces FROM PUBLIC;
DROP POLICY IF EXISTS employment_cv_workspaces_scope_policy ON employment_cv_workspaces;
CREATE POLICY employment_cv_workspaces_scope_policy ON employment_cv_workspaces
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

ALTER TABLE employment_cv_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_cv_variants FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_cv_variants FROM PUBLIC;
DROP POLICY IF EXISTS employment_cv_variants_scope_policy ON employment_cv_variants;
CREATE POLICY employment_cv_variants_scope_policy ON employment_cv_variants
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

ALTER TABLE employment_cv_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_cv_suggestions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_cv_suggestions FROM PUBLIC;
DROP POLICY IF EXISTS employment_cv_suggestions_scope_policy ON employment_cv_suggestions;
CREATE POLICY employment_cv_suggestions_scope_policy ON employment_cv_suggestions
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

ALTER TABLE employment_cv_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_cv_exports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_cv_exports FROM PUBLIC;
DROP POLICY IF EXISTS employment_cv_exports_scope_policy ON employment_cv_exports;
CREATE POLICY employment_cv_exports_scope_policy ON employment_cv_exports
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

COMMIT;
