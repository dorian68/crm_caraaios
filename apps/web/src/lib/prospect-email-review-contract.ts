export type EmailReviewState = "ready" | "review" | "sending" | "sent" | "failed" | "unknown" | "scheduling" | "scheduled" | "schedule_unknown" | "schedule_failed";
export type EmailScheduleState = "scheduling" | "scheduled" | "schedule_unknown" | "schedule_failed" | "cancelled" | "sent";
export type EmailScheduleStatus = {
  id: string; state: EmailScheduleState; scheduledAt: string; timezone: "Europe/Paris";
  senderEmail: string; error: string; providerMessageId: string | null; sentAt: string | null;
};
export type GmailSchedulerStatus = {
  configured: boolean; connected: boolean; email: string | null;
  nextScheduledAt: string; timezone: "Europe/Paris"; message: string;
  quotaRemaining?: number | null;
  replySupported?: boolean; maintenanceSupported?: boolean; serviceRevision?: string;
  storedJobs?: number; archivedReceipts?: number; propertyBytes?: number;
};
export type EmailScheduleReconciliation = {
  changed: number;
  pending: number;
  nextCheckAt: string | null;
};
export type LemlistEnrichment = {
  id: string; state: "starting" | "pending" | "completed" | "failed" | "unknown";
  email: string; emailStatus: string; linkedin: string; message: string; updatedAt: string;
};
export type EmailReviewPreparation = {
  batchId: string;
  checkedAt: string;
  senderEmail: string;
  signal: { fact: string; url: string; publishedAt: string | null };
  address: { url: string; observedAt: string | null };
};
export type EmailReviewCard = {
  id: string;
  prospectId: string;
  companyName: string;
  companySummary?: string | null;
  contactId: string | null;
  contactName: string;
  contactTitle: string | null;
  recipientEmail: string;
  subject: string;
  body: string;
  context: string;
  priority: string;
  state: EmailReviewState;
  revision: string;
  updatedAt: string;
  sentAt: string | null;
  activityRecorded?: boolean;
  deliveryId?: string | null;
  schedule?: EmailScheduleStatus | null;
  reviewNote: string;
  blockers: string[];
  signatureHtml?: string;
  signatureText?: string;
  preparation?: EmailReviewPreparation;
  preparationBatchIds?: string[];
  contactLinkedin?: string;
  emailListMatch?: {entryId:string|null;name:string;email:string;matchedAt:string};
  enrichment?: LemlistEnrichment | null;
  enrichmentBlocker?: string;
  source?: {
    name: string; number: number; variant: "P4" | "P5";
    p4: string; p5: string; evidence: string; attention: string[];
    references: {title:string;url:string}[]; blocked: string; identityNeedsConfirmation: boolean;
  };
};
export type GmailSignature = { html: string; text: string; syncedAt: string | null; needsReconnect: boolean };
export type GmailConnectionStatus = { configured: boolean; connected: boolean; email: string | null; signature: GmailSignature | null };
export type EmailReviewQueue = {
  cards: EmailReviewCard[];
  counts: { ready: number; review: number; sent: number; incomplete: number; scheduled?: number };
  mailbox: GmailConnectionStatus;
  scheduler?: GmailSchedulerStatus;
  reconciliation?: EmailScheduleReconciliation | null;
  lemlist?: {configured:boolean};
  emailList?: import("./prospect-email-list-contract").EmailListStatus;
};
export type EmailReviewEdit = { subject: string; body: string; recipientEmail: string; reviewNote?: string };

export const EMAIL_REVIEW_RESTORE_BATCH_SIZE = 100;
export type EmailReviewRestoreResult =
  | { id: string; ok: true; card: EmailReviewCard }
  | { id: string; ok: false; error: string; code: string; card?: EmailReviewCard };
