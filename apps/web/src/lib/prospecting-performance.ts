import "server-only";

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type ProspectingPerformance,
  type ProspectingPerformanceFreshness,
  type ProspectingPerformanceSnapshot,
  prospectingPerformanceSnapshotSchema,
} from "./prospecting-performance-contract";

const freshnessWindowMs = 48 * 60 * 60 * 1000;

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

export async function readProspectingPerformance(): Promise<ProspectingPerformance> {
  const contents = await readFile(snapshotPath(), "utf8");
  // The contract also strips unlisted fields from the authenticated response.
  const snapshot = prospectingPerformanceSnapshotSchema.parse(JSON.parse(contents.replace(/^\uFEFF/, "")));
  validateReferences(snapshot);
  const now = Date.now();
  return {
    ...snapshot,
    freshness: { crm: freshness(snapshot.crmAsOf, now), gmail: freshness(snapshot.gmailAsOf, now) },
  };
}
