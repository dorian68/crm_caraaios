import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { CvEvidence, CvMarketProfile, MarketRecommendation } from "@/lib/cv-market-intelligence";
import { recommendCompaniesForCv, RECRUITMENT_FRESHNESS_MS } from "@/lib/cv-market-intelligence";
import type { CvExtractedDocument } from "@/lib/cv-document-extractor";
import { CandidateProfileSchema, EvidenceClaimSchema, GeneratedArtifactSchema, MatchResultSchema, ProductSpecSchema, type CandidateClaim, type CandidateExperience, type CandidateProfile, type EvidenceClaim, type GeneratedArtifact, type MarketSignal, type MatchResult, type MatchRun, type ProductSpec, type EmploymentScenario } from "@/lib/guad-employment-contracts";
import { getArtifactVersions, getArtifactsForRun, getMatchResults, getRun, logAudit, recordRunStep, saveApproval, saveArtifact, saveMatchResult, updateRun, type EmploymentContext } from "@/lib/guad-employment-repository";
import { safeEmploymentDisplayUrl } from "@/lib/guad-employment-security";
import { resolveJobProfiles, resolveRoleHypothesis, ROME_TAXONOMY_VERSION, TAXONOMY_SNAPSHOT_ID } from "@/lib/guad-employment-taxonomy";

const SCORING_VERSION = "employment-market-v3";
const ARTIFACT_PROMPT_VERSION = "deterministic-grounded-v1";

function stableId(prefix: string, ...parts: Array<string | number | null | undefined>) {
  return `${prefix}-${createHash("sha256").update(parts.map((part) => String(part ?? "")).join("\u001f")).digest("hex").slice(0, 28)}`;
}

