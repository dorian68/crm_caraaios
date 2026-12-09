import { z } from "zod";

const id = z.string().min(1).max(160);
const dateTime = z.string().datetime({ offset: true });
const boundedText = (max: number) => z.string().trim().max(max);

export const EmploymentScenarioSchema = z.enum(["employment", "spontaneous_application", "freelance", "training_orientation"]);
export type EmploymentScenario = z.infer<typeof EmploymentScenarioSchema>;

export const EmploymentScopeSchema = z.enum(["legal_unit", "establishment", "brand", "group", "website", "project", "unknown"]);
export type EmploymentScope = z.infer<typeof EmploymentScopeSchema>;

export const ConfidenceSchema = z.enum(["high", "medium", "low", "abstain"]);
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const CandidateClaimSchema = z.object({
  id,
  type: z.enum(["skill", "experience", "achievement", "tool", "language", "qualification", "preference", "constraint", "role"]),
  label: boundedText(180),
  value: boundedText(500),
  sourceDocumentRef: boundedText(180),
  sourceSpan: z.object({ start: z.number().int().min(0), end: z.number().int().min(0), page: z.number().int().positive().nullable().optional(), section: boundedText(100).nullable().optional() }),
  status: z.enum(["confirmed", "unconfirmed", "excluded"]),
  confidence: z.number().min(0).max(1)
});
export type CandidateClaim = z.infer<typeof CandidateClaimSchema>;

export const CandidateExperienceSchema = z.object({
  id,
  title: boundedText(180),
  employer: boundedText(180).nullable(),
  period: boundedText(120).nullable(),
  achievements: z.array(CandidateClaimSchema).max(30),
  claims: z.array(CandidateClaimSchema).max(60),
  status: z.enum(["confirmed", "unconfirmed", "excluded"])
});
export type CandidateExperience = z.infer<typeof CandidateExperienceSchema>;

export const CandidateProfileSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  sourceDocumentRef: boundedText(180),
  sourceDocumentHash: boundedText(128).nullable(),
  version: z.number().int().positive(),
  createdAt: dateTime,
  updatedAt: dateTime,
  retentionDeadline: dateTime,
  consent: z.object({ processing: z.boolean(), persistence: z.boolean(), createdAt: dateTime.nullable(), policyVersion: boundedText(80) }),
  experiences: z.array(CandidateExperienceSchema).max(80),
  confirmedSkills: z.array(CandidateClaimSchema).max(100),
  unconfirmedSkills: z.array(CandidateClaimSchema).max(100),
  excludedSkills: z.array(CandidateClaimSchema).max(100),
  attestedClaims: z.array(CandidateClaimSchema).max(200),
  tools: z.array(CandidateClaimSchema).max(100),
  languages: z.array(CandidateClaimSchema).max(30),
  roleHypotheses: z.array(z.object({
    id,
    label: boundedText(180),
    taxonomyCode: boundedText(80).nullable(),
    taxonomyVersion: boundedText(100).nullable().default(null),
    mappingStatus: z.enum(["exact", "candidate", "local_extension", "unresolved"]).default("unresolved"),
    confidence: z.number().min(0).max(1),
    sourceSnapshot: boundedText(180).nullable().default(null),
    sourceClaimIds: z.array(id).max(30)
  })).max(30),
  preferences: z.object({ communes: z.array(boundedText(120)).max(40), radiusKm: z.number().min(0).max(250).nullable(), workModes: z.array(boundedText(80)).max(10), contractTypes: z.array(boundedText(80)).max(10), targetSectors: z.array(boundedText(120)).max(30), targetRoles: z.array(boundedText(180)).max(30) }),
  constraints: z.object({ availability: boundedText(120).nullable(), mobility: boundedText(240).nullable(), languages: z.array(boundedText(80)).max(20), other: z.array(boundedText(240)).max(20) }),
  redactionReport: z.object({ removedFields: z.array(boundedText(100)).max(30), redactionVersion: boundedText(80), rawTextPersisted: z.literal(false), rawTextLogged: z.literal(false) }),
  confirmationStatus: z.enum(["draft", "awaiting_confirmation", "confirmed", "expired", "deleted"])
});
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;

