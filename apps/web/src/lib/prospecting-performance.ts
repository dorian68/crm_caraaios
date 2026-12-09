import "server-only";

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getProspectCrmDatabase, listConfirmedGmailReceipts } from "./prospect-factory-crm-db";
import {
  type ProspectingPerformance,
  type ProspectingPerformanceFreshness,
  type ProspectingPerformanceSnapshot,
  prospectingPerformanceSnapshotSchema,
} from "./prospecting-performance-contract";

const freshnessWindowMs = 48 * 60 * 60 * 1000;
const waveTwoCampaign = "guadeloupe-vague-2";
const waveTwoReviewMarker = "Révision Guadeloupe · vague 2 · Brouillon signé préparé";
const unassignedCampaign = { id: "crm-envois-confirmes", label: "Départs CRM hors campagne attribuée" };
const gmailIdPattern = /^[a-f\d]{12,24}$/i;
const returnKinds: Readonly<Record<string, string>> = {
  reply: "reply", replied: "reply", reply_declined: "reply", reply_neutral: "reply", not_interested: "reply",
  positive: "positive", interested: "positive", reply_positive: "positive", referral: "referral",
  opt_out: "opposition", opposition: "opposition", bounce: "bounce", bounce_permanent: "bounce",
  delay: "delay", bounce_temporary: "delay", challenge: "challenge", antispam: "challenge",
  auto: "auto", auto_reply: "auto", departed: "auto_referral", auto_referral: "auto_referral",
};

function snapshotPath() {
  const cwd = process.cwd();
  const projectRoot = cwd.replaceAll("\\", "/").endsWith("/apps/web")
    ? resolve(cwd, "../..")
    : cwd;
  return resolve(process.env.PROSPECTING_PERFORMANCE_SNAPSHOT_PATH?.trim()
    || resolve(projectRoot, "data/private/prospecting-performance.json"));
}

function freshness(timestamp: string | null, now: number): ProspectingPerformanceFreshness {
  if (!timestamp) return "unavailable";
  return now - Date.parse(timestamp) >= freshnessWindowMs ? "stale" : "recent";
}

function distinctIds(rows: readonly { id: string }[]) {
  const ids = new Set(rows.map(({ id }) => id));
  if (ids.size !== rows.length) throw new Error("Duplicate prospecting performance identifier");
  return ids;
}

function validateReferences(snapshot: ProspectingPerformanceSnapshot) {
  const accountIds = distinctIds(snapshot.accounts);
  const campaignIds = distinctIds(snapshot.campaigns);
  const sendIds = distinctIds(snapshot.sends);
  distinctIds(snapshot.returns);
  const targetKeys = new Set<string>();
  for (const { accountId, campaign } of snapshot.targets) {
    const key = JSON.stringify([campaign, accountId]);
    if (!accountIds.has(accountId) || !campaignIds.has(campaign) || targetKeys.has(key)) {
      throw new Error("Invalid prospecting performance target reference");
    }
    targetKeys.add(key);
  }
  for (const { accountId, campaign } of snapshot.sends) {
    if ((accountId !== null && !accountIds.has(accountId)) || !campaignIds.has(campaign)) {
      throw new Error("Invalid prospecting performance send reference");
    }
  }
  for (const { sendId } of snapshot.returns) {
    if (!sendIds.has(sendId)) throw new Error("Invalid prospecting performance return reference");
  }
}