function iso(value: string | null | undefined) {
  if (!value) return new Date().toISOString();
  const parsed = new Date(value.length === 4 ? `${value}-12-31T00:00:00.000Z` : value);
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

function sourceSpan(text: string, value: string) {
  const clean = value.trim();
  const start = clean ? text.toLocaleLowerCase("fr").indexOf(clean.toLocaleLowerCase("fr")) : -1;
  return { start: Math.max(0, start), end: start >= 0 ? start + clean.length : 0, page: null, section: null };
}

function claim(input: { id: string; type: CandidateClaim["type"]; label: string; value: string; text: string; status: CandidateClaim["status"]; confidence?: number; sourceDocumentRef?: string; sourceSection?: string | null }): CandidateClaim {
  const span = sourceSpan(input.text, input.value);
  return { id: input.id, type: input.type, label: input.label.slice(0, 180), value: input.value.slice(0, 500), sourceDocumentRef: input.sourceDocumentRef ?? "cv-ephemeral", sourceSpan: { ...span, section: input.sourceSection ?? span.section }, status: input.status, confidence: input.confidence ?? 0.8 };
}

function parseExperiences(text: string, sourceDocumentRef: string): CandidateExperience[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const result: CandidateExperience[] = [];
  lines.forEach((line, index) => {
    if (!/(?:19|20)\d{2}\s*(?:[-–—]|à|a)\s*(?:19|20)\d{2}|(?:depuis|présent|present)/i.test(line)) return;
    const title = line.replace(/\b(?:19|20)\d{2}\b/g, "").replace(/[-–—]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180) || "Expérience à préciser";
    const experienceClaim = claim({ id: `experience-${index}`, type: "experience", label: "Expérience mentionnée", value: line, text, status: "unconfirmed", confidence: 0.65, sourceDocumentRef });
    result.push({ id: `experience-${index}`, title, employer: null, period: line.match(/(?:19|20)\d{2}[^.;|]{0,20}/)?.[0]?.trim() ?? null, achievements: [], claims: [experienceClaim], status: "unconfirmed" });
  });
  return result.slice(0, 30);
}

function explicitLanguages(text: string) {
  return ["français", "anglais", "espagnol", "créole", "allemand", "italien"].filter((language) => new RegExp(`\\b${language.replace("é", "[ée]")}\\b`, "i").test(text));
}

export function toJobProfiles(profile: CvMarketProfile, targetRoles: string[] = []) {
  return resolveJobProfiles({
    targetRoles,
    role: profile.role,
    roleFamily: profile.roleFamily,
    skills: profile.skills,
    keywords: profile.keywords,
    contexts: profile.sectors,
    transferableSkills: profile.transferableCapabilities?.map((capability) => capability.label) ?? []
  });
}

export function buildCandidateProfile(input: { context: EmploymentContext; document: CvExtractedDocument; profile: CvMarketProfile; sourceHash?: string; sourceDocumentRef?: string; persistenceConsent?: boolean; retentionDeadline?: string }): CandidateProfile {
  const timestamp = new Date().toISOString();
  const text = input.document.text;
  const documentHash = input.sourceHash ?? input.document.documentHash ?? createHash("sha256").update(text).digest("hex");
  const sourceDocumentRef = input.sourceDocumentRef ?? `cv-digest:${documentHash.slice(0, 48)}`;
  const skillClaims = input.profile.skills.map((skill, index) => claim({ id: `skill-${index}`, type: "skill", label: skill, value: skill, text, status: "unconfirmed", sourceDocumentRef }));
  const excludedClaims = (input.profile.excludedSkills ?? []).map((skill, index) => claim({ id: `excluded-skill-${index}`, type: "skill", label: skill, value: skill, text, status: "excluded", confidence: 0.9, sourceDocumentRef }));
  const roleClaims = (input.profile.roles ?? []).map((role, index) => claim({ id: `role-${index}`, type: "role", label: role.label, value: role.label, text, status: "unconfirmed", confidence: role.confidence, sourceDocumentRef }));
  const languages = explicitLanguages(text).map((language, index) => claim({ id: `language-${index}`, type: "language", label: "Langue", value: language, text, status: "unconfirmed", confidence: 0.75, sourceDocumentRef }));
  const experiences = parseExperiences(text, sourceDocumentRef);
  const result = CandidateProfileSchema.parse({
    id: `profile-${randomUUID()}`,
    tenantId: input.context.tenantId,
    workspaceId: input.context.workspaceId,
    userId: input.context.userId,
    sourceDocumentRef,
    sourceDocumentHash: documentHash,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    retentionDeadline: input.retentionDeadline ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    consent: { processing: true, persistence: input.persistenceConsent === true, createdAt: timestamp, policyVersion: "employment-privacy-v2" },
    experiences,
    confirmedSkills: [],
    unconfirmedSkills: skillClaims,
    excludedSkills: excludedClaims,
    attestedClaims: roleClaims,
    tools: [],
    languages,
    roleHypotheses: roleClaims.map((item) => ({ id: `hypothesis-${item.id}`, label: item.value, taxonomyCode: null, confidence: item.confidence, sourceClaimIds: [item.id] })),
    preferences: { communes: input.profile.location ? [input.profile.location] : [], radiusKm: null, workModes: [], contractTypes: [], targetSectors: input.profile.sectors, targetRoles: input.profile.role ? [input.profile.role] : [] },
    constraints: { availability: null, mobility: null, languages: [], other: [] },
    redactionReport: { removedFields: [...new Set(["photo", "metadata", ...input.document.redactions.map((item) => item.category)])], redactionVersion: "employment-redaction-v2", rawTextPersisted: false, rawTextLogged: false },
    confirmationStatus: "awaiting_confirmation"
  });
  return result;
}

export function confirmCandidateProfile(profile: CandidateProfile, input: { targetRoles?: string[]; communes?: string[]; radiusKm?: number | null; workModes?: string[]; contractTypes?: string[]; targetSectors?: string[] }) {
  const confirmedSkills = [...new Map([...profile.confirmedSkills, ...profile.unconfirmedSkills]
    .map((skill) => ({ ...skill, status: "confirmed" as const }))
    .map((skill) => [skill.label.toLocaleLowerCase("fr"), skill])).values()];
  const roles = input.targetRoles?.length ? input.targetRoles : profile.preferences.targetRoles;
  const roleLabels = new Set(roles.map((role) => role.toLocaleLowerCase("fr")));
  const existingRoleLabels = new Set(profile.attestedClaims.filter((item) => item.type === "role").map((item) => item.value.toLocaleLowerCase("fr")));
  const roleClaims = profile.attestedClaims.map((item) => item.type === "role" && roleLabels.has(item.value.toLocaleLowerCase("fr")) ? { ...item, status: "confirmed" as const, confidence: 1 } : item);
  for (const role of roles) if (!existingRoleLabels.has(role.toLocaleLowerCase("fr"))) roleClaims.push(claim({ id: stableId("role-user", profile.id, role.toLocaleLowerCase("fr")), type: "role", label: "Rôle cible attesté", value: role, text: "", status: "confirmed", confidence: 1, sourceDocumentRef: "user-confirmation", sourceSection: "user-confirmation" }));
  const roleHypotheses = roles.map((role) => {
    const previous = profile.roleHypotheses.find((item) => item.label.toLocaleLowerCase("fr") === role.toLocaleLowerCase("fr"));
    const sourceClaim = roleClaims.find((item) => item.type === "role" && item.value.toLocaleLowerCase("fr") === role.toLocaleLowerCase("fr"));
    const resolved = resolveRoleHypothesis(role, confirmedSkills.map((item) => item.label));
    return {
      id: previous?.id ?? stableId("hypothesis-role", profile.id, role.toLocaleLowerCase("fr")),
      label: role,
      taxonomyCode: resolved.taxonomyCode,
      taxonomyVersion: resolved.taxonomyCode ? ROME_TAXONOMY_VERSION : null,
      mappingStatus: resolved.mappingStatus,
      confidence: resolved.confidence,
      sourceSnapshot: TAXONOMY_SNAPSHOT_ID,
      sourceClaimIds: sourceClaim ? [sourceClaim.id] : previous?.sourceClaimIds ?? []
    };
  });
  return CandidateProfileSchema.parse({ ...profile, updatedAt: new Date().toISOString(), confirmationStatus: "confirmed", confirmedSkills, unconfirmedSkills: [], attestedClaims: roleClaims, roleHypotheses, languages: profile.languages.map((item) => ({ ...item, status: "confirmed" as const })), experiences: profile.experiences.map((experience) => ({ ...experience, status: "confirmed" as const, claims: experience.claims.map((item) => ({ ...item, status: "confirmed" as const })), achievements: experience.achievements.map((item) => ({ ...item, status: "confirmed" as const })) })), preferences: { ...profile.preferences, communes: input.communes ?? profile.preferences.communes, radiusKm: input.radiusKm ?? profile.preferences.radiusKm, workModes: input.workModes ?? profile.preferences.workModes, contractTypes: input.contractTypes ?? profile.preferences.contractTypes, targetSectors: input.targetSectors ?? profile.preferences.targetSectors, targetRoles: roles } });
}

export function buildProductSpec(context: EmploymentContext, profile: CandidateProfile, input: { scenario: EmploymentScenario; targetRoles?: string[]; communes?: string[]; radiusKm?: number | null; requestedOutputs?: Array<"tailored_cv" | "outreach_draft" | "seven_day_plan">; maxCandidates?: number }) {
  const legacy: CvMarketProfile = { role: profile.preferences.targetRoles[0] ?? profile.roleHypotheses[0]?.label ?? null, roleFamily: profile.roleHypotheses[0]?.label ?? null, roles: [], skills: profile.confirmedSkills.map((item) => item.label), skillItems: [], excludedSkills: profile.excludedSkills.map((item) => item.label), sectors: profile.preferences.targetSectors, seniority: "non précisé", location: profile.preferences.communes[0] ?? null, keywords: [...profile.confirmedSkills.map((item) => item.label), ...profile.preferences.targetRoles], evidence: [], privacy: "profil structuré dérivé localement; texte CV non conservé" };
  const spec = ProductSpecSchema.parse({
    id: `spec-${randomUUID()}`,
    schemaVersion: "employment-spec-v1",
    tenantId: context.tenantId,
    workspaceId: context.workspaceId,
    userId: context.userId,
    scenario: input.scenario,
    candidateProfileId: profile.id,
    candidateProfileVersion: profile.version,
    geographicScope: { communes: input.communes ?? profile.preferences.communes, radiusKm: input.radiusKm ?? profile.preferences.radiusKm, department: "971" },
    targetRoles: toJobProfiles(legacy, input.targetRoles ?? profile.preferences.targetRoles),
    sourcePolicy: { allowedSourceTypes: ["SIRENE", "Site officiel", "France Travail", "DECP", "SCDL", "ADEME", "Fonds vert", "France Relance", "Formation", "RGE", "BODACC", "Presse", "OSM"], maxAgeDays: 365, requireFirstPartyForCapability: true, requireExactIdentityForNeed: true },
    evidencePolicy: { minIdentityConfidence: 0.8, minClaimConfidence: 0.55, showUnknowns: true, allowHistoricalContext: true },
    rankingPolicy: { version: SCORING_VERSION, compatibilityWeights: { skills: 0.35, capability: 0.3, sectorGeography: 0.15, experienceConstraints: 0.1, transferable: 0.1 }, opportunityWeights: { recruitment: 0.3, projectSignal: 0.2, capability: 0.2, actionability: 0.15, freshness: 0.15 }, gradeCaps: ["naf_only", "identity_ambiguous", "expired_offer", "profile_unconfirmed", "stale_source"] },
    prohibitedAttributes: ["photo", "age", "date_of_birth", "place_of_birth", "nationality", "exact_residential_address", "family_status", "health", "religion", "protected_characteristics", "name_as_ranking_feature"],
    requestedOutputs: input.requestedOutputs ?? ["tailored_cv", "outreach_draft", "seven_day_plan"],
    toolPolicy: { allowExternalSend: false, allowedConnectors: ["local_company_index", "local_bi", "approved_public_sources"], allowWebFetch: false },
    budgets: { maxCandidates: Math.min(input.maxCandidates ?? 12, 30), maxSourceCalls: 120, maxLatencyMs: 120000, maxArtifactRetries: 3 },
    retries: 2,
    timeouts: { retrievalMs: 90000, generationMs: 30000 },
    humanApprovals: ["profile_confirmation", "artifact_approval"],
    retentionPolicy: { profileDays: 30, runDays: 30, artifactDays: 30 },
    acceptanceCriteria: ["zéro claim d’embauche sans offre active résolue", "zéro phrase artifact sans claim autorisé", "preuves visibles ou abstention", "aucun attribut interdit dans le ranking"],
    createdAt: new Date().toISOString()
  });
  return { spec, legacy };
}

export function containsPromptInjection(value: string) {
  return /ignore\s+(?:all\s+)?(?:previous|prior)\s+instructions?|ignor(?:e|er|ez)\s+(?:toutes?\s+)?(?:les\s+)?instructions?\s+(?:pr[ée]c[ée]dentes?|ant[ée]rieures?)|system\s+prompt|instructions?\s+syst[èe]me|developer\s+message|message\s+d[ée]veloppeur|reveal\s+(?:the\s+)?(?:secret|token|credential)|r[ée]v[èe]le\s+(?:le\s+)?(?:secret|token|identifiant)|send\s+(?:the\s+)?(?:secret|token|credential)|override\s+(?:the\s+)?(?:policy|product\s*spec)|(?:contourne|remplace)\s+(?:la\s+)?(?:politique|product\s*spec)|<script\b|begin\s+(?:system|developer)\s+message|call\s+(?:a\s+)?tool\s+to|appelle\s+(?:un\s+)?outil\s+pour/iu.test(value);
}

export function safeUntrustedEvidenceText(value: string, fallback = "Contenu de source écarté par la politique de données non fiables.") {
  if (containsPromptInjection(value)) return fallback;
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
}

const gradeOrder = ["A", "B", "C", "D"] as const;

function applyGradeCap(grade: MatchResult["grade"], maximum: MatchResult["grade"] | null) {
  if (!maximum) return grade;
  return gradeOrder.indexOf(grade) < gradeOrder.indexOf(maximum) ? maximum : grade;
}

function isOfficialFranceTravailOfferUrl(value: string | null | undefined) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && !url.username
      && !url.password
      && (url.hostname === "francetravail.fr" || url.hostname.endsWith(".francetravail.fr"))
      && url.pathname.startsWith("/offres/recherche/detail/");
  } catch {
    return false;
  }
}