export const TaxonomyMappingStatusSchema = z.enum(["exact", "candidate", "local_extension", "unresolved"]);
export type TaxonomyMappingStatus = z.infer<typeof TaxonomyMappingStatusSchema>;

export const SkillTaxonomyMappingSchema = z.object({
  input: boundedText(180),
  taxonomyCode: boundedText(80).nullable(),
  parentTaxonomyCode: boundedText(80).nullable().default(null),
  taxonomyVersion: boundedText(100),
  label: boundedText(240),
  mappingStatus: TaxonomyMappingStatusSchema,
  mappingConfidence: z.number().min(0).max(1),
  matchedTerm: boundedText(180).nullable(),
  sourceSnapshot: boundedText(180),
  source: boundedText(120)
});
export type SkillTaxonomyMapping = z.infer<typeof SkillTaxonomyMappingSchema>;

export const JobProfileSchema = z.object({
  id,
  label: boundedText(180),
  taxonomyCode: boundedText(80).nullable(),
  parentTaxonomyCode: boundedText(80).nullable().default(null),
  taxonomyVersion: boundedText(100),
  appellations: z.array(boundedText(180)).max(30),
  skills: z.array(boundedText(180)).max(100),
  skillMappings: z.array(SkillTaxonomyMappingSchema).max(100).default([]),
  contexts: z.array(boundedText(180)).max(30),
  transferableSkills: z.array(boundedText(180)).max(50),
  mappingStatus: TaxonomyMappingStatusSchema.default("unresolved"),
  mappingConfidence: z.number().min(0).max(1).default(0),
  matchedTerms: z.array(boundedText(180)).max(30).default([]),
  sourceSnapshot: boundedText(180).default("legacy-unsnapshotted"),
  sourceUrl: z.string().url().nullable().default(null),
  source: boundedText(120)
});
export type JobProfile = z.infer<typeof JobProfileSchema>;

export const EvidenceClaimSchema = z.object({
  id,
  entityId: id,
  entityType: z.enum(["company", "establishment", "brand", "group", "website", "project", "candidate"]),
  scope: EmploymentScopeSchema,
  claimType: z.enum(["identity", "activity", "capability", "service", "recruitment_need", "project", "public_contract", "aid", "qualification", "training", "innovation", "financial_context", "legal_event", "location", "source_status"]),
  value: boundedText(800),
  polarity: z.enum(["positive", "negative", "conditional", "historical", "uncertain"]),
  sourceType: boundedText(100),
  sourceId: boundedText(180),
  sourceSnapshot: boundedText(180),
  sourceUrl: z.string().url().nullable(),
  observedAt: dateTime,
  validFrom: dateTime.nullable(),
  validTo: dateTime.nullable(),
  evidenceFragment: boundedText(1000),
  identityConfidence: z.number().min(0).max(1),
  claimConfidence: z.number().min(0).max(1),
  freshness: z.number().min(0).max(1),
  status: z.enum(["verified", "inferred", "historical", "stale", "unavailable", "contradicted"]),
  contradictionLinks: z.array(id).max(30)
});
export type EvidenceClaim = z.infer<typeof EvidenceClaimSchema>;

export const MarketSignalSchema = z.object({
  id,
  entityId: id,
  type: z.enum(["active_recruitment", "recent_project", "public_contract", "public_aid", "innovation", "training_activity", "digital_presence", "local_presence", "legal_attention", "activity_uncertain"]),
  label: boundedText(180),
  detail: boundedText(800),
  claimIds: z.array(id).max(50),
  strength: z.number().min(0).max(1),
  observedAt: dateTime,
  validTo: dateTime.nullable(),
  freshness: z.number().min(0).max(1),
  actionability: z.number().min(0).max(1),
  status: z.enum(["active", "historical", "uncertain", "unavailable"])
});
export type MarketSignal = z.infer<typeof MarketSignalSchema>;