function parseInboundMetadata(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

function exactGmailId(...values: unknown[]) {
  return values.find((value): value is string => typeof value === "string" && gmailIdPattern.test(value));
}

/** Enrich the historical Gmail survey with current CRM rows and deduplicated provider receipts. */
function reconcileCrmSnapshot(snapshot: ProspectingPerformanceSnapshot, asOf: string): ProspectingPerformanceSnapshot {
  const db = getProspectCrmDatabase();
  const crmAccounts = db.prepare(`SELECT id, company_name, siren, territory, city, vertical,
    source_activity_detail, source_employee_range, employee_count_estimate FROM prospect_factory_prospects`).all() as Array<{
      id: string; company_name: string; siren: string | null; territory: string | null; city: string | null;
      vertical: string | null; source_activity_detail: string | null; source_employee_range: string | null; employee_count_estimate: number | null;
    }>;
  const existingAccounts = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const accounts = crmAccounts.map((row): ProspectingPerformanceSnapshot["accounts"][number] => {
    const identity = { id: row.id, name: row.company_name, siren: row.siren, territory: row.territory, city: row.city };
    const existing = existingAccounts.get(row.id);
    if (existing) return { ...existing, ...identity, siren: row.siren ?? existing.siren };
    return {
      ...identity, sector: null, sectorCode: null, sectorQuality: null, sectorSource: null, sectorUrl: null, ape: null,
      sectorRaw: row.vertical, activityRaw: row.source_activity_detail,
      employeeBand: row.employee_count_estimate !== null ? String(row.employee_count_estimate) : null,
      employeeYear: null, employeeQuality: row.employee_count_estimate !== null ? "indicative" : null,
      employeeScope: row.employee_count_estimate !== null ? "scope_unverified" : null, employeeRaw: row.source_employee_range,
    };
  });
  const accountIds = new Set(accounts.map((account) => account.id));
  const hasReviewTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prospect_factory_email_reviews'").get();
  const waveReviews = hasReviewTable ? db.prepare(`SELECT review_key, prospect_id, state, NULLIF(TRIM(recipient_email),'') IS NOT NULL AS has_address
    FROM prospect_factory_email_reviews WHERE instr(review_note, ?) > 0`).all(waveTwoReviewMarker) as Array<{
      review_key: string; prospect_id: string; state: string; has_address: number;
    }> : [];
  const reviewsByKey = new Map(waveReviews.map((review) => [review.review_key, review]));
  const reviewsByAccount = new Map<string, typeof waveReviews[number] | null>();
  for (const review of waveReviews) reviewsByAccount.set(review.prospect_id, reviewsByAccount.has(review.prospect_id) ? null : review);

  const receipts = listConfirmedGmailReceipts(db).filter((receipt) => receipt.sentAt <= asOf);
  const receiptsByKey = new Map(receipts.map((receipt) => [receipt.reviewKey, receipt]));
  const targets = snapshot.targets.filter((target) => accountIds.has(target.accountId)).map((target) => {
    if (target.campaign !== waveTwoCampaign) return target;
    const review = reviewsByAccount.get(target.accountId);
    if (!review) return target;
    const receipt = receiptsByKey.get(review.review_key);
    const sent = receipt?.prospectId === target.accountId;
    return { ...target, hasAddress: Boolean(review.has_address), state: sent ? "sent" : review.state };
  });
  const waveTargets = new Map(targets.filter((target) => target.campaign === waveTwoCampaign).map((target) => [target.accountId, target]));
  const sends = new Map(snapshot.sends.map((send) => [send.id, {
    ...send, accountId: send.accountId && accountIds.has(send.accountId) ? send.accountId : null,
  }]));
  const campaigns = new Map(snapshot.campaigns.map((campaign) => [campaign.id, campaign]));
  let latestLinkedActivityAt = snapshot.latestLinkedActivityAt ?? null;
  for (const receipt of receipts) {
    if (sends.has(receipt.providerMessageId)) continue;
    const review = reviewsByKey.get(receipt.reviewKey);
    const target = review?.prospect_id === receipt.prospectId ? waveTargets.get(receipt.prospectId) : undefined;
    const campaign = target?.campaign ?? unassignedCampaign.id;
    if (!target) campaigns.set(unassignedCampaign.id, unassignedCampaign);
    const address = receipt.senderEmail;
    const link = gmailIdPattern.test(receipt.providerMessageId) && address && /^[^\s@]+@[^\s@]+$/.test(address)
      ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(address)}#all/${receipt.providerMessageId}` : null;
    sends.set(receipt.providerMessageId, {
      id: receipt.providerMessageId, accountId: accountIds.has(receipt.prospectId) ? receipt.prospectId : null,
      campaign, phase: target ? "initial" : "confirmation", at: receipt.sentAt,
      box: target?.box ?? null, signal: target?.signal ?? null, source: "Reçu Gmail du CRM", link,
    });
    if (!latestLinkedActivityAt || Date.parse(receipt.sentAt) > Date.parse(latestLinkedActivityAt)) {
      latestLinkedActivityAt = receipt.sentAt;
    }
  }
  const returns = new Map(snapshot.returns.map((reply) => [reply.id, reply]));
  const inbound = db.prepare(`SELECT prospect_id, occurred_at, outcome, metadata_json, idempotency_key, body
    FROM prospect_factory_activities WHERE direction='inbound' AND (activity_type='email' OR detail_type='email')
    AND occurred_at <= ? AND (idempotency_key LIKE 'gmail-%' OR metadata_json IS NOT NULL)`)
    .all(asOf) as Array<{ prospect_id: string; occurred_at: string; outcome: string | null; metadata_json: string | null; idempotency_key: string | null; body: string | null }>;
  for (const activity of inbound) {
    const metadata = parseInboundMetadata(activity.metadata_json);
    const incoming = exactGmailId(metadata.provider_message_id, metadata.gmail_message_id,
      activity.idempotency_key?.match(/^gmail-(?:inbound|received):([a-f\d]{12,24})\b/i)?.[1]);
    if (!incoming || returns.has(incoming) || sends.has(incoming)) continue;
    const related = exactGmailId(metadata.related_provider_message_id, metadata.original_provider_message_id, metadata.related_gmail_message_id,
      activity.body?.match(/^(?:En réponse au message Gmail\s+|Envoi Gmail associ[ée]\s*:\s*|Message original (?:v[ée]rifi[ée] dans )?Gmail\s*:\s*|Message Gmail initial\s*:\s*)<?([a-f\d]{12,24})\b/imu)?.[1]);
    const send = related ? sends.get(related) : undefined;
    const at = Date.parse(activity.occurred_at);
    if (!send || send.accountId !== activity.prospect_id || !Number.isFinite(at) || at < Date.parse(send.at)) continue;
    const classification = metadata.inbound_kind ?? metadata.kind ?? activity.outcome;
    const kind = typeof classification === "string" && Object.hasOwn(returnKinds, classification) ? returnKinds[classification] : null;
    if (!kind) continue;
    const normalizedAt = new Date(at).toISOString();
    const mailbox = send.link?.startsWith("https://mail.google.com/mail/") ? new URL(send.link).searchParams.get("authuser") : null;
    returns.set(incoming, { id: incoming, sendId: send.id, at: normalizedAt, kind, source: "Activité Gmail rapprochée dans le CRM",
      link: mailbox ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(mailbox)}#all/${incoming}` : null });
    if (!latestLinkedActivityAt || at > Date.parse(latestLinkedActivityAt)) latestLinkedActivityAt = normalizedAt;
  }
  return { ...snapshot, crmAsOf: asOf, accounts, targets, sends: [...sends.values()], returns: [...returns.values()],
    campaigns: [...campaigns.values()], latestLinkedActivityAt };
}

export async function readProspectingPerformance(): Promise<ProspectingPerformance> {
  const contents = await readFile(snapshotPath(), "utf8");
  // The contract also strips unlisted fields from the authenticated response.
  const snapshot = prospectingPerformanceSnapshotSchema.parse(JSON.parse(contents.replace(/^\uFEFF/, "")));
  validateReferences(snapshot);
  const now = Date.now();
  const liveSnapshot = reconcileCrmSnapshot(snapshot, new Date(now).toISOString());
  return {
    ...liveSnapshot,
    freshness: { crm: freshness(liveSnapshot.crmAsOf, now), gmail: freshness(liveSnapshot.gmailAsOf, now) },
  };
}