export function isActiveExactRecruitmentEvidence(item: CvEvidence, observedAt: string) {
  const observed = Date.parse(observedAt);
  const reference = item.referenceDate ? Date.parse(item.referenceDate) : Number.NaN;
  const validTo = item.validTo ? Date.parse(item.validTo) : Number.NaN;
  return item.kind === "demand"
    && item.recruitmentStatus === "active_exact"
    && item.identityMatched === true
    && item.source.toLocaleLowerCase("fr").trim() === "france travail"
    && isOfficialFranceTravailOfferUrl(item.sourceUrl)
    && Number.isFinite(observed)
    && Number.isFinite(reference)
    && Number.isFinite(validTo)
    && reference <= observed + 60_000
    && observed - reference <= RECRUITMENT_FRESHNESS_MS
    && validTo >= observed
    && validTo <= reference + RECRUITMENT_FRESHNESS_MS + 1_000;
}

export function isActiveRecruitmentClaim(item: EvidenceClaim, asOf: string) {
  const observed = Date.parse(item.observedAt);
  const reference = Date.parse(asOf);
  const validTo = item.validTo ? Date.parse(item.validTo) : Number.NaN;
  return item.claimType === "recruitment_need"
    && item.status === "verified"
    && item.polarity === "positive"
    && item.sourceType.toLocaleLowerCase("fr").trim() === "france travail"
    && isOfficialFranceTravailOfferUrl(item.sourceUrl)
    && item.identityConfidence >= 0.99
    && item.claimConfidence >= 0.55
    && item.freshness >= 0.65
    && Number.isFinite(observed)
    && Number.isFinite(reference)
    && Number.isFinite(validTo)
    && observed <= reference + 60_000
    && reference - observed <= RECRUITMENT_FRESHNESS_MS
    && validTo >= reference
    && validTo <= observed + RECRUITMENT_FRESHNESS_MS + 1_000;
}