export const SourceSnapshotSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  runId: id,
  entityId: id,
  sourceType: boundedText(100),
  sourceIdentifier: boundedText(180),
  sourceUrl: z.string().url().nullable(),
  licenseMetadata: z.object({ name: boundedText(180), url: z.string().url().nullable(), status: z.enum(["known", "unknown", "restricted"]) }),
  observedAt: dateTime,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  snapshot: z.object({
    kind: z.literal("normalized_evidence_fragment"),
    claimId: id,
    claimType: boundedText(100),
    value: boundedText(800),
    evidenceFragment: boundedText(1000),
    status: boundedText(40),
    validFrom: dateTime.nullable(),
    validTo: dateTime.nullable()
  }),
  untrustedContent: z.literal(true),
  retentionDeadline: dateTime,
  createdAt: dateTime
});
export type SourceSnapshot = z.infer<typeof SourceSnapshotSchema>;

export const ProductSpecSchema = z.object({
  id,
  schemaVersion: boundedText(80),
  tenantId: id,
  workspaceId: id,
  userId: id,
  scenario: EmploymentScenarioSchema,
  candidateProfileId: id,
  candidateProfileVersion: z.number().int().positive(),
  geographicScope: z.object({ communes: z.array(boundedText(120)).max(40), radiusKm: z.number().min(0).max(250).nullable(), department: z.literal("971") }),
  targetRoles: z.array(JobProfileSchema).max(30),
  sourcePolicy: z.object({ allowedSourceTypes: z.array(boundedText(100)).max(50), maxAgeDays: z.number().int().min(1).max(3650), requireFirstPartyForCapability: z.boolean(), requireExactIdentityForNeed: z.boolean() }),
  evidencePolicy: z.object({ minIdentityConfidence: z.number().min(0).max(1), minClaimConfidence: z.number().min(0).max(1), showUnknowns: z.literal(true), allowHistoricalContext: z.boolean() }),
  rankingPolicy: z.object({ version: boundedText(80), compatibilityWeights: z.record(z.number().min(0).max(1)), opportunityWeights: z.record(z.number().min(0).max(1)), gradeCaps: z.array(boundedText(240)).max(30) }),
  prohibitedAttributes: z.array(boundedText(120)).max(40),
  requestedOutputs: z.array(z.enum(["tailored_cv", "outreach_draft", "seven_day_plan"])).min(1),
  toolPolicy: z.object({ allowExternalSend: z.literal(false), allowedConnectors: z.array(boundedText(120)).max(30), allowWebFetch: z.boolean() }),
  budgets: z.object({ maxCandidates: z.number().int().min(1).max(100), maxSourceCalls: z.number().int().min(1).max(1000), maxLatencyMs: z.number().int().min(1000).max(300000), maxArtifactRetries: z.number().int().min(0).max(3) }),
  retries: z.number().int().min(0).max(5),
  timeouts: z.object({ retrievalMs: z.number().int().min(100).max(120000), generationMs: z.number().int().min(100).max(120000) }),
  humanApprovals: z.array(z.enum(["profile_confirmation", "artifact_approval"])),
  retentionPolicy: z.object({ profileDays: z.number().int().min(1).max(730), runDays: z.number().int().min(1).max(730), artifactDays: z.number().int().min(1).max(730) }),
  acceptanceCriteria: z.array(boundedText(300)).max(50),
  createdAt: dateTime
});
export type ProductSpec = z.infer<typeof ProductSpecSchema>;

export const MatchRunStatusSchema = z.enum(["received", "validating", "extracting", "awaiting_user_confirmation", "planning_queries", "retrieving_candidates", "loading_company_profiles", "computing_features", "ranking", "generating_explanations", "generating_artifacts", "ready", "ready_with_abstentions", "retryable_error", "queued_retry", "failed_with_reason", "cancelled", "deleted"]);
export type MatchRunStatus = z.infer<typeof MatchRunStatusSchema>;

