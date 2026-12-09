import { assembleProspectStrategies } from "./prospect-strategy";

export type EmailCompanyStrategy = Parameters<typeof assembleProspectStrategies>[0][number];

const SUMMARY_LIMIT = 280;

function plainExcerpt(value: string): string | null {
  const plain = value
    .replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]+\)/g, (_, label: string) => /^(?:S|V|P)\d/i.test(label) ? "" : label)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\[(?:(?:S|V|P)\d+(?:\s*[,–—-]\s*(?:(?:S|V|P)?\d+))*)\]/gi, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\[F\]/gi, "")
    .replace(/^\s*[-*•]\s*/, "")
    .replace(/^\s*(?:Métier|Business|Ce qu[’']elle (?:vend|fait)|Ce que l[’']entreprise (?:vend|fait))\s*[.:]\s*/i, "")
    .replace(/\s+S\d+(?:\s*[/,]\s*S?\d+)+\.?\s*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/([.!?])(?:\s+\.)+(?=\s|$)/g, "$1")
    .trim();
  if (!plain || plain.length < 15) return null;
  if (plain.length <= SUMMARY_LIMIT) return plain;
  const shortened = plain.slice(0, SUMMARY_LIMIT - 1);
  return `${shortened.slice(0, shortened.lastIndexOf(" ")).replace(/[\s,;:]$/, "")}…`;
}

function briefBusiness(body: string): string | null {
  const brief = body.match(/^##\s+1\.\s+Brief[^\n]*\n+([\s\S]*)/im)?.[1].split(/^##\s/m)[0];
  if (!brief) return null;
  for (const line of brief.split(/\r?\n/)) {
    // Only the report's factual business opening belongs on a swipe card.
    // Targeting assumptions and proposed reporting work remain in the strategy.
    if (!/\[F\]/i.test(line) || /^\s*[#|]/.test(line)) continue;
    const factual = line.split(/(?:\*\*)?\[(?:D|H|F\/NT)\]/i)[0];
    return plainExcerpt(factual);
  }
  return null;
}

function olderBusiness(body: string): string | null {
  const firstParagraph = body.match(/^##\s+Ciblage BDR[^\n]*\n+([^\n]+(?:\n(?!\n|#)[^\n]+)*)/im)?.[1];
  if (!firstParagraph) return null;
  // Older reports mix the business description and the prospecting plan in one
  // paragraph. Keep just the opening sentence, never the suggested outreach.
  const opening = firstParagraph.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? firstParagraph;
  if (!/\b(?:vend|commercialise|propose|fournit|présente|combine|est une? (?:filiale|entreprise|société)|équipements|solutions)\b/i.test(opening)) return null;
  return plainExcerpt(opening);
}

/** Read-only excerpt of saved research; never inferred from an email or angle. */
export function emailCompanySummary(
  research: { businessSummary?: string | null; activityDetail?: string | null },
  strategies: readonly EmailCompanyStrategy[] = []
): string | null {
  const reports = assembleProspectStrategies(strategies);
  for (const report of reports) {
    const summary = briefBusiness(report.body);
    if (summary) return summary;
  }
  for (const source of [research.businessSummary, research.activityDetail?.split(/\r?\n\s*\r?\n/)[0]]) {
    if (source?.trim()) {
      const summary = plainExcerpt(source);
      if (summary) return summary;
    }
  }
  for (const report of reports) {
    const summary = olderBusiness(report.body);
    if (summary) return summary;
  }
  return null;
}