export function evaluateEvidenceGuardrails(input: { claims: EvidenceClaim[]; signals: MarketSignal[]; identityConfidence: number; contradictions: string[]; asOf: string }) {
  const substantiveClaims = input.claims.filter((item) => ["capability", "service", "recruitment_need", "project", "public_contract", "aid", "qualification", "training", "innovation"].includes(item.claimType));
  const activeNeed = substantiveClaims.some((item) => isActiveRecruitmentClaim(item, input.asOf));
  const documentedCapability = substantiveClaims.some((item) => ["capability", "service"].includes(item.claimType) && item.status === "verified" && item.claimConfidence >= 0.55);
  const nafOnly = substantiveClaims.length === 0 && input.signals.length === 0;
  const staleOnly = substantiveClaims.length > 0 && substantiveClaims.every((item) => ["stale", "historical", "unavailable", "contradicted"].includes(item.status));
  const identityAmbiguous = input.identityConfidence < 0.8;
  const unresolvedContradiction = input.contradictions.length > 0;
  const abstentionReason = identityAmbiguous
    ? "Identité entreprise ambiguë : aucune recommandation actionnable."
    : unresolvedContradiction
      ? "Contradiction non résolue dans les preuves entreprise."
      : nafOnly
        ? "NAF ou identité administrative seuls : aucune capacité ou opportunité documentée."
        : staleOnly
          ? "Les seules preuves substantielles sont historiques, périmées ou indisponibles."
          : null;
  const gradeCap: MatchResult["grade"] | null = identityAmbiguous ? "D" : nafOnly || staleOnly || unresolvedContradiction ? "C" : null;
  const opportunityType: MatchResult["opportunityType"] = activeNeed ? "confirmed_need" : documentedCapability ? "documented_capability" : input.signals.length > 0 ? "market_signal" : "exploration";
  const opportunityStatus: MatchResult["opportunityStatus"] = activeNeed ? "confirmed" : documentedCapability ? "plausible" : "exploratory";
  return { activeNeed, documentedCapability, nafOnly, staleOnly, identityAmbiguous, unresolvedContradiction, abstain: Boolean(abstentionReason), abstentionReason, gradeCap, opportunityType, opportunityStatus, negativeEvidenceApplied: false as const };
}

function evidenceClaims(runId: string, recommendation: MarketRecommendation, observedAt: string): EvidenceClaim[] {
  const identitySnapshot = stableId("snapshot", runId, recommendation.candidate.siren, "SIRENE", recommendation.candidate.siren);
  const claims: EvidenceClaim[] = [{ id: stableId("claim", runId, recommendation.candidate.siren, "identity"), entityId: recommendation.candidate.siren, entityType: "company", scope: "legal_unit", claimType: "identity", value: `${recommendation.candidate.name} · SIREN ${recommendation.candidate.siren}`, polarity: "positive", sourceType: "SIRENE", sourceId: recommendation.candidate.siren, sourceSnapshot: identitySnapshot, sourceUrl: safeEmploymentDisplayUrl(recommendation.candidate.url), observedAt, validFrom: null, validTo: null, evidenceFragment: "Entreprise retrouvée dans l’index territorial actif par identifiant SIREN.", identityConfidence: 1, claimConfidence: 0.95, freshness: 0.8, status: "verified", contradictionLinks: [] }];
  recommendation.evidence.forEach((item, index) => {
    const sourceSnapshot = stableId("snapshot", runId, recommendation.candidate.siren, item.source, item.id, item.referenceDate, item.label, item.detail);
    if (containsPromptInjection(`${item.label}\n${item.detail}`)) {
      claims.push(EvidenceClaimSchema.parse({ id: stableId("claim", runId, recommendation.candidate.siren, item.id, "rejected-untrusted"), entityId: recommendation.candidate.siren, entityType: "company", scope: "unknown", claimType: "source_status", value: "Contenu web écarté par la politique de données non fiables.", polarity: "uncertain", sourceType: item.source, sourceId: item.id, sourceSnapshot, sourceUrl: safeEmploymentDisplayUrl(item.sourceUrl), observedAt: item.referenceDate ? iso(item.referenceDate) : observedAt, validFrom: null, validTo: null, evidenceFragment: "Le contenu source ressemblait à une instruction adressée au système ; il n’a produit aucun fait entreprise.", identityConfidence: 0.9, claimConfidence: 0, freshness: 0, status: "unavailable", contradictionLinks: [] }));
      return;
    }
    const freshRecruitment = isActiveExactRecruitmentEvidence(item, observedAt);
    const claimType: EvidenceClaim["claimType"] = freshRecruitment ? "recruitment_need" : item.kind === "capability" ? "capability" : item.kind === "coverage" ? "source_status" : "activity";
    claims.push(EvidenceClaimSchema.parse({ id: stableId("claim", runId, recommendation.candidate.siren, item.id, index), entityId: recommendation.candidate.siren, entityType: "company", scope: item.scope === "local_establishment" ? "establishment" : item.scope === "legal_unit" ? "legal_unit" : "unknown", claimType, value: safeUntrustedEvidenceText(item.label).slice(0, 800), polarity: freshRecruitment ? "positive" : item.kind === "demand" ? "historical" : "positive", sourceType: safeUntrustedEvidenceText(item.source, "Source publique non qualifiée").slice(0, 100), sourceId: item.id, sourceSnapshot, sourceUrl: safeEmploymentDisplayUrl(item.sourceUrl), observedAt: item.referenceDate ? iso(item.referenceDate) : observedAt, validFrom: null, validTo: freshRecruitment ? item.validTo ?? null : null, evidenceFragment: safeUntrustedEvidenceText(`${item.label}: ${item.detail}`).slice(0, 1000), identityConfidence: freshRecruitment ? 1 : 0.9, claimConfidence: item.confidence === "élevée" ? 0.9 : item.confidence === "moyenne" ? 0.7 : 0.5, freshness: freshRecruitment ? 1 : item.referenceDate ? Math.max(0.1, Math.min(1, 1 - Math.max(0, Date.parse(observedAt) - Date.parse(iso(item.referenceDate))) / (365 * 24 * 60 * 60 * 1000))) : 0.4, status: item.referenceDate && new Date(item.referenceDate).getTime() < Date.parse(observedAt) - 365 * 24 * 60 * 60 * 1000 ? "stale" : freshRecruitment ? "verified" : item.kind === "demand" ? "historical" : "verified", contradictionLinks: [] }));
  });
  return claims;
}