export const MatchResultSchema = z.object({
  id,
  runId: id,
  rank: z.number().int().positive(),
  companyId: id,
  establishmentId: id.nullable(),
  companyName: boundedText(240),
  commune: boundedText(120).nullable(),
  candidateSnapshot: z.object({
    establishmentId: boundedText(160),
    siren: boundedText(20),
    siret: boundedText(20),
    name: boundedText(240),
    commune: boundedText(120),
    legalName: boundedText(240),
    sector: boundedText(180),
    nafCode: boundedText(30),
    address: boundedText(400),
    description: boundedText(1000),
    url: boundedText(1000)
  }),
  scenario: EmploymentScenarioSchema,
  activityStatus: z.enum(["activity_corroborated", "administratively_active", "uncertain", "closure_probable", "closed", "historical_only"]),
  opportunityType: z.enum(["confirmed_need", "documented_capability", "spontaneous_target", "market_signal", "exploration", "abstention"]),
  opportunityStatus: z.enum(["confirmed", "plausible", "exploratory", "abstain"]),
  grade: z.enum(["A", "B", "C", "D"]),
  abstained: z.boolean(),
  abstentionReason: boundedText(300).nullable(),
  scores: z.object({ compatibility: z.number().min(0).max(100), opportunity: z.number().min(0).max(100), evidenceConfidence: z.number().min(0).max(100), actionability: z.number().min(0).max(100), identityConfidence: z.number().min(0).max(100), overall: z.number().min(0).max(100), riskPenalty: z.number().min(0).max(100) }),
  matchedSkills: z.array(boundedText(180)).max(50),
  skillGaps: z.array(boundedText(180)).max(50),
  roleMatches: z.array(boundedText(180)).max(30),
  inferredMissions: z.array(z.object({ label: boundedText(240), ruleId: boundedText(100), ruleVersion: boundedText(80), inputClaimIds: z.array(id).max(30), confidence: z.number().min(0).max(1), explanation: boundedText(800), prohibitedConclusions: z.array(boundedText(240)).max(20) })).max(30),
  evidenceClaimIds: z.array(id).max(100),
  marketSignalIds: z.array(id).max(50),
  retrievalReasons: z.array(z.enum(["lexical_exact", "lexical_taxonomy", "semantic_profile", "semantic_experience", "market_signal", "geographic_filter", "graph_expansion"])).max(20),
  reasons: z.array(boundedText(500)).max(10),
  unknowns: z.array(boundedText(300)).max(30),
  contradictions: z.array(boundedText(300)).max(30),
  nextAction: boundedText(500),
  evidence: z.array(EvidenceClaimSchema).max(100),
  signals: z.array(MarketSignalSchema).max(50),
  generatedAt: dateTime,
  version: boundedText(80)
});
export type MatchResult = z.infer<typeof MatchResultSchema>;

export const MatchRunSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  productSpecId: id,
  candidateProfileId: id,
  candidateProfileVersion: z.number().int().positive(),
  status: MatchRunStatusSchema,
  currentStep: boundedText(120),
  completedSteps: z.array(boundedText(120)).max(50),
  activeTools: z.array(boundedText(120)).max(50),
  resultIds: z.array(id).max(100),
  artifactIds: z.array(id).max(20),
  sourceSnapshotIds: z.array(id).max(100),
  idempotencyKey: boundedText(180),
  attempt: z.number().int().min(0).max(5),
  budgetsUsed: z.object({ sourceCalls: z.number().int().min(0), latencyMs: z.number().int().min(0), artifactRetries: z.number().int().min(0) }),
  errorCode: boundedText(100).nullable(),
  errorMessage: boundedText(500).nullable(),
  createdAt: dateTime,
  updatedAt: dateTime,
  retentionDeadline: dateTime
});
export type MatchRun = z.infer<typeof MatchRunSchema>;

export const ArtifactSentenceClaimSchema = z.object({
  id,
  text: boundedText(2_000),
  classification: z.enum(["structure", "candidate_fact", "company_fact", "inference", "disclaimer", "action"]),
  candidateClaimIds: z.array(id).max(100),
  companyClaimIds: z.array(id).max(100)
});
export type ArtifactSentenceClaim = z.infer<typeof ArtifactSentenceClaimSchema>;

