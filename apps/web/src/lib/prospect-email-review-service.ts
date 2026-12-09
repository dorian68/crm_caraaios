import "server-only";
import { EmailReviewError, ensureEmailDeliveryActivity, findEmailDelivery, getEmailReviewCard, markEmailDelivery, reserveEmailDelivery } from "./prospect-email-review-db";
import { gmailAccessToken, GmailSendError, submitGmailMessage } from "./prospect-gmail";

export async function sendReviewedEmail(key: string, expectedRevision: string, actorRole: "SUPER_ADMIN" | "DATA_ADMIN") {
  const existing = findEmailDelivery(key);
  if (existing?.state === "sent") return { delivery:ensureEmailDeliveryActivity(existing),alreadySent:true };
  if (existing && ["sending","unknown"].includes(existing.state)) throw new EmailReviewError("L’envoi de cet e-mail est déjà en cours ou doit être vérifié dans Gmail.","EMAIL_ALREADY_SUBMITTED");
  const card = getEmailReviewCard(key);
  if (card.revision !== expectedRevision) throw new EmailReviewError("Cet e-mail a changé. Actualisez la carte.","EMAIL_VERSION_CONFLICT");
  if (card.blockers.length) throw new EmailReviewError(card.blockers.join(". "),"EMAIL_INCOMPLETE",422);
  const mailbox = await gmailAccessToken();
  const reserved = reserveEmailDelivery(key,expectedRevision,mailbox.email,actorRole,mailbox.signature);
  if (!reserved.reserved) {
    if (reserved.delivery.state === "sent") return {delivery:ensureEmailDeliveryActivity(reserved.delivery),alreadySent:true};
    throw new EmailReviewError("L’envoi est déjà en cours.","EMAIL_ALREADY_SUBMITTED");
  }
  let providerMessageId: string;
  try { providerMessageId = await submitGmailMessage(reserved.delivery,mailbox.accessToken); }
  catch (error) {
    const uncertain = !(error instanceof GmailSendError) || error.uncertain;
    markEmailDelivery(key,uncertain ? "unknown" : "failed");
    throw new EmailReviewError(error instanceof GmailSendError ? error.message : "L’envoi doit être vérifié dans Gmail.",uncertain ? "EMAIL_SEND_UNCERTAIN" : "EMAIL_SEND_REJECTED",502);
  }
  // Persist Google's receipt before writing the activity. A retry repairs the
  // journal using its idempotency key and can never send this message again.
  const delivery = markEmailDelivery(key,"sent",providerMessageId);
  return {delivery:ensureEmailDeliveryActivity(delivery),alreadySent:false};
}
