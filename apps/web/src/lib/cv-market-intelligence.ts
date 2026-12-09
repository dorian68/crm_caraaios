import "server-only";

import { getBusinessIntelligence } from "@/lib/business-intelligence";
import { getEnterpriseLocationsBySiren, searchProspectingDatabase, serializeEnterpriseRows } from "@/lib/enterprise-db";
import { searchEnrichmentSignals } from "@/lib/enrichment-search";
import type { RecruitmentSignals } from "@/lib/france-travail";
import { scoreLead } from "@/lib/lead-scoring";

export const CV_MARKET_SCHEMA_VERSION = "cv-market-v2";
export const CV_MARKET_TAXONOMY_VERSION = "local-taxonomy-2026-07";
export const CV_MARKET_SCORING_VERSION = "market-fit-v2";

export type CvIntent = "employment" | "spontaneous_application";
export type CvConfidence = "élevée" | "moyenne" | "faible";
export type CvEvidenceKind = "profile" | "capability" | "demand" | "coverage" | "counter";

export type CvEvidence = {
  id: string;
  kind: CvEvidenceKind;
  label: string;
  detail: string;
  source: string;
  sourceUrl: string | null;
  referenceDate: string | null;
  confidence: CvConfidence;
  scope: "local_establishment" | "legal_unit" | "unknown";
  recruitmentStatus?: "active_exact" | "historical" | "unknown";
  identityMatched?: boolean;
  validTo?: string | null;
};

export type CvProfileItem = {
  id: string;
  label: string;
  normalizedLabel: string;
  confidence: number;
  status: "extracted" | "inferred" | "user_confirmed" | "needs_confirmation" | "excluded";
  evidence: string[];
};

export type CvMarketProfile = {
  profileId?: string;
  schemaVersion?: string;
  intent?: CvIntent | null;
  role: string | null;
  roleFamily: string | null;
  roles?: CvProfileItem[];
  skills: string[];
  skillItems?: CvProfileItem[];
  excludedSkills?: string[];
  sectors: string[];
  seniority: "débutant" | "intermédiaire" | "senior" | "non précisé";
  location: string | null;
  keywords: string[];
  evidence: string[];
  experiences?: Array<{ label: string; evidence: string[]; status: CvProfileItem["status"] }>;
  transferableCapabilities?: CvProfileItem[];
  constraints?: { communes?: string[]; radiusKm?: number | null; workMode?: string[]; contractTypes?: string[]; languages?: string[] };
  unknowns?: string[];
  privacy: "profil structuré dérivé localement; texte CV non conservé";
};

type Candidate = NonNullable<ReturnType<typeof searchProspectingDatabase>> extends Array<infer Item> ? Item : never;
type Intelligence = Awaited<ReturnType<typeof getBusinessIntelligence>>;

export type RetrievalReason = "lexical_exact" | "lexical_taxonomy" | "semantic_profile" | "semantic_experience" | "market_signal" | "geographic_filter" | "graph_expansion";

export type MarketRecommendation = {
  candidate: Candidate;
  opportunityType: "confirmed_need" | "observed_capability" | "spontaneous_application" | "market_signal" | "exploration" | "abstain";
  opportunityStatus: "confirmed" | "plausible" | "exploratory" | "abstain";
  grade: "A" | "B" | "C" | "D";
  abstained: boolean;
  abstentionReason: string | null;
  overallScore: number;
  scores: {
    profileFit: number;
    capabilityRelevance: number;
    demandSignal: number;
    evidenceQuality: number;
    actionability: number;
    roleFit: number;
    marketOpportunity: number;
  };
  matchedSkills: string[];
  matchedSectors: string[];
  transferableSkills: string[];
  retrievalReasons: RetrievalReason[];
  reasons: string[];
  attentionPoints: string[];
  unknowns: string[];
  contradictions: string[];
  observedServices: string[];
  marketSignals: string[];
  evidence: CvEvidence[];
  nextAction: string;
  confidence: CvConfidence;
  coverage: { status: "strong" | "partial" | "weak"; observedSources: number; evidenceCount: number };
};