export const GeneratedArtifactSchema = z.object({
  id,
  lineageId: id,
  parentArtifactId: id.nullable(),
  rollbackOfArtifactId: id.nullable(),
  runId: id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  type: z.enum(["tailored_cv", "outreach_draft", "seven_day_plan"]),
  version: z.number().int().positive(),
  content: boundedText(100_000),
  sourceProfileVersion: z.number().int().positive(),
  matchResultVersion: boundedText(80),
  allowedClaimIds: z.array(id).max(200),
  promptTemplateVersion: boundedText(100),
  modelIdentifier: boundedText(160),
  toolPolicyVersion: boundedText(100),
  generatedDiff: boundedText(100_000),
  sentenceClaims: z.array(ArtifactSentenceClaimSchema).max(500),
  previewVersion: boundedText(100),
  approvalStatus: z.enum(["draft", "approved", "rejected", "expired"]),
  createdAt: dateTime,
  updatedAt: dateTime
});
export type GeneratedArtifact = z.infer<typeof GeneratedArtifactSchema>;

export const CvPreparationStatusSchema = z.enum(["to_structure", "improving", "to_verify", "ready_to_send"]);
export type CvPreparationStatus = z.infer<typeof CvPreparationStatusSchema>;

export const CvTargetSchema = z.object({
  type: z.enum(["none", "role", "active_offer", "spontaneous_company", "historical_offer", "unknown_company"]),
  label: boundedText(240),
  roleLabel: boundedText(180).nullable(),
  companyId: id.nullable(),
  companyName: boundedText(240).nullable(),
  offerId: id.nullable(),
  matchResultId: id.nullable(),
  activityStatus: z.enum(["confirmed", "observed", "historical", "unknown", "ambiguous"]),
  opportunityStatement: boundedText(500),
  observedAt: dateTime.nullable(),
  evidenceClaimIds: z.array(id).max(100),
  unknowns: z.array(boundedText(300)).max(30),
  sourceType: z.enum(["role", "guad_verified_offer", "guad_company_evidence", "user_job_description"]).default("role"),
  sourceUrl: z.string().url().nullable().default(null),
  sourceText: boundedText(20_000).nullable().default(null),
  requirements: z.array(z.object({
    id,
    label: boundedText(500),
    category: z.enum(["mission", "skill", "tool", "experience", "qualification", "language", "other"]),
    coverage: z.enum(["documented", "partial", "missing"]),
    candidateClaimIds: z.array(id).max(50)
  })).max(40).default([])
});
export type CvTarget = z.infer<typeof CvTargetSchema>;

export const CvDocumentLineSchema = z.object({
  id,
  text: boundedText(2_000),
  candidateClaimIds: z.array(id).max(100),
  targetRequirementIds: z.array(id).max(40).default([]),
  status: z.literal("supported").default("supported"),
  missingEvidence: z.array(z.object({
    question: boundedText(500),
    expectedType: z.enum(["object", "context", "scope", "method", "outcome"])
  })).max(8).default([]),
  emphasis: z.enum(["normal", "strong", "muted"]).default("normal")
});
export type CvDocumentLine = z.infer<typeof CvDocumentLineSchema>;

export const CvGeneratedBlockSchema = z.object({
  blockId: id,
  text: boundedText(2_000),
  candidateClaimIds: z.array(id).min(1).max(100),
  targetRequirementIds: z.array(id).max(40),
  status: z.enum(["supported", "rejected"]),
  missingEvidence: z.array(z.object({ question: boundedText(500), expectedType: z.enum(["object", "context", "scope", "method", "outcome"]) })).max(8)
});
export type CvGeneratedBlock = z.infer<typeof CvGeneratedBlockSchema>;

