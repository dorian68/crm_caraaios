PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS foncier_private_schema(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS foncier_prospects(
 id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,parcel_id TEXT NOT NULL,
 reference TEXT NOT NULL,commune_code TEXT NOT NULL,commune_name TEXT NOT NULL,source_version_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'to_review',notes TEXT NOT NULL DEFAULT '',next_action_at TEXT,
 property_verification TEXT NOT NULL DEFAULT 'not_verified',indivision_verification TEXT NOT NULL DEFAULT 'not_verified',
 evidence_json TEXT NOT NULL DEFAULT '[]',version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
 UNIQUE(workspace_id,parcel_id)
);
CREATE INDEX IF NOT EXISTS foncier_prospects_scope_idx ON foncier_prospects(workspace_id,status,updated_at);
CREATE TABLE IF NOT EXISTS foncier_prospect_activities(
 id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,prospect_id TEXT NOT NULL REFERENCES foncier_prospects(id),
 kind TEXT NOT NULL,details_json TEXT NOT NULL,occurred_at TEXT NOT NULL,actor TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS foncier_activity_scope_idx ON foncier_prospect_activities(workspace_id,prospect_id,occurred_at);
INSERT OR IGNORE INTO foncier_private_schema(version,applied_at) VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
