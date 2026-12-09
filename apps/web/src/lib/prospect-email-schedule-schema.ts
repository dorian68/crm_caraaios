/** Kept separate from delivery rows: a reservation is never evidence of a send. */
export const EMAIL_SCHEDULE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS prospect_factory_email_schedules (
    id TEXT NOT NULL UNIQUE, review_key TEXT PRIMARY KEY,
    prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
    contact_id TEXT REFERENCES prospect_factory_contacts(id) ON DELETE SET NULL,
    state TEXT NOT NULL CHECK(state IN ('scheduling','scheduled','schedule_unknown','schedule_failed','cancelled','sent')),
    payload_json TEXT NOT NULL, actor_role TEXT NOT NULL,
    provider_message_id TEXT, sent_at TEXT, error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS prospect_factory_email_schedules_account_idx
    ON prospect_factory_email_schedules(prospect_id,created_at DESC);
`;

export const FROZEN_EMAIL_STATES = ["sending","sent","unknown","scheduling","scheduled","schedule_unknown","schedule_failed"] as const;
export function isEmailReviewFrozen(state: string) { return (FROZEN_EMAIL_STATES as readonly string[]).includes(state); }