export const CvDocumentSectionSchema = z.object({
  id,
  type: z.enum(["summary", "experience", "skills", "tools", "languages", "education", "projects", "other"]),
  title: boundedText(180),
  subtitle: boundedText(240).nullable().default(null),
  date: boundedText(120).nullable().default(null),
  placement: z.enum(["main", "sidebar"]).nullable().default(null),
  included: z.boolean(),
  order: z.number().int().min(0).max(100),
  candidateClaimIds: z.array(id).max(200),
  lines: z.array(CvDocumentLineSchema).max(100)
});
export type CvDocumentSection = z.infer<typeof CvDocumentSectionSchema>;

export const CvDocumentSchema = z.object({
  schemaVersion: z.literal("cv-document-v1"),
  locale: z.enum(["fr-FR", "en-GB"]),
  displayName: boundedText(180),
  headline: boundedText(240),
  headlineClaimIds: z.array(id).max(100).default([]),
  contact: z.object({
    email: boundedText(320).nullable(),
    phone: boundedText(80).nullable(),
    location: boundedText(180).nullable(),
    links: z.array(z.object({ label: boundedText(80), url: z.string().url() })).max(8),
    confirmed: z.boolean()
  }),
  sections: z.array(CvDocumentSectionSchema).min(1).max(20),
  page: z.object({
    format: z.literal("A4"),
    theme: z.enum(["professional", "executive", "timeline", "minimal", "editorial", "essential", "modern", "classic"]),
    accent: z.enum(["navy", "forest", "slate", "burgundy"]).default("navy"),
    fontScale: z.number().min(0.85).max(1.2),
    density: z.enum(["comfortable", "compact"]),
    showBranding: z.boolean().default(false)
  })
});
export type CvDocument = z.infer<typeof CvDocumentSchema>;

export const CvAssessmentSchema = z.object({
  id,
  ruleVersion: boundedText(80),
  preparationStatus: CvPreparationStatusSchema,
  integrityStatus: z.enum(["pending", "pass", "fail"]),
  dimensions: z.object({
    targeting: z.number().min(0).max(100),
    evidenceStrength: z.number().min(0).max(100),
    clarity: z.number().min(0).max(100),
    structure: z.number().min(0).max(100),
    consistency: z.number().min(0).max(100),
    usefulCompleteness: z.number().min(0).max(100),
    documentRobustness: z.number().min(0).max(100),
    visualReadability: z.number().min(0).max(100)
  }),
  prioritySuggestionIds: z.array(id).max(3),
  blockingIssues: z.array(boundedText(300)).max(30),
  warnings: z.array(boundedText(300)).max(30),
  optionalAdvice: z.array(boundedText(300)).max(30),
  assessedAt: dateTime
});
export type CvAssessment = z.infer<typeof CvAssessmentSchema>;

export const TargetRoleSpecSchema = z.object({
  id,
  role: boundedText(180),
  mode: z.enum(["general", "active_offer", "spontaneous_application"]),
  companyId: id.nullable(),
  requirementIds: z.array(id).max(40),
  createdAt: dateTime
});
export type TargetRoleSpec = z.infer<typeof TargetRoleSpecSchema>;

const CvPlanBlockSchema = z.object({
  claimIds: z.array(id).max(100),
  maxLines: z.number().int().min(1).max(20),
  targetRequirementIds: z.array(id).max(40).default([])
});

export const CvPlanSchema = z.object({
  id,
  schemaVersion: z.literal("cv-plan-v1"),
  target: TargetRoleSpecSchema,
  headline: CvPlanBlockSchema,
  summary: CvPlanBlockSchema,
  experiences: z.array(z.object({
    experienceId: id,
    selectedClaimIds: z.array(id).max(60),
    targetRequirementIds: z.array(id).max(40),
    bulletBudget: z.number().int().min(1).max(8),
    priority: z.number().int().min(1).max(100),
    selectionReason: boundedText(500)
  })).max(80),
  skills: z.object({
    selectedClaimIds: z.array(id).max(100),
    groups: z.array(z.enum(["Compétences", "Pilotage", "Produit", "Outils", "Langues", "Qualifications"])).max(8)
  }),
  optionalSections: z.object({ interests: z.boolean(), languages: z.boolean(), projects: z.boolean() }),
  excludedClaimIds: z.array(id).max(500),
  createdAt: dateTime
});
export type CvPlan = z.infer<typeof CvPlanSchema>;