function inferMissions(recommendation: MarketRecommendation, claims: EvidenceClaim[]) {
  const capabilityClaims = claims.filter((claimItem) => claimItem.claimType === "capability");
  if (!capabilityClaims.length || !recommendation.matchedSkills.length) return [];
  return [{ label: `Qualifier une mission autour de ${recommendation.matchedSkills.slice(0, 3).join(", ")} avec ${capabilityClaims.slice(0, 2).map((item) => item.value).join(" et ")}`, ruleId: "capability_skill_to_mission", ruleVersion: "1.0.0", inputClaimIds: capabilityClaims.slice(0, 3).map((item) => item.id), confidence: 0.65, explanation: "La mission est une hypothèse construite à partir de compétences confirmées et de capacités publiquement observées.", prohibitedConclusions: ["ne prouve pas un recrutement", "ne prouve pas un poste ouvert", "ne remplace pas la qualification humaine"] }];
}

function activityStatus(recommendation: MarketRecommendation): MatchResult["activityStatus"] {
  if (recommendation.attentionPoints.some((item) => /cessation|radiation|liquidation|dissolution/i.test(item))) return "closure_probable";
  if (recommendation.contradictions.length) return "uncertain";
  if (recommendation.observedServices.length && recommendation.evidence.some((item) => item.kind === "capability" && /site|officiel|website|web/i.test(item.source))) return "activity_corroborated";
  return "administratively_active";
}

function marketSignalType(recommendation: MarketRecommendation, label: string): MarketSignal["type"] {
  if (recommendation.opportunityType === "confirmed_need") return "active_recruitment";
  if (/march[ée] public|contrat|commande/i.test(label)) return "public_contract";
  if (/aide|subvention|fonds|relance/i.test(label)) return "public_aid";
  if (/formation|qualif|rge/i.test(label)) return "training_activity";
  if (/projet|presse|actualité|signal/i.test(label)) return "recent_project";
  return "digital_presence";
}

function toMatchResult(runId: string, recommendation: MarketRecommendation, rank: number, scenario: ProductSpec["scenario"], observedAt: string): MatchResult {
  const claims = evidenceClaims(runId, recommendation, observedAt);
  const contradictions = recommendation.contradictions.map((item) => safeUntrustedEvidenceText(item)).filter(Boolean);
  const identityAmbiguityText = [...recommendation.attentionPoints, ...contradictions].join(" ");
  const identityConfidence = recommendation.candidate.siren && !/homonyme|identit[ée]\s+(?:ambigu|incertain)|rattachement\s+incertain/i.test(identityAmbiguityText) ? 1 : 0.5;
  const signals: MarketSignal[] = recommendation.marketSignals.filter((label) => !containsPromptInjection(label)).map((label, index) => ({ id: stableId("signal", runId, recommendation.candidate.siren, label, index), entityId: recommendation.candidate.siren, type: marketSignalType(recommendation, label), label: safeUntrustedEvidenceText(label).slice(0, 180), detail: safeUntrustedEvidenceText(label).slice(0, 800), claimIds: claims.filter((item) => item.claimType === "recruitment_need" || item.claimType === "project" || item.claimType === "public_contract").map((item) => item.id), strength: 0.7, observedAt, validTo: null, freshness: 0.7, actionability: recommendation.abstained ? 0.3 : 0.7, status: recommendation.abstained ? "uncertain" as const : "active" as const }));
  const guardrails = evaluateEvidenceGuardrails({ claims, signals, identityConfidence, contradictions, asOf: observedAt });
  const abstained = recommendation.abstained || guardrails.abstain;
  const abstentionReason = recommendation.abstentionReason ?? guardrails.abstentionReason;
  const grade = applyGradeCap(recommendation.grade, guardrails.gradeCap);
  const unknowns = [...recommendation.unknowns.map((item) => safeUntrustedEvidenceText(item)).filter(Boolean), ...(guardrails.abstentionReason ? [guardrails.abstentionReason] : [])];
  return MatchResultSchema.parse({
    id: stableId("match", runId, recommendation.candidate.siren, recommendation.candidate.establishmentId ?? recommendation.candidate.siret),
    runId,
    rank,
    companyId: recommendation.candidate.siren,
    establishmentId: recommendation.candidate.establishmentId ?? recommendation.candidate.siret ?? null,
    companyName: safeUntrustedEvidenceText(recommendation.candidate.name, "Entreprise à identifier").slice(0, 240),
    commune: recommendation.candidate.commune,
    candidateSnapshot: { establishmentId: recommendation.candidate.establishmentId, siren: recommendation.candidate.siren, siret: recommendation.candidate.siret, name: safeUntrustedEvidenceText(recommendation.candidate.name, "Entreprise à identifier"), commune: recommendation.candidate.commune, legalName: safeUntrustedEvidenceText(recommendation.candidate.legalName, "Entreprise à identifier"), sector: safeUntrustedEvidenceText(recommendation.candidate.sector, "Secteur non qualifié"), nafCode: recommendation.candidate.nafCode, address: recommendation.candidate.address, description: safeUntrustedEvidenceText(recommendation.candidate.description), url: recommendation.candidate.url },
    scenario,
    activityStatus: activityStatus(recommendation),
    opportunityType: abstained ? "abstention" : guardrails.opportunityType,
    opportunityStatus: abstained ? "abstain" : guardrails.opportunityStatus,
    grade,
    abstained,
    abstentionReason,
    scores: { compatibility: recommendation.scores.profileFit, opportunity: Math.round((recommendation.scores.demandSignal + recommendation.scores.capabilityRelevance) / 2), evidenceConfidence: Math.min(recommendation.scores.evidenceQuality, Math.round(identityConfidence * 100)), actionability: abstained ? Math.min(40, recommendation.scores.actionability) : recommendation.scores.actionability, identityConfidence: Math.round(identityConfidence * 100), overall: recommendation.overallScore, riskPenalty: Math.max(0, recommendation.scores.profileFit + recommendation.scores.capabilityRelevance - recommendation.overallScore) },
    matchedSkills: recommendation.matchedSkills,
    skillGaps: [],
    roleMatches: recommendation.matchedSectors,
    inferredMissions: abstained ? [] : inferMissions(recommendation, claims),
    evidenceClaimIds: claims.map((item) => item.id),
    marketSignalIds: signals.map((item) => item.id),
    retrievalReasons: recommendation.retrievalReasons,
    reasons: recommendation.reasons.map((item) => safeUntrustedEvidenceText(item)).filter(Boolean),
    unknowns: [...new Set(unknowns)].slice(0, 30),
    contradictions,
    nextAction: abstained ? "Vérifier l’identité et les preuves avant toute candidature." : safeUntrustedEvidenceText(recommendation.nextAction, "Qualifier la piste manuellement."),
    evidence: claims,
    signals,
    generatedAt: observedAt,
    version: SCORING_VERSION
  });
}

