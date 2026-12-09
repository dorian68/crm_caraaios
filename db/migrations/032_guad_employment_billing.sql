BEGIN;

CREATE TABLE IF NOT EXISTS employment_billing_entitlements (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'inactive')),
  entitlement JSONB NOT NULL CHECK (jsonb_typeof(entitlement) = 'object'),
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(tenant_id, workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS employment_billing_entitlements_scope_idx
  ON employment_billing_entitlements(tenant_id, workspace_id, user_id, updated_at DESC);

ALTER TABLE employment_billing_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_billing_entitlements FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE employment_billing_entitlements FROM PUBLIC;
DROP POLICY IF EXISTS employment_billing_entitlements_scope_policy ON employment_billing_entitlements;
CREATE POLICY employment_billing_entitlements_scope_policy ON employment_billing_entitlements
  FOR ALL
  USING (tenant_id = guad_employment_tenant_id() AND workspace_id = guad_employment_workspace_id() AND user_id = guad_employment_user_id())
  WITH CHECK (tenant_id = guad_employment_tenant_id() AND workspace_id = guad_employment_workspace_id() AND user_id = guad_employment_user_id());

COMMIT;
