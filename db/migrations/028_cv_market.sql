-- CV Market Intelligence: structured, explainable and privacy-preserving persistence.
-- Deliberately does not create a raw CV/document column. Raw files/text remain ephemeral.

CREATE TABLE IF NOT EXISTS cv_market_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID REFERENCES workspace_sessions(id) ON DELETE CASCADE,
  schema_version TEXT NOT NULL,
  taxonomy_version TEXT NOT NULL,
  intent TEXT CHECK (intent IN ('employment', 'spontaneous_application')),
  structured_profile JSONB NOT NULL,
  document_hash TEXT,
  consent_at TIMESTAMPTZ,
  retention_until TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cv_market_profile_evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES cv_market_profiles(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('extracted', 'inferred', 'user_confirmed', 'needs_confirmation', 'excluded')),
  evidence_fragment TEXT NOT NULL,
  source_page INTEGER,
  source_section TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cv_market_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES cv_market_profiles(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES workspace_sessions(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  scoring_version TEXT NOT NULL,
  query_plan JSONB NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}',
  generated_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cv_market_candidates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES cv_market_runs(id) ON DELETE CASCADE,
  siren CHAR(9) NOT NULL,
  siret CHAR(14),
  opportunity_type TEXT NOT NULL,
  opportunity_status TEXT NOT NULL,
  grade CHAR(1) NOT NULL CHECK (grade IN ('A', 'B', 'C', 'D')),
  abstained BOOLEAN NOT NULL DEFAULT false,
  abstention_reason TEXT,
  overall_score NUMERIC(5, 2) NOT NULL,
  confidence TEXT NOT NULL,
  coverage JSONB NOT NULL DEFAULT '{}',
  explanation JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cv_market_features (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  candidate_id UUID NOT NULL REFERENCES cv_market_candidates(id) ON DELETE CASCADE,
  profile_fit NUMERIC(5, 2) NOT NULL,
  capability_relevance NUMERIC(5, 2) NOT NULL,
  demand_signal NUMERIC(5, 2) NOT NULL,
  evidence_quality NUMERIC(5, 2) NOT NULL,
  actionability NUMERIC(5, 2) NOT NULL,
  risk_penalty NUMERIC(5, 2) NOT NULL DEFAULT 0,
  contributions JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cv_market_source_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES cv_market_runs(id) ON DELETE CASCADE,
  source_name TEXT NOT NULL,
  source_url TEXT,
  source_reference TEXT,
  observed_at TIMESTAMPTZ,
  content_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'empty', 'unavailable', 'stale')),
  evidence_fragment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cv_market_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES cv_market_runs(id) ON DELETE CASCADE,
  candidate_id UUID REFERENCES cv_market_candidates(id) ON DELETE SET NULL,
  label TEXT NOT NULL CHECK (label IN ('useful', 'not_relevant', 'wrong_company', 'unsupported_claim', 'outdated_source', 'other')),
  detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cv_market_profiles_workspace_idx ON cv_market_profiles(workspace_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS cv_market_runs_profile_idx ON cv_market_runs(profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS cv_market_candidates_run_idx ON cv_market_candidates(run_id, overall_score DESC);
CREATE INDEX IF NOT EXISTS cv_market_snapshots_run_idx ON cv_market_source_snapshots(run_id, observed_at DESC);
