BEGIN;

CREATE TABLE IF NOT EXISTS employment_applications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  cv_workspace_id TEXT NOT NULL REFERENCES employment_cv_workspaces(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('preparing', 'ready', 'sent', 'interview', 'offer', 'rejected', 'withdrawn')),
  application JSONB NOT NULL CHECK (jsonb_typeof(application) = 'object'),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(tenant_id, workspace_id, user_id, cv_workspace_id)
);

CREATE INDEX IF NOT EXISTS employment_applications_scope_idx
  ON employment_applications(tenant_id, workspace_id, user_id, updated_at DESC);

ALTER TABLE employment_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_applications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_applications FROM PUBLIC;
DROP POLICY IF EXISTS employment_applications_scope_policy ON employment_applications;
CREATE POLICY employment_applications_scope_policy ON employment_applications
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
