import "server-only";

import { searchEnrichmentSignals } from "@/lib/enrichment-search";
import { parseNaturalSearchIntent, type NaturalSearchIntent } from "@/lib/search-query";

export type SearchDocument = {
  establishmentId: string;
  siren: string;
  name: string;
  legalName: string;
  commune: string;
  sector: string;
  nafCode: string;
  address: string;
  description: string;
  workforceBand?: string | null;
  workforceYear?: number | null;
  isHeadOffice?: boolean;
  url: string;
};

export type SearchRetrieval = {
  mode: "local-rag";
  interpretation: NaturalSearchIntent;
  answer: string;
  evidence: Array<{
    resultId: string;
    siren: string;
    passages: Array<{ text: string; source: string; sourceUrl: string | null; confidence: "high" | "medium" | "low" }>;
  }>;
  sources: string[];
  limitations: string[];
};

export function buildSearchRetrieval(rawQuery: string, results: SearchDocument[], options: { sectors?: string[]; communes?: string[] } = {}): SearchRetrieval {
  const interpretation = parseNaturalSearchIntent(rawQuery, options);
  const enrichment = new Map(searchEnrichmentSignals(rawQuery, 24).map((hit) => [hit.siren, hit]));
  const evidence = results.slice(0, 24).map((result) => {
    const passages: SearchRetrieval["evidence"][number]["passages"] = [
      { text: `${result.name} · ${result.legalName}`, source: "SIRENE", sourceUrl: "https://www.insee.fr/fr/information/2015441", confidence: "high" },
      { text: `${result.sector} · NAF ${result.nafCode} · ${result.commune}`, source: "SIRENE / NAF", sourceUrl: "https://www.insee.fr/fr/information/2120875", confidence: "high" },
      { text: result.description, source: "Activité publiée", sourceUrl: null, confidence: "medium" }
    ];
    const signal = enrichment.get(result.siren);
    if (signal) passages.push({ text: signal.matchedText, source: signal.source, sourceUrl: null, confidence: signal.source === "Presse" ? "low" : "medium" });
    return { resultId: result.establishmentId, siren: result.siren, passages };
  });
  const sources = [...new Set(evidence.flatMap((item) => item.passages.map((passage) => passage.source)))];
  const interpretationText = interpretation.explanation || "recherche générale";
  return {
    mode: "local-rag",
    interpretation,
    answer: results.length
      ? `${results.length} résultat(s) récupéré(s) pour ${interpretationText}. Les extraits ci-dessous sont les preuves locales utilisées pour classer les résultats.`
      : `Aucun résultat local pour ${interpretationText}. Une absence de résultat ne prouve pas l'absence d'une entreprise ou d'un signal.`,
    evidence,
    sources,
    limitations: [
      "La récupération est locale et sourcée ; elle ne génère pas de fait absent des index.",
      "Les données faibles ou manquantes des TPE/PME ne sont pas transformées en signaux négatifs.",
      "Les résultats issus de sites communautaires ou de presse doivent être vérifiés avant contact."
    ]
  };
}
