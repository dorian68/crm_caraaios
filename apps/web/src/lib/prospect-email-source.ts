import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type EmailSourceEntry = {
  number: number; company: string; contact: string; subject: string;
  p4: string; p5: string; evidence: string; attention: string[]; context: string;
  sources: { title: string; url: string }[]; blocked: string; identityWarning: boolean;
};
export const EMAIL_SOURCE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS prospect_factory_email_source_cards (
    id TEXT PRIMARY KEY, source_key TEXT NOT NULL, entry_number INTEGER NOT NULL,
    source_name TEXT NOT NULL, source_hash TEXT NOT NULL,
    prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
    contact_id TEXT REFERENCES prospect_factory_contacts(id) ON DELETE SET NULL,
    contact_name TEXT NOT NULL, subject TEXT NOT NULL, p4_body TEXT NOT NULL, p5_body TEXT NOT NULL, p4_edit TEXT, p5_edit TEXT,
    selected_variant TEXT NOT NULL DEFAULT 'P4' CHECK(selected_variant IN ('P4','P5')),
    metadata_json TEXT NOT NULL, confirmed_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(source_key,entry_number)
  );
  CREATE INDEX IF NOT EXISTS prospect_factory_email_source_contact_idx
    ON prospect_factory_email_source_cards(prospect_id,contact_id);