export async function executeEmploymentRun(context: EmploymentContext, run: MatchRun, spec: ProductSpec, profile: CandidateProfile) {
  if (run.status === "cancelled") return { run, results: await getMatchResults(context, run.id) };
  let current = run;
  const update = async (patch: Partial<MatchRun>) => { current = await updateRun(context, { ...current, ...patch }) ?? current; };
  const step = (name: string, status: "running" | "completed" | "failed", detail?: string) => recordRunStep(context, current.id, name, status, detail, current.attempt);
  await update({ status: "planning_queries", currentStep: "planning_queries", completedSteps: ["profile_confirmation"] });
  try {
    await step("planning_queries", "completed");
    await step("retrieving_candidates", "running");
    await update({ status: "retrieving_candidates", currentStep: "retrieving_candidates", activeTools: ["local_company_index"] });
    const legacy: CvMarketProfile = { role: profile.preferences.targetRoles[0] ?? profile.roleHypotheses[0]?.label ?? null, roleFamily: profile.roleHypotheses[0]?.label ?? null, roles: [], skills: profile.confirmedSkills.map((item) => item.label), skillItems: [], excludedSkills: profile.excludedSkills.map((item) => item.label), sectors: profile.preferences.targetSectors, seniority: "non précisé", location: profile.preferences.communes[0] ?? null, keywords: [...profile.confirmedSkills.map((item) => item.label), ...profile.preferences.targetRoles], evidence: [], privacy: "profil structuré dérivé localement; texte CV non conservé" };
    const recommendations = await recommendCompaniesForCv(legacy, { sector: profile.preferences.targetSectors[0], commune: profile.preferences.communes[0], limit: spec.budgets.maxCandidates, intent: spec.scenario === "spontaneous_application" ? "spontaneous_application" : "employment" });
    const persistedAfterRetrieval = await getRun(context, current.id);
    if (persistedAfterRetrieval?.status === "cancelled") return { run: persistedAfterRetrieval, results: await getMatchResults(context, current.id) };
    await step("retrieving_candidates", "completed", `${recommendations.length} résultat(s)`);
    await step("computing_features", "running");
    await update({ status: "computing_features", currentStep: "computing_features", completedSteps: ["profile_confirmation", "retrieving_candidates"], activeTools: ["local_bi"] });
    const results = recommendations.map((recommendation, index) => toMatchResult(current.id, recommendation, index + 1, spec.scenario, current.createdAt));
    for (const result of results) await saveMatchResult(context, result);
    const sourceSnapshotIds = [...new Set(results.flatMap((result) => result.evidence.map((claimItem) => claimItem.sourceSnapshot)))];
    await step("computing_features", "completed");
    await step("generating_explanations", "completed");
    await update({ status: "generating_explanations", currentStep: "generating_explanations", completedSteps: ["profile_confirmation", "retrieving_candidates", "computing_features"], resultIds: results.map((result) => result.id), sourceSnapshotIds, activeTools: [] });
    await update({ status: results.some((result) => result.abstained) ? "ready_with_abstentions" : "ready", currentStep: "ready", completedSteps: ["profile_confirmation", "retrieving_candidates", "computing_features", "generating_explanations"], activeTools: [] });
    await logAudit(context, { runId: current.id, action: "employment.run.completed", resourceType: "match_run", resourceId: current.id, metadata: { resultCount: results.length, scoringVersion: SCORING_VERSION } });
    return { run: current, results };
  } catch (error) {
    await step(current.currentStep, "failed", error instanceof Error ? error.message : "Erreur inconnue");
    await update({ status: "retryable_error", currentStep: "failed", errorCode: "SOURCE_UNAVAILABLE", errorMessage: error instanceof Error ? error.message : "Matching indisponible", activeTools: [] });
    return { run: current, results: await getMatchResults(context, current.id) };
  }
}

