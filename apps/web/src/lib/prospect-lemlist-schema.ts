export const LEMLIST_SCHEMA = `
  CREATE TABLE IF NOT EXISTS prospect_factory_lemlist_enrichments (
    id TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES prospect_factory_contacts(id) ON DELETE CASCADE,
    prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
    identity_key TEXT NOT NULL, input_json TEXT NOT NULL, provider_id TEXT,
    state TEXT NOT NULL CHECK(state IN ('starting','pending','completed','failed','unknown')),
    email TEXT NOT NULL DEFAULT '', email_status TEXT NOT NULL DEFAULT '', linkedin TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(contact_id,identity_key)
  );
`;