`;
export function ensureEmailSourceSchema(db: DatabaseSync) {
  db.exec(EMAIL_SOURCE_SCHEMA);
  const columns = new Set(db.prepare("PRAGMA table_info(prospect_factory_email_source_cards)").all().map((row) => row.name));
  for (const name of ["p4_edit","p5_edit","confirmed_hash"]) if (!columns.has(name)) db.exec(`ALTER TABLE prospect_factory_email_source_cards ADD COLUMN ${name} TEXT`);
}
export function normalizedIdentity(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}
export function contactLookupName(value: string) {
  return value.replace(/\s+[-–—]\s+(?:CSP|PMP|MBA|CPA|PhD)\.?$/i, "").trim();
}
export function completeContactName(name: string) {
  const parts = contactLookupName(name).split(/\s+/);
  return !/\.{2,}|…/.test(name) && parts.length >= 2
    && [parts[0],parts.at(-1)!].every((part) => part.replace(/[^\p{L}]/gu, "").length >= 2);
}
export function parseEmailSourceMarkdown(markdown: string): EmailSourceEntry[] {
  const content = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const entries: EmailSourceEntry[] = [];
  let company = "";
  for (const section of content.split(/(?=<a id="(?:entreprise|contact)-\d+">)/)) {
    if (section.startsWith('<a id="entreprise-')) company = section.match(/^## \d+\. (.+)$/m)?.[1]?.trim() ?? "";
    if (!section.startsWith('<a id="contact-')) continue;
    const header = section.match(/^### (.+?) · fiche (\d+)\s*$/m);
    const subject = section.match(/^\*\*Objet proposé :\*\* (.+)$/m)?.[1]?.trim();
    const bodies = [...section.matchAll(/^#### (P[45])[^\n]*\n+```text\n([\s\S]*?)\n```/gm)];
    const p4 = bodies.find((match) => match[1] === "P4")?.[2]?.trim();
    const p5 = bodies.find((match) => match[1] === "P5")?.[2]?.trim();
    if (!company || !header || !subject || !p4 || !p5 || bodies.length !== 2) throw new Error(`Fiche Markdown incomplète : ${header?.[2] ?? "inconnue"}.`);
    const attention = [...section.matchAll(/^\*\*Attention :\*\* (.+)$/gm)].map((match) => match[1].trim());
    const evidence = section.match(/^\*\*État des faits :\*\* (.+)$/m)?.[1]?.trim() ?? "Signal à vérifier avant envoi.";
    const context = section.match(/^\*\*Signal du dossier de départ :\*\* (.+)$/m)?.[1]?.trim() ?? "";
    const sources = [...section.matchAll(/^- \*\*Source \d+[^\n]*?\*\* \[([^\n]+)\]\((https?:\/\/[^\s)]+)\)/gm)].map((match) => ({title: match[1],url: match[2]}));
    const blocked = attention.find((item) => /ÉCHANGE DÉJÀ ENGAGÉ|pas de nouveaux premiers contacts/i.test(item)) ?? "";
    const identityWarning = !completeContactName(header[1]) || attention.some((item) => /identité|rattachement|employeur|discordance|entité|doublon/i.test(item));
    entries.push({number:Number(header[2]),company,contact:header[1].trim(),subject,p4,p5,evidence,attention,context,sources,blocked,identityWarning});
  }
  if (!entries.length || new Set(entries.map((entry) => entry.number)).size !== entries.length) throw new Error("Le document ne contient pas de fiches uniques exploitables.");
  return entries;
}

type Account = { id: string; company_name: string; commercial_name: string | null };
type Contact = { id: string; prospect_id: string; name: string; email: string | null; linkedin: string | null; draft_count: number };
/** Exact company/name matching only. Existing drafts resolve redundant copies of
 * the same name; conflicting coordinates or equally ranked matches stay unlinked. */
export function importEmailSource(db: DatabaseSync, markdown: string, sourceName: string, apply = false) {
  const entries = parseEmailSourceMarkdown(markdown);
  const accounts = db.prepare("SELECT id,company_name,commercial_name FROM prospect_factory_prospects").all() as Account[];
  const hasOutreach = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prospect_factory_outreach_drafts'").get());
  const contacts = db.prepare(`SELECT c.id,c.prospect_id,c.name,c.email,c.linkedin,
    (SELECT count(*) FROM prospect_factory_email_draft_versions v WHERE v.contact_id=c.id)
    ${hasOutreach ? "+ (SELECT count(*) FROM prospect_factory_outreach_drafts d WHERE d.contact_id=c.id)" : ""} AS draft_count
    FROM prospect_factory_contacts c`).all() as Contact[];
  const sourceKey = "caraaios-emails-v4-p4-p5";
  const timestamp = new Date().toISOString();
  const plan = entries.map((entry) => {
    const accountMatches = accounts.filter((account) => [account.company_name,account.commercial_name].some((name) => name && normalizedIdentity(name) === normalizedIdentity(entry.company)));
    if (accountMatches.length !== 1) throw new Error(`Entreprise absente ou ambiguë : ${entry.company}. Import annulé.`);
    const account = accountMatches[0];
    const candidates = contacts.filter((contact) => contact.prospect_id === account.id && normalizedIdentity(contact.name) === normalizedIdentity(entry.contact));
    const coordinateConflict = ["email","linkedin"].some((field) => new Set(candidates.map((contact) => contact[field as "email" | "linkedin"]?.toLowerCase()).filter(Boolean)).size > 1);
    candidates.sort((a,b) => b.draft_count-a.draft_count || Number(Boolean(b.email || b.linkedin))-Number(Boolean(a.email || a.linkedin)) || a.id.localeCompare(b.id));
    const rankTie = candidates.length > 1 && candidates[0].draft_count === candidates[1].draft_count && Boolean(candidates[0].email || candidates[0].linkedin) === Boolean(candidates[1].email || candidates[1].linkedin);
    const contact = !coordinateConflict && !rankTie ? candidates[0] : undefined;
    return {entry,prospectId:account.id,contactId:contact?.id ?? null,ambiguous:candidates.length > 0 && !contact};
  });
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prospect_factory_email_source_cards'").get()) {
    const previous = db.prepare("SELECT entry_number,prospect_id,contact_name FROM prospect_factory_email_source_cards WHERE source_key=?").all(sourceKey) as {entry_number:number;prospect_id:string;contact_name:string}[];
    for (const item of plan) {
      const old = previous.find((row) => row.entry_number === item.entry.number);
      if (old && (old.prospect_id !== item.prospectId || normalizedIdentity(old.contact_name) !== normalizedIdentity(item.entry.contact))) throw new Error(`L’identité de la fiche ${item.entry.number} a changé depuis le précédent import. Import annulé pour préserver son rattachement et ses envois.`);
    }
  }
  if (apply) {
    db.exec("BEGIN IMMEDIATE");
    try {
      ensureEmailSourceSchema(db);
      const insert = db.prepare(`INSERT INTO prospect_factory_email_source_cards
        (id,source_key,entry_number,source_name,source_hash,prospect_id,contact_id,contact_name,subject,p4_body,p5_body,metadata_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_key,entry_number) DO UPDATE SET
        source_name=excluded.source_name,source_hash=excluded.source_hash,subject=excluded.subject,
        p4_body=excluded.p4_body,p5_body=excluded.p5_body,metadata_json=excluded.metadata_json,updated_at=excluded.updated_at
        WHERE source_hash<>excluded.source_hash`);
      for (const item of plan) {
        const digest = createHash("sha256").update(JSON.stringify(item.entry)).digest("hex");
        insert.run(randomUUID(),sourceKey,item.entry.number,sourceName,digest,item.prospectId,item.contactId,item.entry.contact,item.entry.subject,item.entry.p4,item.entry.p5,JSON.stringify(item.entry),timestamp,timestamp);
      }
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  return {applied:apply,sourceName,entries:entries.length,companies:new Set(entries.map((entry) => entry.company)).size,
    variants:entries.length*2,linkedContacts:plan.filter((item) => item.contactId).length,
    unresolved:plan.filter((item) => !item.contactId).map((item) => ({number:item.entry.number,company:item.entry.company,contact:item.entry.contact,reason:item.ambiguous ? "Rattachement ambigu" : "Nom source incomplet ou absent du CRM"})),
    blocked:entries.filter((entry) => entry.blocked).length};
}