const skillCatalog: Array<[string, string[]]> = [
  ["analyse de données", ["data", "données", "statistique", "statistiques", "bi", "tableau de bord"]],
  ["intelligence artificielle", ["ia", "intelligence artificielle", "machine learning", "deep learning", "nlp"]],
  ["développement logiciel", ["développement", "developpement", "programmation", "python", "javascript", "typescript", "java", "sql", "api"]],
  ["gestion de projet", ["gestion de projet", "chef de projet", "project management", "agile", "scrum"]],
  ["marketing digital", ["marketing", "seo", "réseaux sociaux", "communication digitale", "acquisition", "crm"]],
  ["commerce B2B", ["commercial", "vente", "business development", "prospection", "négociation", "account manager"]],
  ["finance", ["finance", "financier", "contrôle de gestion", "comptabilité", "risk", "risque", "trésorerie", "investissement"]],
  ["ressources humaines", ["ressources humaines", "rh", "recrutement", "formation", "paie", "talent"]],
  ["design et contenu", ["design", "ux", "ui", "graphisme", "vidéo", "rédaction", "contenu"]],
  ["opérations et logistique", ["logistique", "transport", "supply chain", "opérations", "exploitation", "qualité"]],
  ["bâtiment et industrie", ["bâtiment", "btp", "construction", "maintenance", "industrie", "travaux publics", "énergie"]]
];

const roleCatalog: Array<[string, string[]]> = [
  ["data / technologie", ["data", "développeur", "developpeur", "informatique", "ia", "logiciel", "tech"]],
  ["finance / pilotage", ["finance", "financier", "contrôleur", "controleur", "comptable", "risk", "auditeur"]],
  ["commercial / développement", ["commercial", "business developer", "business development", "vente", "account", "prospection"]],
  ["marketing / communication", ["marketing", "communication", "seo", "contenu", "community", "marque"]],
  ["projet / opérations", ["projet", "opérations", "operations", "coordinateur", "responsable", "consultant"]],
  ["rh / formation", ["ressources humaines", "recrutement", "rh", "formation", "talent"]],
  ["industrie / technique", ["ingénieur", "ingenieur", "maintenance", "technicien", "production", "btp", "construction"]]
];

const sectorCatalog: Array<[string, string[]]> = [
  ["numérique et conseil", ["informatique", "numérique", "conseil", "logiciel", "technologie"]],
  ["finance et assurance", ["finance", "assurance", "banque", "comptabilité"]],
  ["commerce et services", ["commerce", "distribution", "services", "commerce de détail"]],
  ["industrie et construction", ["industrie", "construction", "bâtiment", "travaux publics", "énergie"]],
  ["transport et tourisme", ["transport", "logistique", "tourisme", "hôtel", "restauration"]],
  ["santé, social et formation", ["santé", "social", "formation", "éducation"]]
];

function normalized(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("fr");
}