export const CvVariantSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  cvWorkspaceId: id,
  lineageId: id,
  parentVariantId: id.nullable(),
  rollbackOfVariantId: id.nullable(),
  name: boundedText(180),
  version: z.number().int().positive(),
  target: CvTargetSchema,
  plan: CvPlanSchema.nullable().default(null),
  document: CvDocumentSchema,
  assessment: CvAssessmentSchema,
  suggestionDecisions: z.array(z.object({ suggestionId: id, status: z.enum(["open", "accepted", "modified", "rejected", "ignored"]), proposed: boundedText(2_000) })).max(100),
  changeSummary: boundedText(500),
  approvalStatus: z.enum(["draft", "approved", "superseded"]),
  immutable: z.literal(true),
  createdAt: dateTime,
  approvedAt: dateTime.nullable()
});
export type CvVariant = z.infer<typeof CvVariantSchema>;

export const CvSuggestionSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  cvWorkspaceId: id,
  sourceVariantId: id,
  appliedVariantId: id.nullable(),
  targetSectionId: id,
  priority: z.number().int().min(1).max(3),
  kind: z.enum(["reorder", "rewrite", "highlight", "clarification", "remove", "add_confirmed_claim"]),
  status: z.enum(["open", "accepted", "modified", "rejected", "ignored"]),
  title: boundedText(180),
  problem: boundedText(500),
  before: boundedText(2_000),
  proposed: boundedText(2_000),
  reason: boundedText(800),
  benefit: boundedText(300),
  effort: z.enum(["quick", "moderate", "clarify"]),
  candidateClaimIds: z.array(id).min(1).max(100),
  companyClaimIds: z.array(id).max(100),
  ruleId: boundedText(100),
  ruleVersion: boundedText(80),
  applicable: z.boolean(),
  requiresClarification: z.boolean(),
  clarificationPrompt: boundedText(500).nullable(),
  decidedAt: dateTime.nullable(),
  createdAt: dateTime
});
export type CvSuggestion = z.infer<typeof CvSuggestionSchema>;

export const CvWorkspaceSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  candidateProfileId: id,
  candidateProfileVersion: z.number().int().positive(),
  productSpecId: id.nullable(),
  matchRunId: id.nullable(),
  matchResultId: id.nullable(),
  activeVariantId: id.nullable(),
  target: CvTargetSchema,
  status: z.enum(["onboarding", "active", "export_ready", "archived", "deleted"]),
  currentStep: z.enum(["profile", "target", "cv", "ready"]),
  createdAt: dateTime,
  updatedAt: dateTime,
  retentionDeadline: dateTime
});
export type CvWorkspace = z.infer<typeof CvWorkspaceSchema>;

export const CvIntegrityReportSchema = z.object({
  id,
  artifactType: z.literal("cv_integrity_report"),
  candidateProfileId: id,
  candidateProfileVersion: z.number().int().positive(),
  cvWorkspaceId: id,
  variantId: id,
  targetId: id,
  usedClaimIds: z.array(id).max(500),
  integrityStatus: z.enum(["pass", "fail"]),
  gates: z.array(z.object({
    id: z.enum(["integrity", "contacts", "chronology", "targeting", "redundancy", "language", "layout", "pdf", "metadata", "parity"]),
    status: z.enum(["pass", "fail"]),
    blocking: z.boolean(),
    issues: z.array(boundedText(300)).max(30)
  })).length(10),
  blockingIssues: z.array(boundedText(300)).max(100),
  warnings: z.array(boundedText(300)).max(100),
  checkedAt: dateTime
});
export type CvIntegrityReport = z.infer<typeof CvIntegrityReportSchema>;