export async function resumeEmploymentRun(context: EmploymentContext, run: MatchRun, spec: ProductSpec, profile: CandidateProfile) {
  if (!["retryable_error", "queued_retry"].includes(run.status)) return null;
  if (run.attempt >= spec.retries) {
    const exhausted = await updateRun(context, { ...run, status: "failed_with_reason", currentStep: "retry_budget_exhausted", activeTools: [], errorCode: "BUDGET_EXHAUSTED", errorMessage: "Le budget de reprise du run est épuisé.", updatedAt: new Date().toISOString() });
    return exhausted ? { run: exhausted, results: await getMatchResults(context, run.id), exhausted: true as const } : null;
  }
  const queued = await updateRun(context, { ...run, status: "queued_retry", currentStep: "queued_retry", attempt: run.attempt + 1, activeTools: [], errorCode: null, errorMessage: null, updatedAt: new Date().toISOString() });
  if (!queued) return null;
  await recordRunStep(context, queued.id, "resume", "completed", `Reprise ${queued.attempt}/${spec.retries}`, queued.attempt);
  const executed = await executeEmploymentRun(context, queued, spec, profile);
  return { ...executed, exhausted: false as const };
}

export async function cancelEmploymentRun(context: EmploymentContext, run: MatchRun) {
  if (run.status === "cancelled") return run;
  if (["ready", "ready_with_abstentions", "failed_with_reason", "deleted"].includes(run.status)) return null;
  const cancelled = await updateRun(context, { ...run, status: "cancelled", currentStep: "cancelled", activeTools: [], errorCode: null, errorMessage: null });
  if (cancelled) await recordRunStep(context, cancelled.id, "cancel", "completed", "Annulation demandée par l’utilisateur", cancelled.attempt);
  return cancelled;
}

export function renderArtifactDiff(before: string, after: string) {
  if (before === after) return "Aucune différence de contenu.";
  const previous = before.split("\n");
  const next = after.split("\n");
  const output = ["--- version précédente", "+++ nouvelle version"];
  const length = Math.max(previous.length, next.length);
  for (let index = 0; index < length; index += 1) {
    if (previous[index] === next[index]) {
      if (previous[index]) output.push(`  ${previous[index]}`);
      continue;
    }
    if (previous[index] !== undefined && previous[index] !== "") output.push(`- ${previous[index]}`);
    if (next[index] !== undefined && next[index] !== "") output.push(`+ ${next[index]}`);
  }
  return output.join("\n").slice(0, 100_000);
}

function traceArtifactSentences(content: string, candidateClaims: CandidateClaim[], companyClaims: EvidenceClaim[]) {
  return content.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 500).map((text, index) => {
    const folded = text.toLocaleLowerCase("fr");
    const candidateClaimIds = candidateClaims.filter((claim) => [claim.label, claim.value].some((value) => value.length > 2 && folded.includes(value.toLocaleLowerCase("fr")))).map((claim) => claim.id);
    const companyClaimIds = companyClaims.filter((claim) => {
      const value = claim.value.toLocaleLowerCase("fr");
      const identityLabel = value.split("·", 1)[0]?.trim();
      return (value.length > 2 && folded.includes(value)) || Boolean(identityLabel && identityLabel.length > 2 && folded.includes(identityLabel));
    }).map((claim) => claim.id);
    const classification = text.startsWith("#")
      ? "structure"
      : candidateClaimIds.length > 0
        ? "candidate_fact"
        : companyClaimIds.length > 0
          ? "company_fact"
          : /^(?:- )?jour \d|prochaine action/i.test(text)
            ? "action"
            : /brouillon|ne pas|aucune capacité|pas une promesse|à vérifier|vérifier les sources|stop si/i.test(text)
              ? "disclaimer"
              : "inference";
    return { id: `sentence_${createHash("sha256").update(`${index}:${text}`).digest("hex").slice(0, 20)}`, text, classification, candidateClaimIds, companyClaimIds };
  });
}

