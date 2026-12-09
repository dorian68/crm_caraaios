import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getProspectCrmDatabase, addProspectActivity, getProspect } from "./prospect-factory-crm-db";
import type { EmailReviewCard, EmailReviewEdit, EmailReviewPreparation, EmailReviewState } from "./prospect-email-review-contract";
import { emailBodyWithoutRedundantSignoff, emailTextWithSignature } from "./prospect-email-message";
import { ensureEmailSourceSchema, completeContactName, normalizedIdentity, type EmailSourceEntry } from "./prospect-email-source";
import { LEMLIST_SCHEMA } from "./prospect-lemlist-schema";
import type { LemlistEnrichment } from "./prospect-email-review-contract";
import { EMAIL_LIST_SCHEMA } from "./prospect-email-list-schema";
import { EMAIL_SCHEDULE_SCHEMA, isEmailReviewFrozen } from "./prospect-email-schedule-schema";
import type { EmailScheduleStatus } from "./prospect-email-review-contract";
import { emailCompanySummary, type EmailCompanyStrategy } from "./prospect-email-company-summary";

type Row = Record<string, unknown>;
export class EmailReviewError extends Error {
  constructor(message: string, public code: string, public status = 409) { super(message); }
}
const databases = new WeakSet<object>();
export function emailReviewDatabase() {
  const db = getProspectCrmDatabase();
  if (!databases.has(db)) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS prospect_factory_email_reviews (
        review_key TEXT PRIMARY KEY,
        prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK(state IN ('ready','review')),
        revision INTEGER NOT NULL DEFAULT 1,
        subject TEXT, body TEXT, recipient_email TEXT, review_note TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prospect_factory_email_deliveries (
        id TEXT PRIMARY KEY, review_key TEXT NOT NULL UNIQUE,
        prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
        contact_id TEXT REFERENCES prospect_factory_contacts(id) ON DELETE SET NULL,
        subject TEXT NOT NULL, body TEXT NOT NULL, recipient_email TEXT NOT NULL, sender_email TEXT NOT NULL,
        signature_html TEXT NOT NULL DEFAULT '', signature_text TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL CHECK(state IN ('sending','sent','failed','unknown')),
        provider_message_id TEXT, activity_id TEXT, sent_at TEXT, actor_role TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS prospect_factory_email_deliveries_account_idx
        ON prospect_factory_email_deliveries(prospect_id,created_at DESC);
      CREATE TABLE IF NOT EXISTS prospect_factory_gmail_connection (
        id INTEGER PRIMARY KEY CHECK(id=1), email TEXT NOT NULL, refresh_token_encrypted TEXT NOT NULL,
        signature_html TEXT NOT NULL DEFAULT '', signature_text TEXT NOT NULL DEFAULT '',
        signature_synced_at TEXT, granted_scopes TEXT NOT NULL DEFAULT '',
        connected_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS prospect_factory_email_batch_preparations (
        review_key TEXT NOT NULL,
        batch_id TEXT NOT NULL,
        prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
        content_hash TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        signature_html TEXT NOT NULL,
        signature_text TEXT NOT NULL,
        PRIMARY KEY(review_key,batch_id)
      );
    `);
    ensureEmailSourceSchema(db);
    db.exec(LEMLIST_SCHEMA + EMAIL_LIST_SCHEMA + EMAIL_SCHEDULE_SCHEMA);
    if (!(db.prepare("PRAGMA table_info(prospect_factory_email_deliveries)").all() as Row[]).some((column) => column.name === "sent_at")) db.exec("ALTER TABLE prospect_factory_email_deliveries ADD COLUMN sent_at TEXT");
    for (const [table,columns] of [
      ["prospect_factory_email_deliveries",[["signature_html","TEXT NOT NULL DEFAULT ''"],["signature_text","TEXT NOT NULL DEFAULT ''"]]],
      ["prospect_factory_gmail_connection",[["signature_html","TEXT NOT NULL DEFAULT ''"],["signature_text","TEXT NOT NULL DEFAULT ''"],["signature_synced_at","TEXT"],["granted_scopes","TEXT NOT NULL DEFAULT ''"]]]
    ] as const) {
      const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((column)=>column.name));
      for (const [column,definition] of columns) if (!existing.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
    databases.add(db);
  }
  return db;
}
const text = (value: unknown) => value == null ? "" : String(value);
const nullableText = (value: unknown) => value == null ? null : String(value);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function validReviewEmail(value: string) { return !/[\r\n]/.test(value) && z.string().email().max(320).safeParse(value.trim()).success; }

function sources(key?: string, prospectId?: string): Row[] {
  const db = emailReviewDatabase();
  const outreachExists = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prospect_factory_outreach_drafts'").get());
  const single=key!==undefined;
  // Filter each source before the shared joins; a swipe must not hydrate the entire queue.
  // The correlated duplicate checks below intentionally continue to inspect all deliveries/schedules.
  const query=db.prepare(`
    WITH source_drafts AS (
      SELECT 'copywriting:' || d.id AS review_key, d.prospect_id, v.contact_id,
        v.subject,v.body,'' AS angle,NULL AS contact_name,NULL AS contact_title,
        d.current_version AS source_version,d.updated_at
      FROM prospect_factory_email_drafts d
      JOIN prospect_factory_email_draft_versions v ON v.draft_id=d.id AND v.version=d.current_version
      ${single ? "WHERE d.id=:sourceId AND :sourceKind='copywriting'" : ""}
      UNION ALL
      SELECT 'source:' || id,prospect_id,contact_id,subject,
        CASE WHEN selected_variant='P5' THEN coalesce(p5_edit,p5_body) ELSE coalesce(p4_edit,p4_body) END,
        '',contact_name,NULL,source_hash,updated_at FROM prospect_factory_email_source_cards
      ${single ? "WHERE id=:sourceId AND :sourceKind='source'" : ""}
      ${outreachExists ? `UNION ALL
      SELECT 'outreach:' || id,prospect_id,contact_id,subject,body,angle,contact_name,contact_title,version,updated_at
      FROM prospect_factory_outreach_drafts WHERE channel='email' AND status IN ('draft','ready')
      ${single ? "AND id=:sourceId AND :sourceKind='outreach'" : ""}` : ""}
    ), drafts AS (
      SELECT * FROM source_drafts
      UNION ALL
      SELECT e.review_key,e.prospect_id,e.contact_id,e.subject,e.body,'',NULL,NULL,1,e.created_at
      FROM prospect_factory_email_deliveries e
      WHERE NOT EXISTS (SELECT 1 FROM source_drafts d WHERE d.review_key=e.review_key)
      ${single ? "AND e.review_key=:reviewKey" : ""}
      UNION ALL
      SELECT s.review_key,s.prospect_id,s.contact_id,json_extract(s.payload_json,'$.subject'),json_extract(s.payload_json,'$.body'),'',NULL,NULL,1,s.created_at
      FROM prospect_factory_email_schedules s
      WHERE s.state<>'cancelled' AND NOT EXISTS (SELECT 1 FROM source_drafts d WHERE d.review_key=s.review_key)
        AND NOT EXISTS (SELECT 1 FROM prospect_factory_email_deliveries e WHERE e.review_key=s.review_key)
      ${single ? "AND s.review_key=:reviewKey" : ""}
    )
    SELECT d.*,coalesce(p.commercial_name,p.company_name) AS company_name,p.priority,p.qualification_status,p.business_summary,p.source_activity_detail,
      coalesce(c.name,d.contact_name,p.contact_name,'Contact à préciser') AS recipient_name,
      coalesce(c.verified_title,c.input_title,d.contact_title) AS recipient_title,
      CASE WHEN d.contact_id IS NOT NULL THEN c.email WHEN m.id IS NOT NULL THEN NULL ELSE coalesce(p.email,p.source_email) END AS contact_email,
      c.updated_at AS contact_updated_at,c.linkedin AS contact_linkedin,
      m.id AS source_id,m.source_name,m.entry_number,m.selected_variant,m.p4_body,m.p5_body,m.metadata_json,m.confirmed_hash,m.source_hash,
      j.id AS enrichment_id,j.state AS enrichment_state,j.email AS enrichment_email,j.email_status AS enrichment_email_status,
      j.linkedin AS enrichment_linkedin,j.message AS enrichment_message,j.updated_at AS enrichment_updated_at,j.input_json AS enrichment_input,
      EXISTS(SELECT 1 FROM prospect_factory_email_source_cards s WHERE s.prospect_id=d.prospect_id AND
        (s.contact_id=d.contact_id OR lower(s.contact_name)=lower(coalesce(c.name,d.contact_name)))) AS has_imported_source,
      (EXISTS(SELECT 1 FROM prospect_factory_email_deliveries prior WHERE prior.prospect_id=d.prospect_id
        AND prior.contact_id=d.contact_id AND prior.review_key<>d.review_key AND prior.state IN ('sent','sending','unknown')
        AND lower(prior.recipient_email)=lower(trim(coalesce(r.recipient_email,c.email,''))))
        OR EXISTS(SELECT 1 FROM prospect_factory_email_schedules prior WHERE prior.prospect_id=d.prospect_id
        AND prior.review_key<>d.review_key AND prior.state<>'cancelled'
        AND (prior.contact_id=d.contact_id OR lower(json_extract(prior.payload_json,'$.recipientEmail'))=lower(trim(coalesce(r.recipient_email,c.email,'')))))) AS already_submitted_contact,
      r.state AS review_state,r.revision AS review_revision,r.subject AS review_subject,r.body AS review_body,
      r.recipient_email AS review_recipient_email,r.review_note,r.updated_at AS review_updated_at,
      u.entry_id AS list_entry_id,u.email AS list_email,u.source_name AS list_name,u.matched_at AS list_matched_at,
      e.state AS delivery_state,e.sent_at,e.id AS delivery_id,e.updated_at AS delivery_updated_at,e.activity_id,e.subject AS delivered_subject,e.body AS delivered_body,
      e.recipient_email AS delivered_recipient_email,e.signature_html AS delivered_signature_html,e.signature_text AS delivered_signature_text,
      s.id AS schedule_id,s.state AS schedule_state,s.payload_json AS schedule_payload,s.error AS schedule_error,
      s.provider_message_id AS schedule_provider_message_id,s.sent_at AS schedule_sent_at,s.updated_at AS schedule_updated_at,
      prep.content_hash AS preparation_hash,prep.evidence_json AS preparation_proof,
      prep.signature_html AS prepared_signature_html,prep.signature_text AS prepared_signature_text,
      (SELECT json_group_array(membership.batch_id) FROM prospect_factory_email_batch_preparations membership
        WHERE membership.review_key=prep.review_key AND membership.content_hash=prep.content_hash) AS preparation_batch_ids
    FROM drafts d JOIN prospect_factory_prospects p ON p.id=d.prospect_id
    LEFT JOIN prospect_factory_contacts c ON c.id=d.contact_id AND c.prospect_id=d.prospect_id
    LEFT JOIN prospect_factory_email_source_cards m ON 'source:' || m.id=d.review_key
    LEFT JOIN prospect_factory_lemlist_enrichments j ON j.id=(
      SELECT latest.id FROM prospect_factory_lemlist_enrichments latest WHERE latest.contact_id=c.id ORDER BY latest.updated_at DESC LIMIT 1)
    LEFT JOIN prospect_factory_email_reviews r ON r.review_key=d.review_key
    LEFT JOIN prospect_factory_email_list_uses u ON u.review_key=d.review_key
    LEFT JOIN prospect_factory_email_deliveries e ON e.review_key=d.review_key
    LEFT JOIN prospect_factory_email_schedules s ON s.review_key=d.review_key AND s.state<>'cancelled'
    LEFT JOIN prospect_factory_email_batch_preparations prep ON prep.rowid=(
      SELECT recent.rowid FROM prospect_factory_email_batch_preparations recent
      WHERE recent.review_key=d.review_key AND recent.prospect_id=d.prospect_id ORDER BY recent.rowid DESC LIMIT 1)
    ${single ? "WHERE d.review_key=:reviewKey" : prospectId ? "WHERE d.prospect_id=:prospectId" : ""}
    ORDER BY (m.id IS NOT NULL) DESC,coalesce(r.updated_at,d.updated_at) DESC,d.review_key DESC
  `);
  const rows = (single ? query.all({reviewKey:key,sourceKind:key.slice(0,key.indexOf(":")),sourceId:key.slice(key.indexOf(":")+1)}) : prospectId ? query.all({prospectId}) : query.all()) as Row[];
  const companies = new Map(rows.map(row => [text(row.prospect_id), row]));
  const prospectIds = [...companies.keys()];
  if (!prospectIds.length) return rows;
  // One research read for the whole queue (or only the requested prospect).
  // Later report parts contain targeting, not the company introduction.
  const researchRows = db.prepare(`SELECT prospect_id,id,subject,body,occurred_at,recorded_at,created_at,detail_type
    FROM prospect_factory_activities WHERE prospect_id IN (${prospectIds.map(() => "?").join(",")})
      AND activity_type='note' AND (detail_type='strategy' OR subject LIKE '%strat%')
      AND (body LIKE '%Brief%' OR body LIKE '%Ciblage BDR%')`).all(...prospectIds) as Row[];
  const strategies = new Map<string, EmailCompanyStrategy[]>();
  for (const row of researchRows) {
    const id = text(row.prospect_id);
    const notes = strategies.get(id) ?? [];
    notes.push({id:text(row.id),type:"note",subject:text(row.subject),body:text(row.body),occurredAt:text(row.occurred_at),recordedAt:text(row.recorded_at ?? row.created_at),createdAt:text(row.created_at),detailType:nullableText(row.detail_type)});
    strategies.set(id, notes);
  }
  const summaries = new Map(prospectIds.map(id => {
    const company = companies.get(id)!;
    return [id, emailCompanySummary({businessSummary:nullableText(company.business_summary),activityDetail:nullableText(company.source_activity_detail)},strategies.get(id))];
  }));
  return rows.map(row => ({...row,company_summary:summaries.get(text(row.prospect_id)) ?? null}));
}

export const EMAIL_PREVIOUS_CONTACT_BLOCKER = "Un e-mail a déjà été transmis ou programmé pour ce champion : vérifiez l’historique avant un nouveau premier contact";
const EMAIL_SOURCE_VARIANT_BLOCKER = "Une version V4 de ce message est disponible dans la file";

export function emailScheduleBlockers(card: EmailReviewCard, originalDeliveryId?: string) {
  if (!originalDeliveryId) return card.blockers;
  let blockers = card.blockers.filter(blocker => blocker !== EMAIL_PREVIOUS_CONTACT_BLOCKER);
  if (!blockers.includes(EMAIL_SOURCE_VARIANT_BLOCKER) || !card.contactId) return blockers;
  // The imported variant can be the frozen sent message whose address is being
  // corrected. Any other matching variant must keep priority over this card.
  const historicalVariant = emailReviewDatabase().prepare(`
    SELECT 1 FROM prospect_factory_email_deliveries d
    JOIN prospect_factory_email_source_cards s ON d.review_key='source:' || s.id
    WHERE d.id=? AND d.state='sent' AND d.prospect_id=? AND d.contact_id=?
      AND s.prospect_id=d.prospect_id AND (s.contact_id=d.contact_id OR lower(s.contact_name)=lower(?))
      AND NOT EXISTS(SELECT 1 FROM prospect_factory_email_source_cards other
        WHERE other.id<>s.id AND other.prospect_id=d.prospect_id
          AND (other.contact_id=d.contact_id OR lower(other.contact_name)=lower(?)))`)
    .get(originalDeliveryId,card.prospectId,card.contactId,card.contactName,card.contactName);
  if (historicalVariant) blockers = blockers.filter(blocker => blocker !== EMAIL_SOURCE_VARIANT_BLOCKER);
  return blockers;
}

const preparationHash = (card: Pick<EmailReviewCard, "prospectId" | "contactId" | "recipientEmail" | "subject" | "body">) =>
  hash([card.prospectId, card.contactId, card.recipientEmail.toLowerCase(), card.subject, card.body]);

function cardFromRow(row: Row): EmailReviewCard {
  const submitted = ["sent","sending","unknown"].includes(text(row.delivery_state));
  const scheduled = row.schedule_payload ? JSON.parse(text(row.schedule_payload)) as {recipientEmail:string;subject:string;body:string;senderEmail:string;scheduledAt:string;signatureHtml:string;signatureText:string} : null;
  const recipientEmail = text(submitted ? row.delivered_recipient_email : scheduled?.recipientEmail ?? row.review_recipient_email ?? row.contact_email).trim();
  const subject = text(submitted ? row.delivered_subject : scheduled?.subject ?? row.review_subject ?? row.subject);
  const body = text(submitted ? row.delivered_body : scheduled?.body ?? row.review_body ?? row.body);
  const schedule: EmailScheduleStatus | null = scheduled ? {id:text(row.schedule_id),state:text(row.schedule_state) as EmailScheduleStatus["state"],scheduledAt:scheduled.scheduledAt,timezone:"Europe/Paris",senderEmail:scheduled.senderEmail,error:text(row.schedule_error),providerMessageId:nullableText(row.schedule_provider_message_id),sentAt:nullableText(row.schedule_sent_at)} : null;
  const blockers: string[] = [];
  if (!validReviewEmail(recipientEmail)) blockers.push("Adresse e-mail à compléter");
  if (!subject.trim()) blockers.push("Objet à compléter");
  if (/[\r\n]/.test(subject) || subject.length>2000) blockers.push("Objet à corriger avant l’envoi");
  if (!body.trim()) blockers.push("Message à compléter");
  if (["disqualified", "lost"].includes(text(row.qualification_status))) blockers.push("Compte écarté ou perdu : revoir sa fiche avant l’envoi");
  const metadata = row.metadata_json ? JSON.parse(text(row.metadata_json)) as EmailSourceEntry : null;
  const identity = text(row.recipient_name);
  const enrichmentInput = row.enrichment_input ? JSON.parse(text(row.enrichment_input)) as {name?:string} : null;
  const enrichment: LemlistEnrichment | null = row.enrichment_id && normalizedIdentity(enrichmentInput?.name ?? "") === normalizedIdentity(identity) ? {
    id:text(row.enrichment_id),state:text(row.enrichment_state) as LemlistEnrichment["state"],email:text(row.enrichment_email),
    emailStatus:text(row.enrichment_email_status),linkedin:text(row.enrichment_linkedin),message:text(row.enrichment_message),updatedAt:text(row.enrichment_updated_at)
  } : null;
  if (metadata?.blocked) blockers.push("Échange déjà engagé : ces variantes de premier contact sont bloquées");
  if (metadata && (!row.contact_id || !completeContactName(identity))) blockers.push("Identité du champion à préciser dans la fiche entreprise");
  const identityNeedsConfirmation = Boolean(metadata?.identityWarning && row.confirmed_hash !== row.source_hash);
  const listMatch=Boolean(row.list_email && recipientEmail.toLowerCase()===text(row.list_email).toLowerCase());
  if (identityNeedsConfirmation) blockers.push("Identité ou rattachement signalé à vérifier dans le document source");
  if (!row.source_id && row.has_imported_source) blockers.push(EMAIL_SOURCE_VARIANT_BLOCKER);
  if (row.already_submitted_contact && !submitted && !scheduled) blockers.push(EMAIL_PREVIOUS_CONTACT_BLOCKER);
  if (!listMatch && enrichment?.email && recipientEmail.toLowerCase() === enrichment.email.toLowerCase() && !["deliverable","valid","verified","safe"].includes(enrichment.emailStatus)) blockers.push("L’adresse trouvée par lemlist doit être vérifiée avant l’envoi");
  const bound = Boolean(row.preparation_hash && row.preparation_hash === preparationHash({
    prospectId:text(row.prospect_id), contactId:nullableText(row.contact_id), recipientEmail, subject, body,
  }));
  const prepared = !submitted && !scheduled && bound;
  return {
    id: text(row.review_key), prospectId: text(row.prospect_id), companyName: text(row.company_name), companySummary:nullableText(row.company_summary),
    contactId: nullableText(row.contact_id), contactName: text(row.recipient_name), contactTitle: nullableText(row.recipient_title),
    subject, body, recipientEmail, context: text(row.angle), priority: text(row.priority),
    state: submitted ? row.delivery_state === "sending" && Date.now()-Date.parse(text(row.delivery_updated_at))>300_000 ? "unknown" : text(row.delivery_state) as EmailReviewState
      : schedule ? schedule.state === "scheduling" && Date.now()-Date.parse(text(row.schedule_updated_at))>120_000 ? "schedule_unknown" : schedule.state as EmailReviewState
      : text(row.delivery_state ?? row.review_state ?? "ready") as EmailReviewState,
    revision: hash([row.review_key,row.source_version,row.updated_at,row.selected_variant,row.confirmed_hash,row.contact_id,row.review_revision ?? 0,row.contact_email,row.contact_updated_at,row.enrichment_updated_at,row.list_matched_at,row.schedule_id ?? null]),
    updatedAt: text(row.schedule_updated_at ?? row.review_updated_at ?? row.updated_at), sentAt: nullableText(row.sent_at),activityRecorded:Boolean(row.activity_id),deliveryId:nullableText(row.delivery_id),schedule,
    reviewNote: text(row.review_note), blockers,contactLinkedin:text(row.contact_linkedin),enrichment,
    enrichmentBlocker: !row.contact_id ? "Reliez d’abord cette carte à un contact complet dans la fiche entreprise." : !completeContactName(identity) ? "Complétez le prénom et le nom du champion avant la recherche." : metadata?.blocked ? "Un échange est déjà engagé avec ce contact." : "",
    ...(listMatch ? {emailListMatch:{entryId:nullableText(row.list_entry_id),name:text(row.list_name),email:text(row.list_email),matchedAt:text(row.list_matched_at)}} : {}),
    ...(metadata ? {source:{name:text(row.source_name),number:Number(row.entry_number),variant:text(row.selected_variant) as "P4" | "P5",p4:text(row.p4_body),p5:text(row.p5_body),evidence:metadata.evidence,attention:metadata.attention,references:metadata.sources,blocked:metadata.blocked,identityNeedsConfirmation}} : {}),
    ...(prepared ? {preparation:JSON.parse(text(row.preparation_proof)) as EmailReviewPreparation,
      preparationBatchIds:JSON.parse(text(row.preparation_batch_ids)) as string[]} : {}),
    ...(submitted ? {signatureHtml:text(row.delivered_signature_html),signatureText:text(row.delivered_signature_text)} : scheduled ? {signatureHtml:scheduled.signatureHtml,signatureText:scheduled.signatureText} : prepared ? {signatureHtml:text(row.prepared_signature_html),signatureText:text(row.prepared_signature_text)} : {})
  };
}

export function getEmailReviewCard(key: string) {
  const row = sources(key)[0];
  if (!row) throw new EmailReviewError("Cet e-mail n’est plus disponible. Actualisez la file.", "EMAIL_NOT_FOUND", 404);
  return cardFromRow(row);
}

export function listEmailReviewCards(): EmailReviewCard[] {
  const seen = new Set<string>();
  const cards: EmailReviewCard[] = [];
  for (const row of sources()) {
    const card = cardFromRow(row);
    if (!row.source_id && row.has_imported_source && !isEmailReviewFrozen(card.state) && card.state !== "review") continue;
    const contactKey = `${card.prospectId}:${card.contactId ?? card.id}`;
    // Offer the latest prepared message for each person; an older J0 never
    // reappears automatically after the latest message has been sent.
    if (!seen.has(contactKey) || isEmailReviewFrozen(card.state) || card.state === "review") cards.push(card);
    seen.add(contactKey);
  }
  return cards.sort((a, b) => Number(Boolean(b.source))-Number(Boolean(a.source)) || Number(b.priority === "high") - Number(a.priority === "high") || (a.source && b.source ? a.source.number-b.source.number : b.updatedAt.localeCompare(a.updatedAt)));
}
export function listEmailReviewCardsForAccount(prospectId: string) {
  return sources(undefined, prospectId).map(cardFromRow);
}

export function listSignedEmailPreparationsForBatch(batchId: string) {
  const rows = emailReviewDatabase().prepare(`SELECT review_key,prospect_id
    FROM prospect_factory_email_batch_preparations WHERE batch_id=?`).all(batchId) as Row[];
  const cards = new Map<string, EmailReviewCard>();
  for (const row of rows) {
    const key = text(row.review_key), prospectId = text(row.prospect_id);
    const record = sources(key)[0];
    if (!record) continue;
    const card = cardFromRow(record);
    if (card.prospectId !== prospectId || card.blockers.length || !card.signatureHtml?.trim() || !card.signatureText?.trim()
      || !card.preparationBatchIds?.includes(batchId) || !["ready", "review"].includes(card.state)) continue;
    const previous = cards.get(prospectId);
    if (!previous || card.updatedAt > previous.updatedAt) cards.set(prospectId, card);
  }
  return cards;
}

export function recordEmailReviewPreparation(
  key: string, expectedRevision: string, preparation: EmailReviewPreparation,
  signature: {html: string; text: string},
) {
  const db = emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const card = getEmailReviewCard(key);
    if (card.revision !== expectedRevision || card.state !== "review" || card.schedule || card.deliveryId)
      throw new EmailReviewError("La carte a changé pendant la préparation.", "STALE_PREPARATION");
    if (!card.contactId || card.blockers.length || !signature.html.trim() || !signature.text.trim())
      throw new EmailReviewError("La carte ne possède pas les éléments vérifiés requis.", "INCOMPLETE_PREPARATION");
    db.prepare(`INSERT INTO prospect_factory_email_batch_preparations(review_key,batch_id,prospect_id,content_hash,evidence_json,signature_html,signature_text)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(review_key,batch_id) DO UPDATE SET content_hash=excluded.content_hash,
      evidence_json=excluded.evidence_json,signature_html=excluded.signature_html,signature_text=excluded.signature_text`)
      .run(key,preparation.batchId,card.prospectId,preparationHash(card),JSON.stringify(preparation),signature.html,signature.text);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return getEmailReviewCard(key);
}

export function selectEmailSourceVariant(key: string, expectedRevision: string, variant: "P4" | "P5" | "confirm_identity") {
  const db = emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const card = getEmailReviewCard(key);
    if (card.revision !== expectedRevision) throw new EmailReviewError("Cet e-mail a changé. Actualisez la carte.","EMAIL_VERSION_CONFLICT");
    if (!card.source || !key.startsWith("source:") || isEmailReviewFrozen(card.state)) throw new EmailReviewError("La variante de cet e-mail ne peut plus être modifiée.","EMAIL_VARIANT_LOCKED");
    if (variant === "confirm_identity") {
      db.prepare("UPDATE prospect_factory_email_source_cards SET confirmed_hash=source_hash,updated_at=? WHERE id=?").run(new Date().toISOString(),key.slice(7));
    } else if (card.source.variant !== variant) {
      const oldColumn = card.source.variant === "P4" ? "p4_edit" : "p5_edit";
      const nextColumn = variant === "P4" ? "p4_edit" : "p5_edit";
      db.prepare(`UPDATE prospect_factory_email_source_cards SET ${oldColumn}=? WHERE id=?`).run(card.body,key.slice(7));
      db.prepare("UPDATE prospect_factory_email_source_cards SET selected_variant=?,updated_at=? WHERE id=?").run(variant,new Date().toISOString(),key.slice(7));
      db.prepare(`UPDATE prospect_factory_email_reviews SET body=(SELECT ${nextColumn} FROM prospect_factory_email_source_cards WHERE id=?),revision=revision+1,updated_at=? WHERE review_key=?`).run(key.slice(7),new Date().toISOString(),key);
    }
    db.exec("COMMIT");
    return getEmailReviewCard(key);
  } catch (error) { db.exec("ROLLBACK");throw error; }
}

export function linkEmailSourceContact(key: string, expectedRevision: string, contactId: string) {
  const db = emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const card = getEmailReviewCard(key);
    if (card.revision !== expectedRevision) throw new EmailReviewError("La carte a changé. Actualisez-la.","EMAIL_VERSION_CONFLICT");
    if (!card.source || isEmailReviewFrozen(card.state)) throw new EmailReviewError("Le contact de cette carte ne peut plus être modifié.","EMAIL_CONTACT_LOCKED");
    const contact = db.prepare("SELECT name FROM prospect_factory_contacts WHERE id=? AND prospect_id=?").get(contactId,card.prospectId) as Row | undefined;
    if (!contact || !completeContactName(text(contact.name))) throw new EmailReviewError("Choisissez un contact de cette entreprise avec son prénom et son nom complets.","EMAIL_CONTACT_INVALID",422);
    const other = db.prepare("SELECT entry_number FROM prospect_factory_email_source_cards WHERE prospect_id=? AND contact_id=? AND id<>? LIMIT 1").get(card.prospectId,contactId,key.slice(7)) as Row | undefined;
    if (other) throw new EmailReviewError(`Ce champion a déjà la fiche ${other.entry_number} dans la file V4. Utilisez cette carte pour éviter un double premier contact.`,"EMAIL_CONTACT_DUPLICATE");
    db.prepare("UPDATE prospect_factory_email_source_cards SET contact_id=?,confirmed_hash=NULL,updated_at=? WHERE id=?").run(contactId,new Date().toISOString(),key.slice(7));
    db.exec("COMMIT");
    return getEmailReviewCard(key);
  } catch (error) {db.exec("ROLLBACK");throw error;}
}

export function updateEmailReview(key: string, expectedRevision: string, action: "review" | "ready" | "edit", content?: EmailReviewEdit) {
  const db = emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const card = getEmailReviewCard(key);
    if (card.revision !== expectedRevision) throw new EmailReviewError("Cet e-mail a changé. Actualisez la carte avant de continuer.", "EMAIL_VERSION_CONFLICT");
    if (isEmailReviewFrozen(card.state)) throw new EmailReviewError("Cet e-mail est déjà programmé, transmis ou en cours de vérification.", "EMAIL_ALREADY_SUBMITTED");
    if (action === "edit" && !content) throw new EmailReviewError("Le contenu de l’e-mail est requis.", "INVALID_EMAIL", 422);
    const next = content ?? { subject: card.subject, body: card.body, recipientEmail: card.recipientEmail, reviewNote: card.reviewNote };
    if (/[\r\n]/.test(next.subject) || next.subject.length > 2000 || next.body.length > 200000
      || (next.recipientEmail.trim() && !validReviewEmail(next.recipientEmail))) throw new EmailReviewError("Vérifiez l’objet et l’adresse du destinataire.", "INVALID_EMAIL", 422);
    db.prepare(`INSERT INTO prospect_factory_email_reviews
      (review_key,prospect_id,state,revision,subject,body,recipient_email,review_note,updated_at)
      VALUES (?,?,?,1,?,?,?,?,?) ON CONFLICT(review_key) DO UPDATE SET
      state=excluded.state,revision=revision+1,subject=excluded.subject,body=excluded.body,
      recipient_email=excluded.recipient_email,review_note=excluded.review_note,updated_at=excluded.updated_at
    `).run(key,card.prospectId,action === "edit" ? card.state === "review" ? "review" : "ready" : action,
      next.subject.trim(),next.body,next.recipientEmail.trim(),next.reviewNote ?? card.reviewNote,new Date().toISOString());
    // Editing a definitively rejected submission makes it ready to retry.
    if (card.state === "failed") db.prepare("DELETE FROM prospect_factory_email_deliveries WHERE review_key=? AND state='failed'").run(key);
    db.exec("COMMIT");
    return getEmailReviewCard(key);
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

export type EmailDelivery = {
  id: string; reviewKey: string; prospectId: string; contactId: string | null; recipientEmail: string;
  senderEmail: string; subject: string; body: string; state: string; providerMessageId: string | null;
  signatureHtml: string; signatureText: string;
  activityId: string | null; actorRole: "SUPER_ADMIN" | "DATA_ADMIN"; createdAt: string; sentAt: string | null;
};
function mapDelivery(row: Row): EmailDelivery {
  return { id:text(row.id),reviewKey:text(row.review_key),prospectId:text(row.prospect_id),contactId:nullableText(row.contact_id),
    recipientEmail:text(row.recipient_email),senderEmail:text(row.sender_email),subject:text(row.subject),body:text(row.body),signatureHtml:text(row.signature_html),signatureText:text(row.signature_text),
    state:text(row.state),providerMessageId:nullableText(row.provider_message_id),activityId:nullableText(row.activity_id),
    actorRole:text(row.actor_role) as EmailDelivery["actorRole"],createdAt:text(row.created_at),sentAt:nullableText(row.sent_at) };
}
export function findEmailDelivery(key: string): EmailDelivery | null {
  const row = emailReviewDatabase().prepare("SELECT * FROM prospect_factory_email_deliveries WHERE review_key=?").get(key) as Row | undefined;
  return row ? mapDelivery(row) : null;
}
export function reserveEmailDelivery(key: string, expectedRevision: string, senderEmail: string, actorRole: EmailDelivery["actorRole"], signature = {html:"",text:""}) {
  const db = emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = findEmailDelivery(key);
    if (existing && existing.state !== "failed") { db.exec("COMMIT"); return { delivery: existing, reserved: false }; }
    if (db.prepare("SELECT 1 FROM prospect_factory_email_schedules WHERE review_key=? AND state<>'cancelled'").get(key)) throw new EmailReviewError("Cet e-mail est déjà réservé à la programmation Google.","EMAIL_ALREADY_SUBMITTED");
    const card = getEmailReviewCard(key);
    if (card.revision !== expectedRevision) throw new EmailReviewError("Cet e-mail a changé. Actualisez la carte.", "EMAIL_VERSION_CONFLICT");
    if (card.blockers.length) throw new EmailReviewError(card.blockers.join(". "), "EMAIL_INCOMPLETE", 422);
    if (card.state === "review") throw new EmailReviewError("Remettez cet e-mail en validation avant de l’envoyer.", "EMAIL_IN_REVIEW");
    if (card.contactId && !db.prepare("SELECT 1 FROM prospect_factory_contacts WHERE id=? AND prospect_id=?").get(card.contactId,card.prospectId)) throw new EmailReviewError("Le contact de ce brouillon doit être vérifié dans sa fiche.","EMAIL_CONTACT_INVALID",422);
    if (!card.contactId && (getProspect(card.prospectId)?.contacts.length ?? 0) > 1) throw new EmailReviewError("Rattachez ce brouillon à son contact depuis sa fiche.", "EMAIL_CONTACT_REQUIRED", 422);
    const id = existing?.id ?? randomUUID();
    const timestamp = new Date().toISOString();
    db.prepare(`INSERT INTO prospect_factory_email_deliveries
      (id,review_key,prospect_id,contact_id,subject,body,recipient_email,sender_email,signature_html,signature_text,state,actor_role,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,'sending',?,?,?) ON CONFLICT(review_key) DO UPDATE SET
      subject=excluded.subject,body=excluded.body,recipient_email=excluded.recipient_email,sender_email=excluded.sender_email,
      signature_html=excluded.signature_html,signature_text=excluded.signature_text,
      state='sending',updated_at=excluded.updated_at
    `).run(id,key,card.prospectId,card.contactId,card.subject,emailBodyWithoutRedundantSignoff(card.body,signature),card.recipientEmail,senderEmail,signature.html,signature.text,actorRole,timestamp,timestamp);
    db.exec("COMMIT");
    return { delivery: findEmailDelivery(key)!, reserved: true };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
export function markEmailDelivery(key: string, state: "sent" | "failed" | "unknown", providerMessageId: string | null = null) {
  const timestamp=new Date().toISOString();
  emailReviewDatabase().prepare(`UPDATE prospect_factory_email_deliveries SET state=?,provider_message_id=coalesce(?,provider_message_id),sent_at=CASE WHEN ?='sent' THEN ? ELSE sent_at END,updated_at=? WHERE review_key=?`)
    .run(state,providerMessageId,state,timestamp,timestamp,key);
  return findEmailDelivery(key)!;
}
export function resolveEmailDelivery(key:string,deliveryId:string,outcome:"sent"|"not_sent") {
  const db=emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row=db.prepare("SELECT * FROM prospect_factory_email_deliveries WHERE review_key=? AND id=?").get(key,deliveryId) as Row | undefined;
    if (!row || !(row.state === "unknown" || row.state === "sending" && Date.now()-Date.parse(text(row.updated_at))>300_000)) throw new EmailReviewError("Cet envoi a changé ou est encore en cours. Actualisez la carte.","EMAIL_DELIVERY_CONFLICT");
    db.prepare("UPDATE prospect_factory_email_deliveries SET state=?,sent_at=?,updated_at=? WHERE id=?")
      .run(outcome === "sent" ? "sent" : "failed",outcome === "sent" ? text(row.created_at) : null,new Date().toISOString(),deliveryId);
    db.exec("COMMIT");
  } catch (error) {db.exec("ROLLBACK");throw error;}
  const delivery=findEmailDelivery(key)!;
  return outcome === "sent" ? ensureEmailDeliveryActivity(delivery) : delivery;
}
export function ensureEmailDeliveryActivity(delivery: EmailDelivery) {
  if (delivery.state !== "sent" || delivery.activityId) return delivery;
  const correction = emailReviewDatabase().prepare(`SELECT
    json_extract(payload_json,'$.correctedAddressRetry.originalDeliveryId') AS original_delivery_id,
    json_extract(payload_json,'$.correctedAddressRetry.dsnActivityId') AS dsn_activity_id
    FROM prospect_factory_email_schedules WHERE id=? AND review_key=?`).get(delivery.id,delivery.reviewKey) as
      {original_delivery_id:string|null;dsn_activity_id:string|null} | undefined;
  const prospect = getProspect(delivery.prospectId);
  const statusAfter = prospect && ["to_qualify","qualified","to_contact"].includes(prospect.qualification.status) ? "contacted" as const : undefined;
  const result = addProspectActivity(delivery.prospectId, {
    type:"email", detailType:correction?.original_delivery_id ? "follow_up" : "email", direction:"outbound", contactId:delivery.contactId,
    ...(correction?.original_delivery_id ? {eventType:"follow_up_completed" as const} : {}),
    subject:delivery.subject,body:emailTextWithSignature(delivery.body,delivery.signatureText),occurredAt:delivery.sentAt ?? delivery.createdAt,actorRole:delivery.actorRole,
    statusAfter,source:"ui",idempotencyKey:`email-review:${delivery.id}`,
    metadata:{ provider:"gmail",provider_message_id:delivery.providerMessageId,delivery_confirmation:delivery.providerMessageId ? "provider_receipt" : "user_verified_in_gmail",recipient_email:delivery.recipientEmail,sender_email:delivery.senderEmail,email_review_key:delivery.reviewKey,
      ...(correction?.original_delivery_id ? {corrects_delivery_id:correction.original_delivery_id,dsn_activity_id:correction.dsn_activity_id} : {}) }
  });
  if (result) emailReviewDatabase().prepare("UPDATE prospect_factory_email_deliveries SET activity_id=? WHERE id=?").run(result.activity.id,delivery.id);
  return findEmailDelivery(delivery.reviewKey)!;
}
