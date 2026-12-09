import "server-only";

import type { getBusinessIntelligence } from "@/lib/business-intelligence";

export type LeadSignalKind = "opportunity" | "attention" | "context";

export type LeadSignal = {
  id: string;
  label: string;
  detail: string;
  points: number;
  kind: LeadSignalKind;
  source: string;
  sourceUrl: string | null;
  referenceDate: string | null;
};

export type LeadScore = {
  score: number;
  band: "prioritaire" | "à qualifier" | "à surveiller";
  confidence: "élevée" | "moyenne" | "faible";
  positivePoints: number;
  attentionPoints: number;
  observedSignalCount: number;
  signals: LeadSignal[];
  methodology: string;
};

type Intelligence = Awaited<ReturnType<typeof getBusinessIntelligence>>;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function addSignal(signals: LeadSignal[], signal: LeadSignal) {
  if (signal.points === 0) return;
  signals.push(signal);
}

function latestDate(values: Array<string | null | undefined>) {
  return values.filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
}

/**
 * Transparent prospecting score for small businesses.
 * Missing data is never treated as a negative signal: it only lowers confidence.
 */
export function scoreLead(data: Intelligence): LeadScore {
  const signals: LeadSignal[] = [];
  const source = (name: string) => data.companyProfile.coverage.sources.find((item) => item.source === name)?.sourceUrl ?? null;

  if (data.recruitment.total > 0) addSignal(signals, {
    id: "recruitment",
    label: "Recrutement actif",
    detail: `${data.recruitment.total} offre(s) rattachée(s) par SIREN/SIRET`,
    points: clamp(12 + data.recruitment.total * 3, 12, 25),
    kind: "opportunity",
    source: "France Travail",
    sourceUrl: data.recruitment.sourceUrl,
    referenceDate: data.recruitment.retrievedAt
  });

  if (data.publicContracts.total > 0) addSignal(signals, {
    id: "public-contracts",
    label: "Commande publique récente",
    detail: `${data.publicContracts.total} marché(s) rattaché(s)`,
    points: clamp(10 + data.publicContracts.total * 2, 10, 20),
    kind: "opportunity",
    source: "DECP",
    sourceUrl: data.publicContracts.contracts[0]?.sourceUrl ?? source("DECP"),
    referenceDate: data.publicContracts.latestDate
  });

  const publicAidCount = data.publicGrants.total + data.ademeAids.total + data.fondsVert.total;
  if (publicAidCount > 0) addSignal(signals, {
    id: "public-aids",
    label: "Dynamique de financement public",
    detail: `${publicAidCount} aide(s) ou projet(s) publié(s)`,
    points: clamp(6 + publicAidCount, 6, 15),
    kind: "opportunity",
    source: "SCDL / ADEME / Fonds vert",
    sourceUrl: data.publicGrants.schemaUrl,
    referenceDate: latestDate([data.publicGrants.latestDate, data.ademeAids.latestDate, data.fondsVert.latestYear ? String(data.fondsVert.latestYear) : null])
  });

  if (data.websites.offeringsCount > 0 || data.companyProfile.services.length > 0) addSignal(signals, {
    id: "observed-offer",
    label: "Offre commerciale observable",
    detail: `${data.websites.offeringsCount + data.companyProfile.services.length} prestation(s) explicitement observée(s)`,
    points: 8,
    kind: "opportunity",
    source: "Sites publics / OSM",
    sourceUrl: source("Sites publics") ?? source("OSM"),
    referenceDate: data.websites.generatedAt ?? data.companyProfile.coverage.generatedAt
  });

  if (data.osmPresence.total > 0 || data.websites.accessibleSitesCount > 0) addSignal(signals, {
    id: "local-presence",
    label: "Présence locale vérifiable",
    detail: `${data.osmPresence.total + data.websites.accessibleSitesCount} présence(s) ou site(s) public(s)`,
    points: 5,
    kind: "context",
    source: "OSM / Sites publics",
    sourceUrl: source("OSM") ?? source("Sites publics"),
    referenceDate: latestDate([data.osmPresence.sourceReferenceDate, data.websites.generatedAt])
  });

  if (data.financialRatios.total > 0 || data.detailedFinancials.total > 0) addSignal(signals, {
    id: "financial-publication",
    label: "Données financières publiées",
    detail: `${data.financialRatios.total + data.detailedFinancials.total} exercice(s) indexé(s)`,
    points: 5,
    kind: "context",
    source: "BCE / INPI",
    sourceUrl: data.financialRatios.sourceUrl ?? data.detailedFinancials.sourceUrl,
    referenceDate: latestDate([data.financialRatios.latestClosingDate, data.detailedFinancials.latestClosingDate])
  });

  const riskEvents = data.bodacc.events.filter((event) => /liquidation|cessation|radiation|dissolution|redressement/i.test(`${event.title} ${event.type}`));
  if (riskEvents.length > 0) addSignal(signals, {
    id: "legal-attention",
    label: "Événement légal à vérifier",
    detail: `${riskEvents.length} événement(s) BODACC sensible(s) détecté(s)`,
    points: -clamp(8 + riskEvents.length * 3, 8, 20),
    kind: "attention",
    source: "BODACC",
    sourceUrl: riskEvents[0]?.url ?? data.bodacc.sourceUrl,
    referenceDate: riskEvents[0]?.date ?? data.bodacc.retrievedAt
  });

  const positivePoints = signals.filter((signal) => signal.points > 0).reduce((sum, signal) => sum + signal.points, 0);
  const attentionPoints = Math.abs(signals.filter((signal) => signal.points < 0).reduce((sum, signal) => sum + signal.points, 0));
  const score = clamp(25 + positivePoints - attentionPoints, 0, 100);
  const observedSignalCount = signals.length;
  const evidenceCount = data.companyProfile.coverage.evidenceCount;
  const confidence = evidenceCount >= 8 ? "élevée" : evidenceCount >= 3 ? "moyenne" : "faible";
  const band = score >= 65 ? "prioritaire" : score >= 40 ? "à qualifier" : "à surveiller";

  return {
    score,
    band,
    confidence,
    positivePoints,
    attentionPoints,
    observedSignalCount,
    signals: signals.sort((left, right) => Math.abs(right.points) - Math.abs(left.points)),
    methodology: "Score indicatif : signaux publics positifs et événements à vérifier. Une donnée absente ne constitue jamais un signal négatif, particulièrement pour les TPE/PME. Les sources et dates restent visibles pour validation humaine."
  };
}
