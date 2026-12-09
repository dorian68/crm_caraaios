import "server-only";
import { randomUUID } from "node:crypto";
import { emailReviewDatabase, emailScheduleBlockers, EmailReviewError, ensureEmailDeliveryActivity, findEmailDelivery, getEmailReviewCard } from "./prospect-email-review-db";
import { getProspect } from "./prospect-factory-crm-db";
import type { EmailScheduleState } from "./prospect-email-review-contract";
import { emailBodyWithoutRedundantSignoff } from "./prospect-email-message";

export type ScheduledEmailPayload = {
  id: string; reviewKey: string; senderEmail: string; recipientEmail: string;
  subject: string; body: string; signatureHtml: string; signatureText: string;
  scheduledAt: string; timezone: "Europe/Paris";
  replyToMessageId?: string; replyThreadId?: string; gmailDraftId?:string;
  correctedAddressRetry?: CorrectedAddressRetry;
};
export type EmailReplyContext = {replyToMessageId:string;replyThreadId:string;gmailDraftId:string};
export type CorrectedAddressRetry = {
  originalDeliveryId: string;
  dsnActivityId: string;
  correctionActivityId: string;
};
export type EmailSchedule = {
  id: string; reviewKey: string; prospectId: string; contactId: string | null;
  state: EmailScheduleState; payload: ScheduledEmailPayload;
  actorRole: "SUPER_ADMIN" | "DATA_ADMIN"; providerMessageId: string | null;
  sentAt: string | null; error: string; createdAt: string; updatedAt: string;
};
type Row = Record<string, unknown>;
function mapSchedule(row: Row): EmailSchedule {
  return {id:String(row.id),reviewKey:String(row.review_key),prospectId:String(row.prospect_id),contactId:row.contact_id == null ? null : String(row.contact_id),
    state:row.state as EmailScheduleState,payload:JSON.parse(String(row.payload_json)) as ScheduledEmailPayload,
    actorRole:row.actor_role as EmailSchedule["actorRole"],providerMessageId:row.provider_message_id == null ? null : String(row.provider_message_id),
    sentAt:row.sent_at == null ? null : String(row.sent_at),error:String(row.error),createdAt:String(row.created_at),updatedAt:String(row.updated_at)};
}
export function findEmailSchedule(key: string): EmailSchedule | null {
  const row=emailReviewDatabase().prepare("SELECT * FROM prospect_factory_email_schedules WHERE review_key=?").get(key) as Row | undefined;
  return row ? mapSchedule(row) : null;
}
export function checkCorrectionReservation(schedule: EmailSchedule, proof?: CorrectedAddressRetry) {
  if (!proof) return;
  const current = schedule.payload.correctedAddressRetry;
  if (current?.originalDeliveryId!==proof.originalDeliveryId ||
    current.dsnActivityId!==proof.dsnActivityId || current.correctionActivityId!==proof.correctionActivityId) {
    throw new EmailReviewError("La carte possède déjà une autre programmation.", "EMAIL_CORRECTION_CONFLICT", 409);
  }
}
function authorizedCorrection(card: ReturnType<typeof getEmailReviewCard>, sender: string, proof: CorrectedAddressRetry) {
  const db = emailReviewDatabase();
  const reject = () => new EmailReviewError("Le rejet Gmail ou la preuve de la nouvelle adresse ne correspond pas à ce contact.", "EMAIL_CORRECTION_EVIDENCE_REQUIRED", 422);
  const original = db.prepare(`SELECT id,recipient_email,sent_at FROM prospect_factory_email_deliveries
    WHERE id=? AND review_key<>? AND prospect_id=? AND contact_id=? AND state='sent'
      AND provider_message_id IS NOT NULL AND sent_at IS NOT NULL
      AND lower(sender_email)=lower(?)`)
    .get(proof.originalDeliveryId,card.id,card.prospectId,card.contactId,sender) as {
      id:string; recipient_email:string; sent_at:string;
    } | undefined;
  const recipient = card.recipientEmail.toLowerCase();
  if (!original || !card.contactId || original.recipient_email.toLowerCase()===recipient ||
    !db.prepare("SELECT 1 FROM prospect_factory_contacts WHERE id=? AND prospect_id=? AND lower(trim(email))=?").get(card.contactId,card.prospectId,recipient)) throw reject();

  const evidence = db.prepare(`SELECT idempotency_key,body,occurred_at FROM prospect_factory_activities
    WHERE id=? AND prospect_id=? AND contact_id=? AND activity_type='note' AND direction=?`);
  const dsn = evidence.get(proof.dsnActivityId,card.prospectId,card.contactId,"inbound") as Record<string,string> | undefined;
  const correction = evidence.get(proof.correctionActivityId,card.prospectId,card.contactId,"internal") as Record<string,string> | undefined;
  const rejectedRecipients = [...(dsn?.body ?? "").matchAll(/^Final-Recipient:\s*rfc822;[ \t]*(\S+)[ \t]*\r?$/gim)];
  const originalRecipient = original.recipient_email.toLowerCase();
  const source = correction?.body.match(/https:\/\/[^\s<>]+/i);
  if (
    !dsn || !/^gmail-inbound:[a-z0-9_-]+$/i.test(dsn.idempotency_key ?? "") ||
    !(Date.parse(dsn.occurred_at)>Date.parse(original.sent_at)) ||
    rejectedRecipients.length!==1 || rejectedRecipients[0][1].toLowerCase()!==originalRecipient ||
    !/^Action:[ \t]*failed[ \t]*\r?$/im.test(dsn.body) ||
    !/^Status:[ \t]*5\.\d+\.\d+[ \t]*\r?$/im.test(dsn.body) ||
    !correction || !(Date.parse(correction.occurred_at)>=Date.parse(dsn.occurred_at)) ||
    !correction.idempotency_key?.startsWith("address-remediation:") ||
    !correction.idempotency_key.endsWith(`:${card.contactId}:${recipient}`) ||
    !correction.body.toLowerCase().includes(originalRecipient) || !correction.body.toLowerCase().includes(recipient) || !source
  ) throw reject();
  const laterInteraction = db.prepare(`SELECT 1 FROM prospect_factory_activities
    WHERE prospect_id=? AND contact_id=? AND id<>?
      AND (outcome IN ('not_interested','wrong_contact')
        OR (julianday(occurred_at)>julianday(?) AND
          (direction='inbound' OR (direction='outbound' AND activity_type IN ('email','call','meeting')))))
    LIMIT 1`).get(card.prospectId,card.contactId,proof.dsnActivityId,original.sent_at);
  if (laterInteraction) throw new EmailReviewError("Une interaction existe après le premier envoi. Relisez l’historique avant de poursuivre.", "EMAIL_CORRECTION_INTERACTION", 409);
  return original;
}

