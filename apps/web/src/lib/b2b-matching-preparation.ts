import "server-only";

import { emailReviewDatabase, recordEmailReviewPreparation } from "./prospect-email-review-db";
import { emailBodyWithoutRedundantSignoff, emailTextWithSignature } from "./prospect-email-message";
import type { EmailReviewCard, EmailReviewPreparation } from "./prospect-email-review-contract";
import { gmailConnectionStatus } from "./prospect-gmail";
import { wordCount } from "./b2b-orchestrator-contract";

type Proofs = Pick<EmailReviewPreparation, "signal" | "address">;

function publicSource(value: string | undefined) {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.username && !url.password ? value! : null;
  } catch {
    return null;
  }
}

/** Reuse the evidence recorded for the published-address Guadeloupe wave. */
export function legacyWaveProofs(card: EmailReviewCard): Proofs | null {
  if (!card.reviewNote.includes("Révision Guadeloupe · vague 2 · Brouillon signé préparé")
    || !card.reviewNote.includes("DNS · mx_present")) return null;
  const signalUrl = publicSource(card.reviewNote.match(/^Preuve signal · (\S+)$/mu)?.[1]);
  const addressUrl = publicSource(card.reviewNote.match(/^Adresse publiée · (\S+)$/mu)?.[1]);
  const fact = card.reviewNote.match(/^Fait source · (.+)$/mu)?.[1];
  if (!signalUrl || !addressUrl || !fact || !card.contactId) return null;
  const db = emailReviewDatabase();
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prospect_factory_company_signals'").get()) return null;
  const signal = db.prepare(`SELECT published_at FROM prospect_factory_company_signals
    WHERE prospect_id=? AND source_url=? AND archived_at IS NULL AND evidence_type IN ('verified','observed') LIMIT 1`)
    .get(card.prospectId, signalUrl) as {published_at: string | null} | undefined;
  if (!signal) return null;
  return {
    signal: {fact, url:signalUrl, publishedAt:card.reviewNote.match(/^Datation · (\d{4}-\d{2}-\d{2})\b/mu)?.[1] ?? signal.published_at},
    address: {url:addressUrl, observedAt:null},
  };
}

export function firstContactBlocker(prospectId: string, contactId: string, recipient: string) {
  const db = emailReviewDatabase();
  const tracked = db.prepare(`SELECT qualification_status FROM prospect_factory_prospects WHERE id=?`).get(prospectId);
  if (!tracked || !["to_qualify","qualified","to_contact"].includes(String(tracked.qualification_status)))
    return "Le statut du compte appelle une revue avant tout premier contact.";
  if (db.prepare(`SELECT 1 FROM prospect_factory_activities
    WHERE prospect_id=? AND (direction='outbound' AND activity_type='email'
      OR direction='inbound' AND (outcome='not_interested'
        OR lower(coalesce(json_extract(metadata_json,'$.kind'),'')) IN ('opt_out','opposition')
        OR lower(coalesce(json_extract(metadata_json,'$.inbound_kind'),'')) IN ('opt_out','opposition')))
    UNION ALL SELECT 1 FROM prospect_factory_email_deliveries
      WHERE (prospect_id=? OR contact_id=? OR lower(recipient_email)=lower(?)) AND state IN ('sent','sending','unknown')
    UNION ALL SELECT 1 FROM prospect_factory_email_schedules
      WHERE state NOT IN ('cancelled','schedule_failed') AND
        (prospect_id=? OR contact_id=? OR lower(json_extract(payload_json,'$.recipientEmail'))=lower(?))
    LIMIT 1`).get(prospectId,prospectId,contactId,recipient,prospectId,contactId,recipient))
    return "L’historique comporte déjà un envoi, une opposition ou une programmation à vérifier.";
  if (db.prepare(`SELECT 1 FROM prospect_factory_email_reviews
    WHERE prospect_id<>? AND lower(trim(recipient_email))=lower(?) LIMIT 1`).get(prospectId,recipient))
    return "Cette adresse figure déjà sur la carte d’une autre entreprise.";
  return null;
}

export function prepareSignature(body: string) {
  const mail = gmailConnectionStatus();
  if (!mail.email || !mail.signature?.html.trim() || !mail.signature.text.trim())
    return {ok:false,error:"Connectez la signature Gmail dans les paramètres d’envoi."} as const;
  const finalBody = emailTextWithSignature(emailBodyWithoutRedundantSignoff(body,mail.signature),mail.signature.text);
  if (wordCount(finalBody) > 99)
    return {ok:false,error:"Le message signé dépasse la limite de 99 mots."} as const;
  return {ok:true,sender:mail.email,signature:mail.signature} as const;
}

export function verifyMatchingPreparation(
  card: EmailReviewCard, batchId: string, proofs: Proofs,
): {cardId: string; error: null} | {cardId: null; error: string} {
  const invalid = (error: string) => ({cardId:null,error});
  const mail = prepareSignature(card.body);
  if (!mail.ok) return invalid(mail.error);
  if (!card.contactId || card.state !== "review" || card.blockers.length)
    return invalid("La carte demande une vérification d’identité, d’adresse ou de contenu.");
  const contact = emailReviewDatabase().prepare("SELECT email FROM prospect_factory_contacts WHERE prospect_id=? AND id=?")
    .get(card.prospectId,card.contactId);
  if (!contact?.email || String(contact.email).trim().toLowerCase() !== card.recipientEmail.toLowerCase())
    return invalid("Le destinataire de la carte diffère de l’adresse du contact vérifié.");
  const blocker = firstContactBlocker(card.prospectId, card.contactId, card.recipientEmail);
  if (blocker) return invalid(blocker);
  if (!publicSource(proofs.signal.url) || !publicSource(proofs.address.url))
    return invalid("Les preuves du signal et de l’adresse doivent être consultables en HTTPS.");
  const saved = recordEmailReviewPreparation(card.id,card.revision,{
    batchId, senderEmail:mail.sender, checkedAt:new Date().toISOString(), ...proofs,
  },mail.signature);
  if (!saved.preparation || !saved.signatureHtml) throw new Error("La préparation signée n’a pas été relue.");
  return {cardId:saved.id,error:null};
}