function compactNormalized(value: string) {
  return normalized(value).replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function includesAny(haystack: string, needles: string[]) {
  const compactHaystack = compactNormalized(haystack);
  return needles.some((needle) => {
    const compactNeedle = compactNormalized(needle);
    if (!compactNeedle) return false;
    return compactNeedle.includes(" ") ? compactHaystack.includes(compactNeedle) : compactHaystack.split(" ").includes(compactNeedle);
  });
}

function matchesCatalogConcept(haystack: string, label: string, catalog: Array<[string, string[]]>) {
  const entry = catalog.find(([catalogLabel]) => compactNormalized(catalogLabel) === compactNormalized(label));
  return includesAny(haystack, entry ? [entry[0], ...entry[1]] : [label]);
}

function unique(values: Array<string | null | undefined>) {
  return [...new Set(values.filter((value): value is string => Boolean(value?.trim())).map((value) => value.trim()))];
}

type WebsiteIdentityAnchor = {
  sourceOrigin: string;
  establishmentStatus: string;
  fetchStatus: string;
  url: string | null;
};

/**
 * A fetched page is not company evidence merely because a web search associated
 * it with a name. For the employment slice, only an OSM URL already attached to
 * the exact SIREN/SIRET is accepted as a first-party identity anchor. Broader web
 * discovery remains useful for retrieval, but cannot establish a capability.
 */
export function isTrustedCompanyWebsiteSite(site: WebsiteIdentityAnchor) {
  return site.sourceOrigin === "OpenStreetMap"
    && site.fetchStatus === "ok"
    && site.establishmentStatus !== "not_in_active_stock"
    && Boolean(site.url);
}

function trustedWebsiteSites(intelligence: Intelligence) {
  return intelligence.websites.sites.filter(isTrustedCompanyWebsiteSite);
}

function trustedWebsiteUrls(intelligence: Intelligence) {
  return new Set(trustedWebsiteSites(intelligence).map((site) => site.url).filter((value): value is string => Boolean(value)));
}

function trustedWebsiteOfferings(intelligence: Intelligence) {
  const urls = trustedWebsiteUrls(intelligence);
  return intelligence.websites.offerings.filter((offering) => Boolean(offering.url && urls.has(offering.url)) && offering.establishmentStatus !== "not_in_active_stock");
}

function trustedWebsiteDescriptions(intelligence: Intelligence) {
  const urls = trustedWebsiteUrls(intelligence);
  return intelligence.websites.descriptions.filter((description) => Boolean(description.url && urls.has(description.url)) && description.establishmentStatus !== "not_in_active_stock");
}

function trustedCompanyServices(intelligence: Intelligence) {
  const websiteUrls = trustedWebsiteUrls(intelligence);
  return intelligence.companyProfile.services.filter((service) => {
    if (service.source === "Site professionnel public" || service.source === "Site officiel") {
      return Boolean(service.sourceUrl && websiteUrls.has(service.sourceUrl));
    }
    return service.source === "OpenStreetMap"
      || service.source === "Liste publique des organismes de formation"
      || service.source === "ADEME RGE";
  });
}

function trustedProfileProofs(intelligence: Intelligence) {
  return intelligence.companyProfile.proofs.filter((proof) => proof.source !== "Site professionnel public");
}

function redactSensitive(value: string) {
  return value
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, "[coordonnée masquée]")
    .replace(/(?:\+33|0)[ .-]?(?:\d[ .-]?){9,}/g, "[téléphone masqué]")
    .replace(/\b(?:né|nee|naissance|date de naissance)\b[^\n.;]{0,40}/gi, "[donnée personnelle masquée]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function evidenceSnippet(text: string, pattern: string) {
  const index = compactNormalized(text).indexOf(compactNormalized(pattern));
  const source = index >= 0 ? text.slice(Math.max(0, index - 60), index + pattern.length + 80) : pattern;
  return redactSensitive(source);
}

function isNegated(text: string, pattern: string) {
  const normalizedText = compactNormalized(text);
  const normalizedPattern = compactNormalized(pattern);
  const index = normalizedText.indexOf(normalizedPattern);
  if (index < 0) return false;
  const before = normalizedText.slice(Math.max(0, index - 44), index);
  return /(?:pas\s+de|aucun(?:e)?|sans|ne\s+ma[iî]trise\s+pas|n\s+ai\s+pas|non)/i.test(before);
}

export function extractCvProfile(rawText: string): CvMarketProfile {
  const text = rawText.replace(/\u0000/g, "").replace(/\s+/g, " ").trim().slice(0, 50_000);
  const haystack = normalized(text);
  const skillItems: CvProfileItem[] = [];
  const excludedSkills: string[] = [];
  for (const [label, patterns] of skillCatalog) {
    const matchedPattern = patterns.find((pattern) => includesAny(haystack, [pattern]));
    if (!matchedPattern) continue;
    if (isNegated(text, matchedPattern)) {
      excludedSkills.push(label);
      continue;
    }
    skillItems.push({ id: `skill-${compactNormalized(label).replaceAll(" ", "-")}`, label, normalizedLabel: compactNormalized(label), confidence: 0.85, status: "extracted", evidence: [evidenceSnippet(text, matchedPattern)] });
  }
  const roles = roleCatalog.filter(([, patterns]) => includesAny(haystack, patterns)).map(([label]) => ({ id: `role-${compactNormalized(label).replaceAll(" ", "-")}`, label, normalizedLabel: compactNormalized(label), confidence: 0.78, status: "inferred" as const, evidence: [evidenceSnippet(text, label)] }));
  const sectors = sectorCatalog.filter(([, patterns]) => includesAny(haystack, patterns)).map(([label]) => label);
  const explicitRoleLine = text.match(/(?:poste|fonction|objectif|titre|profil)\s*[:\-]\s*([^.;|]{3,100})/i)?.[1]?.trim() ?? null;
  const firstContentLine = rawText.replace(/\u0000/g, "").split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
  const headingRole = firstContentLine.length >= 3
    && firstContentLine.length <= 100
    && !/(?:19|20)\d{2}|@|\b(?:0|\+33)[1-9](?:[ .-]?\d{2}){4}\b/i.test(firstContentLine)
    && roleCatalog.some(([, patterns]) => includesAny(firstContentLine, patterns))
    ? firstContentLine.replace(/^(?:cv|curriculum vitae)\s*[-:|]?\s*/i, "").trim()
    : null;
  const roleLine = explicitRoleLine ?? headingRole;
  const roleFromTitle = roleLine && /projet|coordinateur|chef de projet/i.test(roleLine) ? "projet / opérations" : null;
  const years = [...haystack.matchAll(/(\d{1,2})\s*(?:ans?|ann[eé]es?)\s*(?:d['’]exp[eé]rience|d['’]exp|exp[eé]rience)/g)].map((match) => Number(match[1])).filter(Number.isFinite).sort((a, b) => b - a)[0] ?? null;
  const seniority = years !== null ? years >= 7 ? "senior" : years >= 3 ? "intermédiaire" : "débutant" : /senior|expert|direction|lead|responsable/i.test(text) ? "senior" : /junior|alternance|stage|débutant/i.test(text) ? "débutant" : "non précisé";
  const commune = text.match(/(?:bas[eé]|situ[eé]|mobilit[eé]|localisation)\s*(?:à|:)?\s*([A-ZÀ-Ÿ][A-Za-zÀ-ÿ' -]{2,40})/i)?.[1]?.trim() ?? null;
  const keywords = unique([...skillItems.map((item) => item.label), ...roles.map((item) => item.label), ...sectors, ...text.match(/[A-Za-zÀ-ÿ]{5,}/g)?.slice(0, 40) ?? []]).slice(0, 60);
  const evidence = unique([
    skillItems.length ? `${skillItems.length} domaine(s) de compétence reconnu(s)` : "Compétences à préciser",
    roles.length ? `Famille de rôle : ${roles[0]?.label}` : "Famille de rôle à préciser",
    years !== null ? `${years} an(s) d’expérience mentionné(s)` : "Ancienneté non précisée",
    excludedSkills.length ? `Compétence(s) exclue(s) par négation : ${excludedSkills.join(", ")}` : null
  ]);
  return {
    schemaVersion: CV_MARKET_SCHEMA_VERSION,
    role: roleLine,
    roleFamily: roleFromTitle ?? roles[0]?.label ?? null,
    roles,
    skills: skillItems.map((item) => item.label),
    skillItems,
    excludedSkills,
    sectors,
    seniority,
    location: commune,
    keywords,
    evidence,
    transferableCapabilities: [],
    unknowns: [!roleLine && !roles.length ? "rôle cible non confirmé" : null, !skillItems.length ? "compétences structurées non confirmées" : null].filter((item): item is string => Boolean(item)),
    privacy: "profil structuré dérivé localement; texte CV non conservé"
  };
}

function candidateCorpus(candidate: Candidate, intelligence: Intelligence) {
  const services = trustedCompanyServices(intelligence);
  const descriptions = trustedWebsiteDescriptions(intelligence);
  return normalized([
    candidate.name,
    candidate.legalName,
    candidate.sector,
    candidate.nafCode,
    candidate.description,
    intelligence.companyProfile.activity.label,
    ...services.map((service) => service.label),
    ...descriptions.map((description) => description.text)
  ].join(" "));
}

function confidenceFromScore(score: number): CvConfidence {
  return score >= 75 ? "élevée" : score >= 50 ? "moyenne" : "faible";
}

function freshnessScore(values: Array<string | null | undefined>) {
  const timestamps = values.map((value) => value ? Date.parse(value) : NaN).filter(Number.isFinite);
  if (!timestamps.length) return 45;
  const ageDays = Math.max(0, (Date.now() - Math.max(...timestamps)) / 86_400_000);
  return Math.round(Math.max(10, Math.min(100, 100 * Math.exp(-ageDays / 365))));
}

function scoreProfileFit(profile: CvMarketProfile, candidate: Candidate, intelligence: Intelligence) {
  const corpus = candidateCorpus(candidate, intelligence);
  const matchedSkills = profile.skills.filter((skill) => matchesCatalogConcept(corpus, skill, skillCatalog));
  const matchedSectors = profile.sectors.filter((sector) => matchesCatalogConcept(corpus, sector, sectorCatalog));
  const roleMatch = profile.roleFamily && matchesCatalogConcept(corpus, profile.roleFamily, roleCatalog) ? 100 : profile.role && includesAny(corpus, [profile.role]) ? 75 : 0;
  const skillCoverage = profile.skills.length ? (matchedSkills.length / profile.skills.length) * 100 : 35;
  const sectorCoverage = profile.sectors.length ? (matchedSectors.length / profile.sectors.length) * 100 : 40;
  const score = Math.round(Math.min(100, 0.45 * skillCoverage + 0.25 * roleMatch + 0.20 * sectorCoverage + 10));
  return { score, matchedSkills, matchedSectors, transferableSkills: [] };
}

function scoreCapabilityRelevance(profile: CvMarketProfile, candidate: Candidate, intelligence: Intelligence) {
  const offerings = unique([...trustedCompanyServices(intelligence).map((item) => item.label), ...trustedWebsiteOfferings(intelligence).map((item) => item.name), ...trustedWebsiteDescriptions(intelligence).map((item) => item.text)]);
  const corpus = normalized(offerings.join(" "));
  const matchedSkills = profile.skills.filter((skill) => matchesCatalogConcept(corpus, skill, skillCatalog));
  const matchedSectors = profile.sectors.filter((sector) => matchesCatalogConcept(corpus, sector, sectorCatalog));
  if (!offerings.length) return { score: 20, matchedSkills, matchedSectors };
  return { score: Math.round(Math.min(100, 35 + matchedSkills.length * 16 + matchedSectors.length * 12 + Math.min(25, offerings.length * 3))), matchedSkills, matchedSectors };
}

export const RECRUITMENT_FRESHNESS_MS = 10 * 60 * 1_000;

export function hasActiveExactRecruitment(recruitment: RecruitmentSignals, referenceTime = Date.now()) {
  const retrievedAt = recruitment.retrievedAt ? Date.parse(recruitment.retrievedAt) : Number.NaN;
  return recruitment.status === "ok"
    && recruitment.total > 0
    && recruitment.offers.length === recruitment.total
    && recruitment.identifierMatchedCount === recruitment.total
    && recruitment.offers.every((offer) => /^(?:\d{9}|\d{14})$/.test(offer.matchedIdentifier)
      && (offer.matchedBy === "siren" ? offer.matchedIdentifier.length === 9 : offer.matchedIdentifier.length === 14)
      && /^https:\/\/candidat\.francetravail\.fr\/offres\/recherche\/detail\//i.test(offer.sourceUrl))
    && Number.isFinite(retrievedAt)
    && retrievedAt <= referenceTime + 60_000
    && referenceTime - retrievedAt <= RECRUITMENT_FRESHNESS_MS;
}

function scoreDemandSignal(intelligence: Intelligence) {
  const points = (hasActiveExactRecruitment(intelligence.recruitment) ? 60 : 0)
    + (intelligence.publicContracts.total > 0 ? 22 : 0)
    + (intelligence.publicGrants.total + intelligence.ademeAids.total + intelligence.fondsVert.total + intelligence.franceRelance.total > 0 ? 15 : 0)
    + (intelligence.press.total > 0 ? 8 : 0);
  return Math.min(100, points);
}

function scoreEvidenceQuality(intelligence: Intelligence) {
  const coverage = intelligence.companyProfile.coverage;
  const services = trustedCompanyServices(intelligence);
  const firstParty = trustedWebsiteOfferings(intelligence).length + trustedWebsiteDescriptions(intelligence).length;
  const corroboration = Math.min(20, Math.max(0, coverage.observedSources * 3));
  const capabilityEvidence = firstParty ? 35 : services.length ? 22 : 0;
  return Math.round(Math.min(100, 25 + capabilityEvidence + corroboration + freshnessScore([...trustedWebsiteSites(intelligence).map((site) => site.fetchedAt), coverage.generatedAt]) * 0.25));
}

function scoreActionability(candidate: Candidate, intelligence: Intelligence) {
  return Math.round(Math.min(100, 30 + (candidate.commune ? 20 : 0) + (trustedWebsiteSites(intelligence).length > 0 ? 25 : 0) + (hasActiveExactRecruitment(intelligence.recruitment) ? 25 : 0)));
}

export function buildActiveRecruitmentEvidence(recruitment: RecruitmentSignals, referenceTime = Date.now()): CvEvidence[] {
  if (!hasActiveExactRecruitment(recruitment, referenceTime) || !recruitment.retrievedAt) return [];
  const validTo = new Date(Date.parse(recruitment.retrievedAt) + RECRUITMENT_FRESHNESS_MS).toISOString();
  return recruitment.offers.slice(0, 4).map((offer) => ({
    id: `recruitment-${offer.id}`,
    kind: "demand" as const,
    label: `Offre active — ${offer.title}`,
    detail: [
      `Offre ${offer.id} rattachée exactement par ${offer.matchedBy.toUpperCase()} ${offer.matchedIdentifier}.`,
      offer.contract ? `Contrat : ${offer.contract}.` : null,
      offer.location ? `Lieu : ${offer.location}.` : null,
      offer.updatedAt ?? offer.createdAt ? `Date publiée : ${offer.updatedAt ?? offer.createdAt}.` : null
    ].filter(Boolean).join(" "),
    source: "France Travail",
    sourceUrl: offer.sourceUrl,
    referenceDate: recruitment.retrievedAt,
    confidence: "élevée" as const,
    scope: offer.matchedBy === "siret" ? "local_establishment" as const : "legal_unit" as const,
    recruitmentStatus: "active_exact" as const,
    identityMatched: true,
    validTo
  }));
}

function buildEvidence(intelligence: Intelligence, limit = 8): CvEvidence[] {
  const items: CvEvidence[] = [];
  for (const service of trustedCompanyServices(intelligence).slice(0, limit)) items.push({ id: `service-${service.label}-${service.source}`, kind: "capability", label: service.label, detail: `Prestation observée via ${service.source}.`, source: service.source, sourceUrl: service.sourceUrl, referenceDate: intelligence.companyProfile.coverage.generatedAt, confidence: service.confidence === "high" ? "élevée" : service.confidence === "medium" ? "moyenne" : "faible", scope: service.source === "Site professionnel public" || service.source === "OpenStreetMap" ? "local_establishment" : "legal_unit" });
  for (const description of trustedWebsiteDescriptions(intelligence).slice(0, Math.max(0, limit - items.length))) items.push({ id: `description-${description.siteName ?? "site"}-${description.url ?? "sans-url"}`, kind: "capability", label: description.text.slice(0, 320), detail: `Description d’activité publiée sur ${description.siteName ?? "le site professionnel rattaché"}.`, source: "Site professionnel public", sourceUrl: description.url, referenceDate: description.fetchedAt, confidence: (description.confidence ?? 0) >= 0.75 ? "élevée" : (description.confidence ?? 0) >= 0.55 ? "moyenne" : "faible", scope: description.establishmentStatus === "active_match" ? "local_establishment" : "legal_unit" });
  for (const proof of trustedProfileProofs(intelligence).slice(0, Math.max(0, limit - items.length))) items.push({ id: `proof-${proof.label}-${proof.source}`, kind: "profile", label: proof.label, detail: proof.detail, source: proof.source, sourceUrl: proof.sourceUrl, referenceDate: proof.referenceDate, confidence: proof.confidence === "high" ? "élevée" : proof.confidence === "medium" ? "moyenne" : "faible", scope: "legal_unit" });
  return items.slice(0, limit);
}

function gradeFor(score: number, evidenceQuality: number, abstain: boolean): MarketRecommendation["grade"] {
  if (abstain) return "D";
  if (score >= 80 && evidenceQuality >= 70) return "A";
  if (score >= 65) return "B";
  if (score >= 45) return "C";
  return "D";
}

function recommendationFor(profile: CvMarketProfile, candidate: Candidate, intelligence: Intelligence, retrievalReasons: RetrievalReason[], intent: CvIntent): MarketRecommendation {
  const documentedServices = trustedCompanyServices(intelligence);
  const documentedWebsiteOfferings = trustedWebsiteOfferings(intelligence);
  const documentedWebsiteDescriptions = trustedWebsiteDescriptions(intelligence);
  const fit = scoreProfileFit(profile, candidate, intelligence);
  const capability = scoreCapabilityRelevance(profile, candidate, intelligence);
  const demand = scoreDemandSignal(intelligence);
  const evidenceQuality = scoreEvidenceQuality(intelligence);
  const actionability = scoreActionability(candidate, intelligence);
  const activeRecruitment = hasActiveExactRecruitment(intelligence.recruitment);
  const leadScore = scoreLead(intelligence);
  const attentionPoints = leadScore.signals.filter((signal) => signal.kind === "attention").map((signal) => signal.label);
  const unknowns = [
    !activeRecruitment ? "Aucune offre RH active et exactement rattachée n’a été trouvée" : null,
    documentedServices.length === 0 && documentedWebsiteOfferings.length === 0 && documentedWebsiteDescriptions.length === 0 ? "Prestations web structurées non confirmées" : null,
    intelligence.companyProfile.coverage.observedSources < 3 ? "Couverture multi-sources limitée" : null
  ].filter((value): value is string => Boolean(value));
  const contradictions: string[] = [];
  const riskPenalty = attentionPoints.length ? Math.min(20, attentionPoints.length * 5) : 0;
  const overallScore = Math.round((intent === "employment"
    ? 0.30 * fit.score + 0.25 * capability.score + 0.20 * demand + 0.15 * evidenceQuality + 0.10 * actionability
    : 0.30 * fit.score + 0.30 * capability.score + 0.15 * demand + 0.15 * evidenceQuality + 0.10 * actionability) - riskPenalty);
  const identityStrong = Boolean(candidate.siren && candidate.url);
  const abstentionReason = !identityStrong ? "Identité de l’entreprise insuffisamment résolue" : !fit.matchedSkills.length && !capability.matchedSkills.length && !capability.matchedSectors.length ? "Aucun élément de compatibilité suffisamment étayé" : overallScore >= 80 && evidenceQuality < 45 ? "Score élevé mais couverture de preuve insuffisante" : null;
  const abstained = Boolean(abstentionReason);
  const grade = gradeFor(overallScore, evidenceQuality, abstained);
  const evidence = [
    ...buildEvidence(intelligence),
    ...buildActiveRecruitmentEvidence(intelligence.recruitment),
    ...leadScore.signals.filter((signal) => signal.kind === "opportunity" && signal.id !== "recruitment").slice(0, 4).map((signal) => ({ id: signal.id, kind: "demand" as const, label: signal.label, detail: signal.detail, source: signal.source, sourceUrl: signal.sourceUrl, referenceDate: signal.referenceDate, confidence: leadScore.confidence, scope: "legal_unit" as const, recruitmentStatus: "unknown" as const, identityMatched: false, validTo: null }))
  ];
  const opportunityType: MarketRecommendation["opportunityType"] = activeRecruitment ? "confirmed_need" : documentedServices.length || documentedWebsiteOfferings.length || documentedWebsiteDescriptions.length ? "observed_capability" : demand > 0 ? "market_signal" : "exploration";
  const nextAction = abstained ? "Vérifier l’activité réelle avant toute prise de contact" : activeRecruitment ? "Ouvrir l’offre active et vérifier ses conditions avant de candidater" : opportunityType === "observed_capability" ? "Préparer une candidature spontanée ou qualifier le besoin avec l’entreprise" : "Garder la piste en veille et rechercher un signal plus explicite";
  const reasons = [
    fit.matchedSkills.length ? `Compétences compatibles : ${fit.matchedSkills.slice(0, 4).join(", ")}` : "Adéquation métier à confirmer",
    capability.matchedSkills.length || capability.matchedSectors.length ? "Des capacités ou secteurs compatibles sont documentés" : "La compatibilité repose surtout sur le contexte administratif",
    activeRecruitment ? `${intelligence.recruitment.total} offre(s) active(s) rattachée(s) exactement` : "Besoin RH non confirmé",
    evidenceQuality >= 70 ? "Preuves multi-sources suffisamment documentées" : "Couverture de preuve partielle"
  ];
  return {
    candidate,
    opportunityType,
    opportunityStatus: activeRecruitment ? "confirmed" : abstained ? "abstain" : "plausible",
    grade,
    abstained,
    abstentionReason,
    overallScore: Math.max(0, Math.min(100, overallScore)),
    scores: { profileFit: fit.score, capabilityRelevance: capability.score, demandSignal: demand, evidenceQuality, actionability, roleFit: fit.score, marketOpportunity: Math.round((capability.score + demand) / 2) },
    matchedSkills: unique([...fit.matchedSkills, ...capability.matchedSkills]),
    matchedSectors: unique([...fit.matchedSectors, ...capability.matchedSectors]),
    transferableSkills: fit.transferableSkills,
    retrievalReasons,
    reasons,
    attentionPoints,
    unknowns,
    contradictions,
    observedServices: unique([...documentedServices.map((service) => service.label), ...documentedWebsiteOfferings.map((offering) => offering.name), ...documentedWebsiteDescriptions.map((description) => description.text)]).slice(0, 8),
    marketSignals: leadScore.signals.filter((signal) => signal.kind === "opportunity").slice(0, 5).map((signal) => signal.label),
    evidence,
    nextAction,
    confidence: confidenceFromScore(evidenceQuality),
    coverage: { status: evidenceQuality >= 70 ? "strong" : evidenceQuality >= 45 ? "partial" : "weak", observedSources: intelligence.companyProfile.coverage.observedSources, evidenceCount: intelligence.companyProfile.coverage.evidenceCount }
  };
}

export async function recommendCompaniesForCv(profile: CvMarketProfile, options: { sector?: string; commune?: string; limit?: number; intent?: CvIntent } = {}) {
  const queries = unique([profile.role, profile.roleFamily, ...profile.skills.slice(0, 6), ...profile.sectors.slice(0, 3)]);
  const candidateMap = new Map<string, { candidate: Candidate; reasons: Set<RetrievalReason>; retrievalScore: number }>();
  for (const [index, query] of (queries.length ? queries : [""]).slice(0, 10).entries()) {
    const rows = searchProspectingDatabase(query, { sector: options.sector, commune: options.commune }, 24) ?? [];
    rows.forEach((row) => {
      const existing = candidateMap.get(row.siren);
      const reasons = existing?.reasons ?? new Set<RetrievalReason>();
      reasons.add(index === 0 && profile.role ? "lexical_exact" : profile.skills.length ? "lexical_taxonomy" : "market_signal");
      if (options.commune) reasons.add("geographic_filter");
      const lexicalScore = Math.max(20, 50 - index * 4);
      candidateMap.set(row.siren, { candidate: row, reasons, retrievalScore: Math.max(existing?.retrievalScore ?? 0, lexicalScore) });
    });
    for (const hit of searchEnrichmentSignals(query, 24)) {
      const locations = (getEnterpriseLocationsBySiren(hit.siren) ?? []).filter((location) => location.administrative_status === "A");
      const eligible = locations.filter((location) => (!options.sector || location.sector === options.sector) && (!options.commune || compactNormalized(location.commune) === compactNormalized(options.commune)));
      const representative = [...eligible].sort((left, right) => right.is_head_office - left.is_head_office || left.siret.localeCompare(right.siret))[0];
      if (!representative) continue;
      const candidate = serializeEnterpriseRows([representative])[0] as Candidate | undefined;
      if (!candidate) continue;
      const existing = candidateMap.get(candidate.siren);
      const reasons = existing?.reasons ?? new Set<RetrievalReason>();
      reasons.add("graph_expansion");
      reasons.add(profile.skills.length ? "lexical_taxonomy" : "market_signal");
      if (options.commune) reasons.add("geographic_filter");
      const identityBoost = hit.identityAnchor === "siret_resolved" ? 120 : hit.identityAnchor === "legal_unit_resolved" ? 55 : 15;
      candidateMap.set(candidate.siren, { candidate, reasons, retrievalScore: Math.max(existing?.retrievalScore ?? 0, identityBoost + hit.score) });
    }
  }
  if (!candidateMap.size) {
    const exploratoryRows = searchProspectingDatabase("", { sector: options.sector, commune: options.commune }, 24) ?? [];
    exploratoryRows.forEach((row) => {
      const reasons = new Set<RetrievalReason>(["market_signal"]);
      if (options.commune) reasons.add("geographic_filter");
      candidateMap.set(row.siren, { candidate: row, reasons, retrievalScore: 0 });
    });
  }
  const candidates = [...candidateMap.values()].sort((left, right) => right.retrievalScore - left.retrievalScore || right.reasons.size - left.reasons.size || left.candidate.siren.localeCompare(right.candidate.siren)).slice(0, 32);
  const scored = await Promise.all(candidates.map(async ({ candidate, reasons }) => {
    const activeSirets = getEnterpriseLocationsBySiren(candidate.siren)?.filter((location) => location.administrative_status === "A").map((location) => location.siret) ?? [];
    const intelligence = await getBusinessIntelligence(candidate.siren, candidate.legalName, activeSirets);
    return recommendationFor(profile, candidate, intelligence, [...reasons], options.intent ?? "employment");
  }));
  return scored.sort((left, right) => right.overallScore - left.overallScore || right.scores.evidenceQuality - left.scores.evidenceQuality).slice(0, Math.min(options.limit ?? 12, 20));
}