export const CvExportSchema = z.object({
  id,
  artifactType: z.literal("cv_export").default("cv_export"),
  tenantId: id,
  workspaceId: id,
  userId: id,
  cvWorkspaceId: id,
  variantId: id,
  candidateProfileId: id,
  candidateProfileVersion: z.number().int().positive(),
  targetId: id,
  usedClaimIds: z.array(id).max(500),
  integrityReportId: id,
  format: z.enum(["pdf", "docx", "text"]),
  delivery: z.enum(["browser_print", "private_object"]),
  status: z.enum(["prepared", "downloaded", "expired", "failed"]),
  integrityStatus: z.literal("pass"),
  validation: z.object({ blockingIssues: z.array(boundedText(300)).max(30), warnings: z.array(boundedText(300)).max(30), textOrderChecked: z.boolean(), paginationChecked: z.boolean() }),
  storageRef: boundedText(500).nullable(),
  createdAt: dateTime,
  expiresAt: dateTime
});
export type CvExport = z.infer<typeof CvExportSchema>;

export const EmploymentApplicationSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  cvWorkspaceId: id,
  targetLabel: boundedText(300),
  roleLabel: boundedText(180).nullable(),
  companyName: boundedText(240).nullable(),
  sourceUrl: z.string().url().max(2_000).nullable(),
  status: z.enum(["preparing", "ready", "sent", "interview", "offer", "rejected", "withdrawn"]),
  appliedAt: dateTime.nullable(),
  nextActionAt: dateTime.nullable(),
  note: boundedText(2_000).nullable(),
  createdAt: dateTime,
  updatedAt: dateTime
});
export type EmploymentApplication = z.infer<typeof EmploymentApplicationSchema>;

export const EmploymentBillingEntitlementSchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  plan: z.literal("pro"),
  status: z.enum(["active", "inactive"]),
  stripeCustomerId: boundedText(160).nullable(),
  stripeSubscriptionId: boundedText(160).nullable(),
  updatedAt: dateTime
});
export type EmploymentBillingEntitlement = z.infer<typeof EmploymentBillingEntitlementSchema>;

export const ShortlistEntrySchema = z.object({
  id,
  tenantId: id,
  workspaceId: id,
  userId: id,
  runId: id,
  resultId: id,
  status: z.enum(["saved", "rejected"]),
  reason: boundedText(500).nullable(),
  createdAt: dateTime,
  updatedAt: dateTime
});
export type ShortlistEntry = z.infer<typeof ShortlistEntrySchema>;

export const ApprovalRequestSchema = z.object({ id, tenantId: id, workspaceId: id, userId: id, artifactId: id, type: z.enum(["profile_confirmation", "artifact_approval"]), status: z.enum(["pending", "approved", "rejected"]), requestedAt: dateTime, decidedAt: dateTime.nullable(), reason: boundedText(500).nullable() });
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const AuditEventSchema = z.object({ id, tenantId: id, workspaceId: id, userId: id, runId: id.nullable(), action: boundedText(120), resourceType: boundedText(100), resourceId: id.nullable(), metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).refine((value) => !Object.keys(value).some((key) => /cv|resume|secret|token|password|raw/i.test(key)), "Sensitive audit key"), createdAt: dateTime });
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const EmploymentErrorCodeSchema = z.enum(["PROFILE_NOT_CONFIRMED", "INSUFFICIENT_EVIDENCE", "IDENTITY_AMBIGUOUS", "SOURCE_UNAVAILABLE", "TENANT_SCOPE_VIOLATION", "APPROVAL_REQUIRED", "BUDGET_EXHAUSTED", "DOCUMENT_INVALID", "DOCUMENT_NOT_RETAINED", "RETENTION_EXPIRED", "RUN_NOT_CANCELLABLE", "REQUEST_POLICY_VIOLATION", "RATE_LIMITED", "IDEMPOTENCY_CONFLICT", "VERSION_CONFLICT", "INTEGRITY_FAILED", "SUGGESTION_NOT_APPLICABLE", "AUTHENTICATION_REQUIRED", "IDENTITY_ASSERTION_INVALID", "IDENTITY_PROVIDER_UNAVAILABLE"]);
export type EmploymentErrorCode = z.infer<typeof EmploymentErrorCodeSchema>;