export function reserveEmailSchedule(key: string, expectedRevision: string, mailbox: {email:string;signature:{html:string;text:string}}, scheduledAt:string, actorRole:EmailSchedule["actorRole"], reply?:EmailReplyContext, correctedAddressRetry?:CorrectedAddressRetry) {
  const db=emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing=findEmailSchedule(key);
    if(existing && existing.state!=="cancelled") {
      checkCorrectionReservation(existing,correctedAddressRetry);
      db.exec("COMMIT");
      return {schedule:existing,reserved:false};
    }
    const card=getEmailReviewCard(key);
    if(card.revision!==expectedRevision) throw new EmailReviewError("Cet e-mail a changé. Actualisez la carte.","EMAIL_VERSION_CONFLICT");
    const blockers=emailScheduleBlockers(card,correctedAddressRetry?.originalDeliveryId);
    if(blockers.length) throw new EmailReviewError(blockers.join(". "),"EMAIL_INCOMPLETE",422);
    if(!["ready","failed"].includes(card.state)) throw new EmailReviewError("Remettez cet e-mail en validation avant de le programmer.","EMAIL_IN_REVIEW");
    const delivery=findEmailDelivery(key);
    if(delivery && delivery.state!=="failed") throw new EmailReviewError("Cet e-mail a déjà été transmis ou doit être vérifié dans Gmail.","EMAIL_ALREADY_SUBMITTED");
    if(card.contactId && !db.prepare("SELECT 1 FROM prospect_factory_contacts WHERE id=? AND prospect_id=?").get(card.contactId,card.prospectId)) throw new EmailReviewError("Vérifiez le contact de ce brouillon.","EMAIL_CONTACT_INVALID",422);
    if(!card.contactId && (getProspect(card.prospectId)?.contacts.length ?? 0)>1) throw new EmailReviewError("Rattachez ce brouillon à son contact depuis sa fiche.","EMAIL_CONTACT_REQUIRED",422);
    const original=correctedAddressRetry ? authorizedCorrection(card,mailbox.email,correctedAddressRetry) : undefined;
    const duplicate=db.prepare(`SELECT 1 FROM prospect_factory_email_schedules WHERE review_key<>? AND state<>'cancelled'
      AND (lower(json_extract(payload_json,'$.recipientEmail'))=lower(?) OR (prospect_id=? AND contact_id=?))
      AND (? IS NULL OR id<>? OR state<>'sent') LIMIT 1`).get(key,card.recipientEmail,card.prospectId,card.contactId,original?.id ?? null,original?.id ?? null);
    if(duplicate) throw new EmailReviewError("Un e-mail est déjà programmé pour ce destinataire. Vérifiez les programmations avant d’en créer un autre.","EMAIL_SCHEDULE_DUPLICATE");
    if (correctedAddressRetry) {
      const previousDelivery=db.prepare(`SELECT 1 FROM prospect_factory_email_deliveries
        WHERE id<>? AND review_key<>? AND state IN ('sent','sending','unknown')
          AND (lower(recipient_email)=lower(?) OR (prospect_id=? AND contact_id=?)) LIMIT 1`)
        .get(original!.id,key,card.recipientEmail,card.prospectId,card.contactId);
      if(previousDelivery) throw new EmailReviewError("Un autre envoi concerne déjà ce contact ou cette adresse.","EMAIL_SCHEDULE_DUPLICATE");
    }
    const payload:ScheduledEmailPayload={id:randomUUID(),reviewKey:key,senderEmail:mailbox.email,recipientEmail:card.recipientEmail,subject:card.subject,body:emailBodyWithoutRedundantSignoff(card.body,mailbox.signature),signatureHtml:mailbox.signature.html,signatureText:mailbox.signature.text,scheduledAt,timezone:"Europe/Paris"};
    if(reply) Object.assign(payload,reply);
    if(correctedAddressRetry) payload.correctedAddressRetry=correctedAddressRetry;
    const now=new Date().toISOString();
    db.prepare(`INSERT INTO prospect_factory_email_schedules(id,review_key,prospect_id,contact_id,state,payload_json,actor_role,created_at,updated_at)
      VALUES(?,?,?,?,'scheduling',?,?,?,?) ON CONFLICT(review_key) DO UPDATE SET
      id=excluded.id,prospect_id=excluded.prospect_id,contact_id=excluded.contact_id,state='scheduling',payload_json=excluded.payload_json,
      actor_role=excluded.actor_role,provider_message_id=NULL,sent_at=NULL,error='',created_at=excluded.created_at,updated_at=excluded.updated_at`)
      .run(payload.id,key,card.prospectId,card.contactId,JSON.stringify(payload),actorRole,now,now);
    db.exec("COMMIT");return {schedule:findEmailSchedule(key)!,reserved:true};
  } catch(error) {db.exec("ROLLBACK");throw error;}
}
export function markEmailSchedule(key:string,id:string,state:EmailScheduleState,error="",receipt?:{providerMessageId:string;sentAt:string}) {
  const db=emailReviewDatabase();
  db.prepare(`UPDATE prospect_factory_email_schedules SET state=?,error=?,provider_message_id=coalesce(?,provider_message_id),
    sent_at=coalesce(?,sent_at),updated_at=? WHERE review_key=? AND id=? AND state NOT IN ('sent','cancelled')`)
    .run(state,error.slice(0,2000),receipt?.providerMessageId ?? null,receipt?.sentAt ?? null,new Date().toISOString(),key,id);
  const schedule=findEmailSchedule(key);
  if(!schedule || schedule.id!==id) throw new EmailReviewError("La programmation a changé. Actualisez la carte.","EMAIL_SCHEDULE_CONFLICT");
  return schedule;
}