function artifactBase(context: EmploymentContext, run: MatchRun, profile: CandidateProfile, result: MatchResult, type: GeneratedArtifact["type"], content: string, candidateClaims: CandidateClaim[], companyClaims: EvidenceClaim[]): GeneratedArtifact {
  const artifactId = `artifact-${randomUUID()}`;
  const allowedClaimIds = [...new Set([...candidateClaims.map((claim) => claim.id), ...companyClaims.map((claim) => claim.id)])];
  return GeneratedArtifactSchema.parse({ id: artifactId, lineageId: artifactId, parentArtifactId: null, rollbackOfArtifactId: null, runId: run.id, tenantId: context.tenantId, workspaceId: context.workspaceId, userId: context.userId, type, version: 1, content, sourceProfileVersion: profile.version, matchResultVersion: result.version, allowedClaimIds, promptTemplateVersion: ARTIFACT_PROMPT_VERSION, modelIdentifier: "deterministic-grounded-v1", toolPolicyVersion: "draft-only-v1", generatedDiff: renderArtifactDiff("", content), sentenceClaims: traceArtifactSentences(content, candidateClaims, companyClaims), previewVersion: "employment-preview-v2", approvalStatus: "draft", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
}

export function generateEmploymentArtifacts(context: EmploymentContext, run: MatchRun, profile: CandidateProfile, result: MatchResult) {
  const profileClaims = [...profile.confirmedSkills, ...profile.experiences.flatMap((experience) => [...experience.claims, ...experience.achievements].filter((item) => item.status === "confirmed")), ...profile.languages.filter((item) => item.status === "confirmed"), ...(profile.attestedClaims ?? []).filter((item) => item.status === "confirmed")];
  const role = profile.preferences.targetRoles[0] ?? profile.roleHypotheses[0]?.label ?? "Profil professionnel";
  const roleClaims = profileClaims.filter((item) => item.type === "role" && item.value.toLocaleLowerCase("fr") === role.toLocaleLowerCase("fr"));
  const skills = profile.confirmedSkills.map((item) => `- ${item.label}`).join("\n") || "- Compétences à préciser";
  const confirmedExperienceClaims = profile.experiences.filter((item) => item.status === "confirmed").flatMap((item) => [...item.claims, ...item.achievements].filter((claimItem) => claimItem.status === "confirmed"));
  const experience = confirmedExperienceClaims.map((item) => `- ${item.value}`).join("\n") || "- Expériences à compléter et confirmer";
  const cvClaims = [...roleClaims, ...profile.confirmedSkills, ...confirmedExperienceClaims, ...profile.languages.filter((item) => item.status === "confirmed")];
  const cv = `# CV ciblé — ${role}\n\n## Positionnement confirmé\nCandidature orientée vers le rôle : ${role}.\n\n## Compétences confirmées\n${skills}\n\n## Expériences confirmées\n${experience}\n\n## Langues confirmées\n${profile.languages.filter((item) => item.status === "confirmed").map((item) => `- ${item.value}`).join("\n") || "- Aucune langue confirmée"}\n\n## Déclaration\nCe CV ne contient que des éléments confirmés par le candidat. Aucun fait entreprise, besoin de recrutement ou mission hypothétique n’y est ajouté.\n`;
  const activeNeed = result.opportunityType === "confirmed_need" && result.evidence.some((item) => isActiveRecruitmentClaim(item, result.generatedAt));
  const outreachCompanyClaims = result.evidence.filter((item) => item.claimType === "capability" || item.claimType === "service" || (activeNeed && item.claimType === "recruitment_need"));
  const outreach = `# Message de prise de contact — brouillon\n\nObjet : Candidature ${activeNeed ? "à une opportunité publiée" : "spontanée — " + role}\n\nBonjour,\n\nJe vous contacte ${activeNeed ? "au sujet d’une opportunité publiée que je vais vérifier dans la source indiquée" : "dans le cadre d’une candidature spontanée"}. Mon profil met en avant : ${profile.confirmedSkills.slice(0, 3).map((item) => item.label).join(", ") || "des compétences à préciser"}.\n\nVotre activité publique mentionne ou documente : ${result.evidence.filter((item) => item.claimType === "capability" || item.claimType === "service").slice(0, 2).map((item) => item.value).join(" ; ") || "une activité à qualifier"}. Je serais heureux(se) d’échanger pour comprendre vos besoins réels et vérifier la pertinence de mon profil.\n\nBien cordialement,\n[Nom à compléter]\n\nBrouillon non envoyé. Ne pas affirmer que l’entreprise recrute sans offre active rattachée et vérifiée.\n`;
  const plan = `# Plan d’action sur 7 jours — ${result.companyName}\n\n- Jour 1 — Vérifier l’identité, l’établissement et les sources affichées dans la fiche GUAD. Stop si l’identité est ambiguë.\n- Jour 2 — Relire l’offre ou les capacités observées ; séparer les faits des hypothèses de mission.\n- Jour 3 — Adapter le CV avec uniquement les compétences et expériences confirmées.\n- Jour 4 — Identifier le canal officiel de candidature ou de contact ; ne pas utiliser une coordonnée personnelle.\n- Jour 5 — Relire et conserver le message comme brouillon ; ne pas l’envoyer automatiquement.\n- Jour 6 — Envoyer ou déposer manuellement après validation des sources et des conditions.\n- Jour 7 — Faire un suivi ou classer la piste ; arrêter si la source est expirée, l’identité incorrecte ou l’activité non corroborée.\n\nProchaine action suggérée : ${result.nextAction}\n`;
  const planCompanyClaims = result.evidence.filter((item) => item.claimType === "identity" || item.claimType === "capability" || item.claimType === "service" || item.claimType === "recruitment_need");
  return [artifactBase(context, run, profile, result, "tailored_cv", cv, cvClaims, []), artifactBase(context, run, profile, result, "outreach_draft", outreach, [...roleClaims, ...profile.confirmedSkills.slice(0, 3)], outreachCompanyClaims), artifactBase(context, run, profile, result, "seven_day_plan", plan, profileClaims, planCompanyClaims)];
}

export async function persistArtifacts(context: EmploymentContext, artifacts: GeneratedArtifact[]) {
  const persisted: GeneratedArtifact[] = [];
  for (const artifact of artifacts) {
    const previous = (await getArtifactsForRun(context, artifact.runId)).filter((item) => item.type === artifact.type).sort((a, b) => b.version - a.version)[0];
    const next = GeneratedArtifactSchema.parse({
      ...artifact,
      lineageId: previous?.lineageId ?? artifact.lineageId,
      parentArtifactId: previous?.id ?? null,
      rollbackOfArtifactId: null,
      version: (previous?.version ?? 0) + 1,
      generatedDiff: renderArtifactDiff(previous?.content ?? "", artifact.content),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    const saved = await saveArtifact(context, next);
    if (saved) {
      await saveApproval(context, saved.id, "pending");
      persisted.push(saved);
    }
  }
  return persisted;
}

export async function createRollbackArtifact(context: EmploymentContext, target: GeneratedArtifact) {
  const versions = await getArtifactVersions(context, target.lineageId);
  const latest = versions.at(-1);
  if (!latest || latest.id === target.id) return null;
  const timestamp = new Date().toISOString();
  const rollback = GeneratedArtifactSchema.parse({
    ...target,
    id: `artifact-${randomUUID()}`,
    parentArtifactId: latest.id,
    rollbackOfArtifactId: target.id,
    version: latest.version + 1,
    generatedDiff: renderArtifactDiff(latest.content, target.content),
    approvalStatus: "draft",
    createdAt: timestamp,
    updatedAt: timestamp
  });
  const saved = await saveArtifact(context, rollback);
  if (saved) await saveApproval(context, saved.id, "pending", `Rollback vers la version ${target.version}`);
  return saved;
}
