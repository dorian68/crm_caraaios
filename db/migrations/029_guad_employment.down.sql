-- Destructive rollback for migration 029. Execute only after exporting private data
-- and stopping all GUAD Employment workers.
DROP TABLE IF EXISTS employment_rate_limits;
DROP TABLE IF EXISTS employment_idempotency;
DROP TABLE IF EXISTS employment_audit_events;
DROP TABLE IF EXISTS employment_shortlist;
DROP TABLE IF EXISTS employment_approvals;
DROP TABLE IF EXISTS employment_artifacts;
DROP TABLE IF EXISTS employment_run_steps;
DROP TABLE IF EXISTS employment_match_results;
DROP TABLE IF EXISTS employment_market_signals;
DROP TABLE IF EXISTS employment_evidence_claims;
DROP TABLE IF EXISTS employment_source_snapshots;
DROP TABLE IF EXISTS employment_runs;
DROP TABLE IF EXISTS employment_specs;
DROP TABLE IF EXISTS employment_profiles;
DROP FUNCTION IF EXISTS guad_employment_user_id();
DROP FUNCTION IF EXISTS guad_employment_workspace_id();
DROP FUNCTION IF EXISTS guad_employment_tenant_id();