/** Only a verified provider receipt can turn a planned message into a sent activity. */
export function recordScheduledEmailReceipt(schedule:EmailSchedule) {
  if(schedule.state!=="sent" || !schedule.providerMessageId || !schedule.sentAt) return schedule;
  const p=schedule.payload;
  const db=emailReviewDatabase();
  db.prepare(`INSERT INTO prospect_factory_email_deliveries
    (id,review_key,prospect_id,contact_id,subject,body,recipient_email,sender_email,signature_html,signature_text,state,provider_message_id,sent_at,actor_role,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,'sent',?,?,?,?,?) ON CONFLICT(review_key) DO UPDATE SET
    id=excluded.id,subject=excluded.subject,body=excluded.body,recipient_email=excluded.recipient_email,sender_email=excluded.sender_email,
    signature_html=excluded.signature_html,signature_text=excluded.signature_text,state='sent',provider_message_id=excluded.provider_message_id,sent_at=excluded.sent_at,updated_at=excluded.updated_at
    WHERE prospect_factory_email_deliveries.state='failed'`)
    .run(schedule.id,schedule.reviewKey,schedule.prospectId,schedule.contactId,p.subject,p.body,p.recipientEmail,p.senderEmail,p.signatureHtml,p.signatureText,schedule.providerMessageId,schedule.sentAt,schedule.actorRole,schedule.createdAt,new Date().toISOString());
  const delivery=findEmailDelivery(schedule.reviewKey);
  if(delivery?.state==="sent" && delivery.providerMessageId===schedule.providerMessageId) ensureEmailDeliveryActivity(delivery);
  return schedule;
}

