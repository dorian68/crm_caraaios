import type { ResearchGoal, WebEnrichmentCandidate, WebEnrichmentCoverage, WebEnrichmentRun } from "./prospect-web-enrichment-contract";

export const enrichmentGoals: ResearchGoal[] = ["identity", "business", "commercial_contact", "decision_maker", "corroboration"];
export const enrichmentGoalLabels: Record<ResearchGoal, string> = { identity: "Identité", business: "Activité", commercial_contact: "Coordonnées utiles", decision_maker: "Interlocuteurs", corroboration: "Sources croisées" };
const host = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } };
// A corporate subdomain is the same publisher, never an independent confirmation.
export function sourcePublisher(url: string) {
  const parts = host(url).split(".");
  if (parts.length < 3) return parts.join(".");
  const suffix = parts.slice(-2).join(".");
  return ["co.uk", "com.au", "gouv.fr", "data.gouv.fr"].includes(suffix) ? parts.slice(-3).join(".") : suffix;
}
export function buildEnrichmentCoverage(candidates: WebEnrichmentCandidate[], sources: WebEnrichmentRun["sources"], attemptedGoals: ResearchGoal[] = enrichmentGoals, stopReason = "Recherche en cours"): WebEnrichmentCoverage {
  const useful = candidates.filter(c => !c.disputed);
  const evidence = (c: WebEnrichmentCandidate) => c.evidenceSources?.length ? c.evidenceSources : [{ url: c.sourceUrl, excerpt: c.excerpt, collectedAt: c.collectedAt }];
  const corroborated = (c: WebEnrichmentCandidate) => new Set(evidence(c).map(e => e.sourceKind === "company" ? "company" : e.sourceKind === "registry" ? "registry" : sourcePublisher(e.url)).filter(Boolean)).size >= 2;
  const identity = sources.filter(s => s.identity === "matched" && s.status === 200);
  const forGoal = (goal: ResearchGoal) => useful.filter(c => goal === "identity" ? c.field === "website" && c.confidence === "identity"
    : goal === "business" ? c.field === "business" || c.field === "fact"
    : goal === "commercial_contact" ? (c.field === "email" || c.field === "phone") && c.recommended === true && (c.purpose === "commercial" || c.purpose === "general" || c.purpose === "personal")
    : goal === "decision_maker" ? c.field === "contact" && c.recommended === true && Boolean(c.person?.title)
    : corroborated(c));
  const goals = enrichmentGoals.map(goal => {
    const items = forGoal(goal), urls = [...new Set([...items.flatMap(c => evidence(c).map(e => e.url)), ...(goal === "identity" ? identity.map(s => s.url) : [])])];
    const found = items.length > 0 || (goal === "identity" && identity.length > 0);
    const conflict = candidates.some(c => c.disputed && (goal === "commercial_contact" ? c.field === "email" || c.field === "phone" : goal === "identity" ? c.field === "website" : goal === "decision_maker" ? c.field === "contact" : goal === "business" ? c.field === "business" || c.field === "fact" : false));
    const blocked = !found && attemptedGoals.includes(goal) && sources.length > 0 && sources.every(s => s.error || s.status !== 200);
    const status = conflict ? "conflicting" : found ? items.some(corroborated) ? "corroborated" : "found" : blocked ? "blocked" : "missing";
    const detail = status === "conflicting" ? "Des preuves incompatibles restent à examiner." : found ? goal === "corroboration" ? "Une même information est retrouvée chez au moins deux éditeurs distincts. L’indépendance éditoriale reste à examiner." : `${items.length || identity.length} élément(s) sourcé(s).` : blocked ? "Les sources accessibles n’ont pas permis la lecture." : attemptedGoals.includes(goal) ? "Recherché, aucune preuve suffisante trouvée." : "Recherche à poursuivre.";
    return { goal, status, evidenceIds: items.map(c => c.id), sources: urls, detail } as WebEnrichmentCoverage["goals"][number];
  });
  const complete = goals.every(g => g.status === "found" || g.status === "corroborated");
  return { status: complete ? "complete" : goals.some(g => g.status === "found" || g.status === "corroborated") ? "partial" : "insufficient", goals, stopReason };
}
