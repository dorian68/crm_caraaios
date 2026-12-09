import type { ProspectActivity } from "./prospect-factory-crm-contract";

type StrategyActivity = Pick<ProspectActivity, "id" | "type" | "subject" | "body" | "occurredAt" | "recordedAt" | "createdAt"> & {
  detailType?: string | null;
  metadata?: Record<string, unknown>;
};

export type ProspectStrategyReport = {
  id: string;
  title: string;
  occurredAt: string;
  reportDate: string | null;
  body: string;
  partCount: number;
  expectedPartCount: number;
  missingParts: number[];
  kind: "analysis" | "note";
  sourceUrls: string[];
};

function reportIdentity(activity: StrategyActivity) {
  const subject = activity.subject?.trim() || "Analyse stratégique";
  const suffix = subject.match(/\s*(?:\((\d+)\s*\/\s*(\d+)\)|[—–·-]\s*(\d+)\s*\/\s*(\d+))\s*$/);
  const dated = subject.match(/^(.*?strat[ée]gie)\s*·\s*(\d+)\s*\/\s*(\d+)\b/i);
  const match = suffix ?? dated;
  const title = suffix ? subject.slice(0, suffix.index).trim() : dated ? dated[1].trim() : subject;
  const index = Number(suffix?.[1] ?? suffix?.[3] ?? dated?.[2] ?? 1);
  const total = Number(suffix?.[2] ?? suffix?.[4] ?? dated?.[3] ?? 1);
  const numbered = Boolean(match) && Number.isInteger(index) && index > 0 && index <= total && total <= 1000;
  return { title, index: numbered ? index : 1, total: numbered ? total : 1, key: numbered ? `${title}|${total}` : activity.id };
}

function dateInTitle(title: string) {
  const iso = title.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  const french = title.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  return french ? `${french[3]}-${french[2]}-${french[1]}` : null;
}

/** Reconstruct the saved reports without copying or changing historical notes. */
export function assembleProspectStrategies(activities: readonly StrategyActivity[]): ProspectStrategyReport[] {
  const groups = new Map<string, { title: string; total: number; parts: Map<number, StrategyActivity> }>();
  for (const activity of activities) {
    if (activity.type !== "note" || (activity.detailType !== "strategy" && !/strat[ée]g/i.test(activity.subject ?? ""))) continue;
    const identity = reportIdentity(activity);
    const group = groups.get(identity.key) ?? { title: identity.title, total: identity.total, parts: new Map<number, StrategyActivity>() };
    const previous = group.parts.get(identity.index);
    if (!previous || (activity.recordedAt || activity.createdAt).localeCompare(previous.recordedAt || previous.createdAt) >= 0) {
      group.parts.set(identity.index, activity);
    }
    groups.set(identity.key, group);
  }
  return [...groups.values()].map((group) => {
    const parts = [...group.parts.entries()].sort(([left], [right]) => left - right);
    const latest = parts.map(([, activity]) => activity).sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))[0];
    return {
      id: parts[0][1].id,
      title: group.title,
      occurredAt: latest.occurredAt,
      reportDate: dateInTitle(group.title),
      body: parts.map(([, activity]) => activity.body).join("\n\n"),
      partCount: parts.length,
      expectedPartCount: group.total,
      missingParts: Array.from({ length: group.total }, (_, index) => index + 1).filter((index) => !group.parts.has(index)),
      kind: group.total > 1 || /^analyse\b/i.test(group.title) || /^#\s+analyse strat[ée]g/im.test(parts[0][1].body) ? "analysis" as const : "note" as const,
      sourceUrls: [...new Set(parts.flatMap(([, activity]) => {
        const urls = activity.metadata?.source_urls;
        return Array.isArray(urls) ? urls.filter((url): url is string => typeof url === "string" && /^https?:\/\//i.test(url)) : [];
      }))]
    };
  }).sort((left, right) => Number(right.kind === "analysis") - Number(left.kind === "analysis")
    || (right.reportDate ?? right.occurredAt).localeCompare(left.reportDate ?? left.occurredAt)
    || right.occurredAt.localeCompare(left.occurredAt));
}