/** Polling metadata is separate from the immutable reservation and its visible state. */
function reconciliationDatabase() {
  const db=emailReviewDatabase();
  db.exec(`CREATE TABLE IF NOT EXISTS prospect_factory_email_schedule_checks (
    review_key TEXT PRIMARY KEY REFERENCES prospect_factory_email_schedules(review_key) ON DELETE CASCADE,
    schedule_id TEXT NOT NULL, failures INTEGER NOT NULL DEFAULT 0,
    next_check_at TEXT NOT NULL, lease_until TEXT
  )`);
  return db;
}
const pendingReconciliationSql=`SELECT s.*,
  max(CASE WHEN s.state='scheduled' THEN json_extract(s.payload_json,'$.scheduledAt') ELSE '1970-01-01T00:00:00.000Z' END,
      coalesce(c.next_check_at,'1970-01-01T00:00:00.000Z'),coalesce(c.lease_until,'1970-01-01T00:00:00.000Z')) AS eligible_at
  FROM prospect_factory_email_schedules s
  LEFT JOIN prospect_factory_email_deliveries d ON d.review_key=s.review_key
  LEFT JOIN prospect_factory_email_schedule_checks c ON c.review_key=s.review_key AND c.schedule_id=s.id
  WHERE s.state IN ('scheduling','scheduled','schedule_unknown')
    OR (s.state='sent' AND (d.state IS NULL OR d.state<>'sent' OR d.activity_id IS NULL))`;

/** A durable lease prevents concurrent routes/processes checking the same batch. */
export function claimEmailSchedulesToReconcile(limit=200,now=Date.now()) {
  const db=reconciliationDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const schedules=(db.prepare(`SELECT * FROM (${pendingReconciliationSql})
      WHERE eligible_at<=? ORDER BY eligible_at,created_at,id LIMIT ?`)
      .all(new Date(now).toISOString(),Math.max(1,Math.min(200,limit))) as Row[]).map(mapSchedule);
    const claim=db.prepare(`INSERT INTO prospect_factory_email_schedule_checks(review_key,schedule_id,next_check_at,lease_until)
      VALUES(?,?,?,?) ON CONFLICT(review_key) DO UPDATE SET schedule_id=excluded.schedule_id,
      failures=CASE WHEN schedule_id=excluded.schedule_id THEN failures ELSE 0 END,
      next_check_at=excluded.next_check_at,lease_until=excluded.lease_until`);
    for(const schedule of schedules) claim.run(schedule.reviewKey,schedule.id,new Date(now).toISOString(),new Date(now+30_000).toISOString());
    db.exec("COMMIT");
    return schedules;
  } catch(error) {db.exec("ROLLBACK");throw error;}
}

/** Failed polls yield their place in the queue; a network error never resubmits mail. */
export function finishEmailScheduleReconciliation(schedule:EmailSchedule,success:boolean,now=Date.now()) {
  const db=reconciliationDatabase();
  const row=db.prepare("SELECT failures FROM prospect_factory_email_schedule_checks WHERE review_key=? AND schedule_id=?")
    .get(schedule.reviewKey,schedule.id) as {failures:number}|undefined;
  if(!row) return;
  const failures=success ? 0 : Math.min(row.failures+1,6);
  const delay=success ? 30_000 : Math.min(300_000,30_000*2**(failures-1));
  db.prepare(`UPDATE prospect_factory_email_schedule_checks SET failures=?,next_check_at=?,lease_until=NULL
    WHERE review_key=? AND schedule_id=?`).run(failures,new Date(now+delay).toISOString(),schedule.reviewKey,schedule.id);
}

export function releaseEmailScheduleReconciliation(schedule:EmailSchedule,now=Date.now()) {
  reconciliationDatabase().prepare(`UPDATE prospect_factory_email_schedule_checks SET next_check_at=?,lease_until=NULL
    WHERE review_key=? AND schedule_id=?`).run(new Date(now).toISOString(),schedule.reviewKey,schedule.id);
}

export function emailScheduleReconciliationProgress(now=Date.now()) {
  const row=reconciliationDatabase().prepare(`SELECT count(*) AS pending,min(eligible_at) AS next_check_at FROM (${pendingReconciliationSql})`)
    .get() as {pending:number;next_check_at:string|null};
  return {pending:row.pending,nextCheckAt:row.next_check_at ? new Date(Math.max(now+1_000,Date.parse(row.next_check_at))).toISOString() : null};
}
