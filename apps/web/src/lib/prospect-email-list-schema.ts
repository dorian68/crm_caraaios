export const EMAIL_LIST_SCHEMA = `
  CREATE TABLE IF NOT EXISTS prospect_factory_email_lists (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
    entry_count INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS prospect_factory_email_list_entries (
    id TEXT PRIMARY KEY, list_id TEXT NOT NULL REFERENCES prospect_factory_email_lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL, company TEXT NOT NULL, email TEXT NOT NULL, domain TEXT NOT NULL,
    name_key TEXT NOT NULL, company_key TEXT NOT NULL, source_row INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS prospect_factory_email_list_names_idx ON prospect_factory_email_list_entries(name_key);
  CREATE INDEX IF NOT EXISTS prospect_factory_email_list_companies_idx ON prospect_factory_email_list_entries(company_key);
  CREATE INDEX IF NOT EXISTS prospect_factory_email_list_domains_idx ON prospect_factory_email_list_entries(domain);
  CREATE INDEX IF NOT EXISTS prospect_factory_email_list_emails_idx ON prospect_factory_email_list_entries(email);
  CREATE TABLE IF NOT EXISTS prospect_factory_email_list_uses (
    review_key TEXT PRIMARY KEY, entry_id TEXT REFERENCES prospect_factory_email_list_entries(id) ON DELETE SET NULL,
    email TEXT NOT NULL, source_name TEXT NOT NULL, matched_at TEXT NOT NULL
  );
`;
