"use client";

import { Activity, BarChart3, Bookmark, Database, Download, FileText, Globe2, Lightbulb, MapPin, Search, Target, X } from "lucide-react";
import Link from "next/link";
import type { Route } from "next";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BusinessIntelligenceDossier, DossierEvidence } from "@/lib/business-intelligence-dossier-types";
import type { CandidateProfile, GeneratedArtifact, MatchResult, ProductSpec } from "@/lib/guad-employment-contracts";

type Candidate = {
  establishmentId: string;
  siren: string;
  siret: string;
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

type Mode = "prospecting" | "web" | "cv" | "proposal";

type WebPresenceCandidate = Candidate & {
  websiteUrls: string[];
  socialProfiles: Array<{ platform: string; url: string }>;
  sources: string[];
  sourceReferenceDate: string | null;
  freshnessDays: number | null;
  status: "complete" | "site_only" | "social_only" | "missing";
  priorityScore: number;
  priorityBand: "high" | "normal" | "low";
  priorityReasons: string[];
  websiteUrlsCount?: number;
  searchStatus: "confirmed" | "probable" | "not_found" | "not_searched" | "error";
  searchProvider: string | null;
  searchUrl: string | null;
  searchEvidence: Array<{ title: string | null; url: string; status: string }>;
};

type WebPresenceData = {
  generatedAt: string;
  summary: { totalCompanies: number; complete: number; siteOnly: number; socialOnly: number; missing: number; identified: number; coverageRate: number; searched: number; searchConfirmed: number; searchProbable: number; searchNotFound: number; searchErrors: number; notSearched: number };
  results: WebPresenceCandidate[];
};

type WorkspaceData = {
  savedSearches: Array<{ id: string; name: string; query: string; sector: string; commune: string; updatedAt: string }>;
  shortlists: Array<{ id: string; name: string; items: Candidate[]; updatedAt: string }>;
  drafts: Array<{ id: string; type: "cv" | "proposal"; title: string; targetSiren: string | null; content: string; updatedAt: string }>;
  leads: WorkspaceLead[];
  alerts: WorkspaceAlert[];
  metadata?: { persistence?: string; retentionDays?: number };
};

type WorkspaceLead = {
  id: string;
  siren: string;
  companyName: string;
  commune: string;
  sector: string;
  status: "qualifier" | "a_contacter" | "contacte" | "relance" | "opportunite" | "gagne" | "perdu";
  priority: "high" | "normal" | "low";
  notes: string;
  nextActionAt: string | null;
  lastContactedAt: string | null;
  tags: string[];
  updatedAt: string;
};

type LeadScore = {
  score: number;
  band: string;
  confidence: string;
  signals: Array<{ id: string; label: string; detail: string; points: number; kind: string; source: string }>;
  methodology: string;
};

type WorkspaceAlert = {
  id: string;
  name: string;
  query: string;
  sector: string;
  commune: string;
  enabled: boolean;
  frequency: "daily" | "weekly";
  lastRunAt: string | null;
  updatedAt: string;
};

type AlertDigest = {
  generatedAt: string;
  alerts: Array<{ alert: WorkspaceAlert; resultCount: number; results: Candidate[]; interpretation: string; limitations: string[] }>;
};

const leadStatusLabels: Record<WorkspaceLead["status"], string> = {
  qualifier: "À qualifier",
  a_contacter: "À contacter",
  contacte: "Contacté",
  relance: "Relance",
  opportunite: "Opportunité",
  gagne: "Gagné",
  perdu: "Perdu"
};

const leadPriorityLabels: Record<WorkspaceLead["priority"], string> = {
  high: "Haute",
  normal: "Normale",
  low: "Basse"
};

type CompanyInsight = {
  retrievedAt: string;
  statuses?: Array<{ source: string; status: "ok" | "empty" | "unavailable"; detail?: string }>;
  companyProfile?: {
    summary: string;
    activity: { code: string | null; label: string | null };
    services: Array<{ label: string; source: string; confidence: "high" | "medium" | "low" }>;
    signals: Array<{ label: string; detail: string | null; source: string; confidence: "high" | "medium" | "low" }>;
    size: { workforceBand: string | null; workforceYear: number | string | null; companyCategory: string | null; establishmentCount: number; employerEstablishmentCount: number };
    coverage: { observedSources: number; evidenceCount: number };
  };
  bodacc?: { total: number };
  publicContracts?: { total: number; totalAmount: number | null };
  press?: { total: number; cacheStatus?: string };
  recruitment?: { status: "ok" | "empty" | "unavailable"; total: number };
  websites?: { descriptionsCount: number; offeringsCount: number; accessibleSitesCount: number };
  annuaire?: { dirigeants?: Array<unknown>; financials?: Array<unknown>; labels?: string[] };
  patents?: { total: number; grantedCount: number; technologySectionCount: number };
  financialRatios?: { total: number; latestClosingDate: string | null };
  publicGrants?: { total: number; totalAmount: number | null };
  ademeAids?: { total: number; totalAmount: number | null };
  fondsVert?: { total: number; totalAmount: number | null };
  franceRelance?: { total: number; descriptionCount: number };
  trainingOrganizations?: { total: number; qualityCount: number };
  rge?: { total: number; activeCount: number; domains: string[] };
  environmentalCompliance?: { total: number; inspectionCount: number };
  osmPresence?: { total: number; categories: string[]; openingHoursCount: number };
};

type CvMarketProfile = {
  profileId?: string;
  intent?: "employment" | "spontaneous_application" | null;
  role: string | null;
  roleFamily: string | null;
  skills: string[];
  skillItems?: Array<{ id: string; label: string; normalizedLabel: string; confidence: number; status: string; evidence: string[] }>;
  excludedSkills?: string[];
  sectors: string[];
  seniority: string;
  location: string | null;
  keywords: string[];
  evidence: string[];
  unknowns?: string[];
  constraints?: { communes?: string[]; radiusKm?: number | null; workMode?: string[]; contractTypes?: string[]; languages?: string[] };
  privacy: string;
  canonicalId?: string;
  version?: number;
  confirmationStatus?: string;
  confirmedSkillIds?: string[];
};

type CvRecommendation = {
  resultId: string;
  candidate: Candidate;
  opportunityType?: string;
  opportunityStatus?: string;
  abstained?: boolean;
  abstentionReason?: string | null;
  grade: "A" | "B" | "C" | "D";
  overallScore: number;
  scores: { profileFit: number; capabilityRelevance: number; demandSignal: number; evidenceQuality: number; actionability: number; identityConfidence?: number; roleFit?: number; marketOpportunity?: number };
  matchedSkills: string[];
  skillGaps?: string[];
  matchedSectors: string[];
  transferableSkills?: string[];
  retrievalReasons?: string[];
  reasons: string[];
  attentionPoints: string[];
  unknowns?: string[];
  contradictions?: string[];
  observedServices: string[];
  marketSignals: string[];
  evidence?: Array<{ id: string; kind: string; label: string; detail: string; source: string; sourceUrl: string | null; referenceDate: string | null; confidence: string; scope: string }>;
  nextAction: string;
  confidence: string;
  coverage?: { status: string; observedSources: number; evidenceCount: number };
  inferredMissions?: Array<{ label: string; confidence: number; ruleId: string }>;
};

function employmentOpportunityLabel(value: string | undefined) {
  if (value === "confirmed_need") return "Offre active vérifiée";
  if (value === "documented_capability" || value === "spontaneous_target") return "Capacité documentée · approche spontanée";
  if (value === "market_signal") return "Piste exploratoire · signal de marché";
  if (value === "abstention") return "Abstention · preuves insuffisantes";
  return "Exploration · besoin non confirmé";
}

function employmentActivityLabel(value: string | undefined) {
  if (value === "activity_corroborated") return "activité corroborée";
  if (value === "administratively_active") return "activité administrative active";
  if (value === "closure_probable") return "cessation probable";
  return "activité incertaine";
}

function canonicalProfileToStudio(profile: CandidateProfile): CvMarketProfile {
  return {
    profileId: profile.id,
    intent: "employment",
    role: profile.preferences.targetRoles[0] ?? profile.roleHypotheses[0]?.label ?? null,
    roleFamily: profile.roleHypotheses[0]?.label ?? null,
    skills: [...profile.confirmedSkills, ...profile.unconfirmedSkills].map((claim) => claim.label),
    skillItems: [...profile.confirmedSkills, ...profile.unconfirmedSkills].map((claim) => ({ id: claim.id, label: claim.label, normalizedLabel: claim.label.toLowerCase(), confidence: claim.confidence, status: claim.status, evidence: [claim.value] })),
    excludedSkills: profile.excludedSkills.map((claim) => claim.label),
    sectors: profile.preferences.targetSectors,
    seniority: "non précisé",
    location: profile.preferences.communes[0] ?? null,
    keywords: [...profile.confirmedSkills, ...profile.unconfirmedSkills].map((claim) => claim.label),
    evidence: profile.experiences.flatMap((experience) => experience.claims).map((claim) => claim.value).slice(0, 20),
    unknowns: profile.roleHypotheses.length ? [] : ["rôle cible à confirmer"],
    constraints: { communes: profile.preferences.communes, radiusKm: profile.preferences.radiusKm, workMode: profile.preferences.workModes, contractTypes: profile.preferences.contractTypes, languages: profile.languages.map((claim) => claim.value) },
    privacy: "profil structuré; texte CV brut non conservé",
    canonicalId: profile.id,
    version: profile.version,
    confirmationStatus: profile.confirmationStatus,
    confirmedSkillIds: profile.confirmedSkills.map((claim) => claim.id)
  };
}

function canonicalResultToStudio(result: MatchResult): CvRecommendation {
  const candidate: Candidate = { ...result.candidateSnapshot, url: result.candidateSnapshot.url };
  return {
    resultId: result.id,
    candidate,
    opportunityType: result.opportunityType,
    opportunityStatus: result.opportunityStatus,
    abstained: result.abstained,
    abstentionReason: result.abstentionReason,
    grade: result.grade,
    overallScore: result.scores.overall,
    scores: { profileFit: result.scores.compatibility, capabilityRelevance: result.scores.opportunity, demandSignal: result.scores.opportunity, evidenceQuality: result.scores.evidenceConfidence, actionability: result.scores.actionability, identityConfidence: result.scores.identityConfidence, roleFit: result.scores.compatibility, marketOpportunity: result.scores.opportunity },
    matchedSkills: result.matchedSkills,
    skillGaps: result.skillGaps,
    matchedSectors: result.roleMatches,
    transferableSkills: [],
    retrievalReasons: result.retrievalReasons,
    reasons: result.reasons,
    attentionPoints: [...result.unknowns, ...result.contradictions],
    unknowns: result.unknowns,
    contradictions: result.contradictions,
    observedServices: result.evidence.filter((claim) => claim.claimType === "capability" || claim.claimType === "service").map((claim) => claim.value),
    marketSignals: result.signals.map((signal) => signal.label),
    evidence: result.evidence.map((claim) => ({ id: claim.id, kind: claim.claimType, label: claim.value, detail: claim.evidenceFragment, source: claim.sourceType, sourceUrl: claim.sourceUrl, referenceDate: claim.observedAt, confidence: claim.claimConfidence >= 0.8 ? "élevée" : claim.claimConfidence >= 0.6 ? "moyenne" : "faible", scope: claim.scope })),
    nextAction: result.nextAction,
    confidence: result.scores.evidenceConfidence >= 80 ? "élevée" : result.scores.evidenceConfidence >= 60 ? "moyenne" : "faible",
    coverage: { status: result.activityStatus, observedSources: result.evidence.length, evidenceCount: result.evidence.length },
    inferredMissions: result.inferredMissions.map((mission) => ({ label: mission.label, confidence: mission.confidence, ruleId: mission.ruleId }))
  };
}

function buildSecondaryFacts(insight: CompanyInsight) {
  const facts: Array<{ label: string; value: string }> = [];
  const addCount = (label: string, value: number | undefined, suffix = "") => {
    if (value && value > 0) facts.push({ label, value: String(value) + suffix });
  };
  addCount("Dirigeants publics", insight.annuaire?.dirigeants?.length, " mandat(s)");
  addCount("Brevets", insight.patents?.total, " famille(s)");
  addCount("Exercices financiers", insight.financialRatios?.total, insight.financialRatios?.latestClosingDate ? " · dernier " + insight.financialRatios.latestClosingDate : "");
  addCount("Subventions publiques", insight.publicGrants?.total, " convention(s)");
  addCount("Aides ADEME", insight.ademeAids?.total, " dossier(s)");
  addCount("Projets Fonds vert", insight.fondsVert?.total, " projet(s)");
  addCount("Projets France Relance", insight.franceRelance?.total, " projet(s)");
  addCount("Profils de formation", insight.trainingOrganizations?.total, " profil(s)");
  addCount("Qualifications RGE actives", insight.rge?.activeCount);
  addCount("Installations ICPE", insight.environmentalCompliance?.total);
  addCount("Catégories OSM", insight.osmPresence?.categories.length);
  const unavailable = insight.statuses?.filter((source) => source.status === "unavailable").length ?? 0;
  addCount("Sources indisponibles", unavailable);
  return facts;
}

function csvCell(value: string | number | null | undefined) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function downloadText(filename: string, content: string, type = "text/plain;charset=utf-8") {
  downloadBlob(filename, new Blob([content], { type }));
}

function responseFileName(response: Response, fallback: string) {
  const disposition = response.headers.get("content-disposition") ?? "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { /* use the bounded fallback */ }
  }
  return disposition.match(/filename="([^"]+)"/i)?.[1] ?? fallback;
}

function responseMessage(payload: unknown, fallback: string) {
  if (!payload || typeof payload !== "object") return fallback;
  const error = (payload as { error?: unknown }).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && typeof (error as { message?: unknown }).message === "string") return (error as { message: string }).message;
  return fallback;
}

type ArtifactBlock = { kind: "title" | "heading" | "paragraph"; text: string } | { kind: "list"; items: string[] };

function artifactBlocks(content: string): ArtifactBlock[] {
  const blocks: ArtifactBlock[] = [];
  let list: string[] = [];
  const flushList = () => {
    if (list.length) blocks.push({ kind: "list", items: list });
    list = [];
  };
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) { flushList(); continue; }
    if (line.startsWith("- ")) { list.push(line.slice(2).trim()); continue; }
    flushList();
    if (line.startsWith("## ")) blocks.push({ kind: "heading", text: line.slice(3).trim() });
    else if (line.startsWith("# ")) blocks.push({ kind: "title", text: line.slice(2).trim() });
    else blocks.push({ kind: "paragraph", text: line });
  }
  flushList();
  return blocks;
}

function ArtifactContent({ content, label }: { content: string; label: string }) {
  return <div className="employment-artifact-preview" role="region" aria-label={`Aperçu du ${label.toLocaleLowerCase("fr")}`} tabIndex={0}>{artifactBlocks(content).map((block, index) => block.kind === "title"
    ? <h4 key={`${block.kind}-${index}`}>{block.text}</h4>
    : block.kind === "heading"
      ? <h5 key={`${block.kind}-${index}`}>{block.text}</h5>
      : block.kind === "list"
        ? <ul key={`${block.kind}-${index}`}>{block.items.map((item, itemIndex) => <li key={`${item}-${itemIndex}`}>{item}</li>)}</ul>
        : <p key={`${block.kind}-${index}`}>{block.text}</p>)}</div>;
}

function dossierDate(value: string | null | undefined) {
  if (!value) return "date non renseignée";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(parsed);
}

function dossierConfidence(value: DossierEvidence["confidence"]) {
  return value === "high" ? "élevée" : value === "medium" ? "moyenne" : "faible";
}

function dossierMarkdown(dossier: BusinessIntelligenceDossier) {
  const lines = [
    `# Dossier BI · SIREN ${dossier.siren}`,
    "",
    `Récupéré le ${dossierDate(dossier.retrievedAt)}.`,
    "",
    "## Synthèse",
    "",
    dossier.summary,
    "",
    `Description : ${dossier.description.evidence} Source ${dossier.description.source}, confiance ${dossier.description.confidence}, référence ${dossierDate(dossier.description.referenceDate)}.`,
    "",
    "## Faits saillants",
    "",
    ...dossier.highlights.map((item) => `- ${item.label} : ${item.value} — ${item.source} · confiance ${dossierConfidence(item.confidence)} · ${dossierDate(item.referenceDate)}`),
    ""
  ];
  if (dossier.leadScore) {
    lines.push(
      "## Priorité commerciale",
      "",
      `Score : ${dossier.leadScore.score}/100 · ${dossier.leadScore.band} · confiance ${dossier.leadScore.confidence}.`,
      dossier.leadScore.methodology,
      ...dossier.leadScore.signals.map((signal) => `- ${signal.points > 0 ? "+" : ""}${signal.points} · ${signal.label} : ${signal.detail} — ${signal.source} · ${dossierDate(signal.referenceDate)}`),
      ""
    );
  }
  for (const section of dossier.sections) {
    lines.push(`## ${section.title}`, "", section.intro, "", ...section.evidence.map((item) => `- ${item.label} : ${item.value} — ${item.source} · confiance ${dossierConfidence(item.confidence)} · ${dossierDate(item.referenceDate)}${item.scope ? ` · ${item.scope}` : ""}`), "");
  }
  if (dossier.governance.edges.length) {
    lines.push("## Mandats légaux publiés", "", ...dossier.governance.edges.map((edge) => `- ${edge.from} → ${edge.to} : ${edge.role} — ${edge.source} · ${dossierDate(edge.referenceDate)}`), "", dossier.governance.note, "");
  }
  if (dossier.press.length) {
    lines.push("## Mentions média", "", ...dossier.press.map((mention) => `- ${mention.title} — ${mention.source}${mention.publishedAt ? ` · ${dossierDate(mention.publishedAt)}` : ""} · ${mention.url}`), "");
  }
  if (dossier.timeline.length) {
    lines.push("## Chronologie publique", "", ...dossier.timeline.map((event) => `- ${dossierDate(event.date)} · ${event.label}${event.detail ? ` — ${event.detail}` : ""} · ${event.source}`), "");
  }
  lines.push("## Limites", "", ...dossier.limits.map((limit) => `- ${limit}`), "");
  lines.push("## Couverture des sources", "", ...dossier.coverage.sources.map((source) => `- ${source.source} : ${source.status}${source.detail ? ` — ${source.detail}` : ""}`));
  return lines.join("\n");
}

function DossierEvidenceRow({ item }: { item: DossierEvidence }) {
  return <article className="dossier-evidence" data-kind={item.kind}>
    <div className="dossier-evidence-main"><strong>{item.label}</strong><span>{item.value}</span></div>
    <div className="dossier-evidence-meta"><span>{item.source}</span><span>Confiance {dossierConfidence(item.confidence)}</span><span>{dossierDate(item.referenceDate)}</span>{item.scope ? <span>{item.scope}</span> : null}{item.sourceUrl ? <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">Source ↗</a> : null}</div>
  </article>;
}

function EmploymentArtifactCard({ versions, selectedId, loading, targetSiren, onSelect, onRollback, onDecision, onSave }: {
  versions: GeneratedArtifact[];
  selectedId?: string;
  loading: boolean;
  targetSiren: string | null;
  onSelect: (lineageId: string, artifactId: string) => void;
  onRollback: (artifact: GeneratedArtifact) => void;
  onDecision: (artifact: GeneratedArtifact, status: "approved" | "rejected") => void;
  onSave: (artifact: GeneratedArtifact, targetSiren: string | null) => void;
}) {
  const latest = versions.at(-1)!;
  const artifact = versions.find((item) => item.id === selectedId) ?? latest;
  const label = artifact.type === "tailored_cv" ? "Brouillon de ciblage interne" : artifact.type === "outreach_draft" ? "Message" : "Plan 7 jours";
  return <article className="employment-artifact-card" data-artifact-type={artifact.type}>
    <div className="studio-aside-heading"><div><span className="detail-eyebrow">{label}</span><h3>Version {artifact.version}</h3></div><span className="badge" data-status={artifact.approvalStatus}>{artifact.approvalStatus === "approved" ? "Approuvé" : artifact.approvalStatus === "rejected" ? "Rejeté" : "Brouillon"}</span></div>
    <label className="employment-version-picker"><span className="label">Version affichée</span><select className="input" value={artifact.id} onChange={(event) => onSelect(artifact.lineageId, event.target.value)}>{versions.map((version) => <option key={version.id} value={version.id}>Version {version.version}{version.rollbackOfArtifactId ? " · rollback" : ""}{version.id === latest.id ? " · actuelle" : ""}</option>)}</select></label>
    <ArtifactContent content={artifact.content} label={label} />
    <div className="candidate-actions"><button className="button" type="button" onClick={() => downloadText(`guad-${artifact.type}-v${artifact.version}.txt`, artifact.content)}><Download size={15} aria-hidden="true" /> Télécharger le brouillon</button><button className="button" type="button" onClick={() => onSave(artifact, targetSiren)}><Bookmark size={15} aria-hidden="true" /> Enregistrer</button><button className="button" type="button" disabled={loading || artifact.approvalStatus === "approved"} onClick={() => onDecision(artifact, "approved")}>Approuver</button><button className="button" type="button" disabled={loading || artifact.approvalStatus === "rejected"} onClick={() => onDecision(artifact, "rejected")}>Rejeter</button>{artifact.id !== latest.id ? <button className="button" type="button" disabled={loading} onClick={() => onRollback(artifact)}>Restaurer cette version</button> : null}</div>
    <details className="employment-artifact-details"><summary>Comparer avec la version précédente</summary><pre className="employment-artifact-diff">{artifact.generatedDiff}</pre></details>
    <details className="employment-artifact-details"><summary>Inspecter la traçabilité ({artifact.sentenceClaims.length} segments)</summary><ul className="employment-claim-map">{artifact.sentenceClaims.map((sentence) => <li key={sentence.id}><span className="badge">{sentence.classification.replaceAll("_", " ")}</span><span>{sentence.text}</span><small>{sentence.candidateClaimIds.length} claim(s) candidat · {sentence.companyClaimIds.length} claim(s) entreprise</small></li>)}</ul></details>
    <p className="small muted">Claims autorisés : {artifact.allowedClaimIds.length} · profil v{artifact.sourceProfileVersion} · modèle {artifact.modelIdentifier} · envoi externe désactivé.</p>
  </article>;
}

export function StudioTools() {
  const idempotencyKeys = useRef(new Map<string, string>());
  const [mode, setMode] = useState<Mode>("prospecting");
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("");
  const [commune, setCommune] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate[]>([]);
  const [sectors, setSectors] = useState<string[]>([]);
  const [communes, setCommunes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [cvName, setCvName] = useState("");
  const [cvRole, setCvRole] = useState("");
  const [cvSummary, setCvSummary] = useState("");
  const [cvSkills, setCvSkills] = useState("");
  const [cvExperience, setCvExperience] = useState("");
  const [cvProfileExperiences, setCvProfileExperiences] = useState("");
  const [cvProfileLanguages, setCvProfileLanguages] = useState("");
  const [cvOutput, setCvOutput] = useState("");
  const [cvSourceText, setCvSourceText] = useState("");
  const [cvFileName, setCvFileName] = useState("");
  const [cvFile, setCvFile] = useState<File | null>(null);
  const [cvMarketRunId, setCvMarketRunId] = useState<string | null>(null);
  const [employmentProfileId, setEmploymentProfileId] = useState<string | null>(null);
  const [, setEmploymentSpecId] = useState<string | null>(null);
  const [employmentTaxonomy, setEmploymentTaxonomy] = useState<ProductSpec["targetRoles"]>([]);
  const [employmentArtifacts, setEmploymentArtifacts] = useState<GeneratedArtifact[]>([]);
  const [employmentArtifactResultId, setEmploymentArtifactResultId] = useState<string | null>(null);
  const [employmentArtifactVersions, setEmploymentArtifactVersions] = useState<Record<string, string>>({});
  const [employmentArtifactLoading, setEmploymentArtifactLoading] = useState(false);
  const [employmentArtifactError, setEmploymentArtifactError] = useState<string | null>(null);
  const [employmentPrivacyLoading, setEmploymentPrivacyLoading] = useState(false);
  const [employmentPrivacyStatus, setEmploymentPrivacyStatus] = useState<string | null>(null);
  const [retainCvSource, setRetainCvSource] = useState(false);
  const [employmentSourceRetained, setEmploymentSourceRetained] = useState(false);
  const [cvMarketProfile, setCvMarketProfile] = useState<CvMarketProfile | null>(null);
  const [cvProfileAttested, setCvProfileAttested] = useState(false);
  const [cvRecommendations, setCvRecommendations] = useState<CvRecommendation[]>([]);
  const [cvIntent, setCvIntent] = useState<"employment" | "spontaneous_application">("employment");
  const [cvRecommendationSector, setCvRecommendationSector] = useState("");
  const [cvRecommendationCommune, setCvRecommendationCommune] = useState("");
  const [cvRecommendationLoading, setCvRecommendationLoading] = useState(false);
  const [cvRecommendationError, setCvRecommendationError] = useState<string | null>(null);
  const [cvExpandedRecommendation, setCvExpandedRecommendation] = useState<string | null>(null);
  const [employmentShortlist, setEmploymentShortlist] = useState<Record<string, "saved" | "rejected">>({});
  const [proposalTitle, setProposalTitle] = useState("");
  const [proposalObjective, setProposalObjective] = useState("");
  const [proposalServices, setProposalServices] = useState("");
  const [proposalDeliverables, setProposalDeliverables] = useState("");
  const [proposalBudget, setProposalBudget] = useState("");
  const [proposalTiming, setProposalTiming] = useState("");
  const [proposalOutput, setProposalOutput] = useState("");
  const [focusedCandidate, setFocusedCandidate] = useState<Candidate | null>(null);
  const [focusedInsight, setFocusedInsight] = useState<CompanyInsight | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const [insightError, setInsightError] = useState<string | null>(null);
  const [focusedDossier, setFocusedDossier] = useState<BusinessIntelligenceDossier | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [dossierError, setDossierError] = useState<string | null>(null);
  const [cvTarget, setCvTarget] = useState<Candidate | null>(null);
  const [proposalTarget, setProposalTarget] = useState<Candidate | null>(null);
  const [savedSearches, setSavedSearches] = useState<WorkspaceData["savedSearches"]>([]);
  const [savedShortlists, setSavedShortlists] = useState<WorkspaceData["shortlists"]>([]);
  const [leads, setLeads] = useState<WorkspaceLead[]>([]);
  const [alerts, setAlerts] = useState<WorkspaceAlert[]>([]);
  const [alertDigest, setAlertDigest] = useState<AlertDigest | null>(null);
  const [alertsLoading, setAlertsLoading] = useState(false);
  const [focusedLeadScore, setFocusedLeadScore] = useState<LeadScore | null>(null);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [workspaceStatus, setWorkspaceStatus] = useState<string | null>(null);
  const [webPresence, setWebPresence] = useState<WebPresenceData | null>(null);
  const [webPresenceLoading, setWebPresenceLoading] = useState(false);
  const [webPresenceError, setWebPresenceError] = useState<string | null>(null);
  const [webPresenceStatus, setWebPresenceStatus] = useState<"missing" | "incomplete" | "all">("missing");
  const [webPresenceSector, setWebPresenceSector] = useState("");
  const [webPresenceCommune, setWebPresenceCommune] = useState("");

  const employmentArtifactGroups = useMemo(() => {
    const groups = new Map<string, GeneratedArtifact[]>();
    for (const artifact of employmentArtifacts) groups.set(artifact.lineageId, [...(groups.get(artifact.lineageId) ?? []), artifact]);
    const order: Record<GeneratedArtifact["type"], number> = { tailored_cv: 0, outreach_draft: 1, seven_day_plan: 2 };
    return [...groups.values()].map((versions) => versions.sort((a, b) => a.version - b.version)).sort((a, b) => order[a[0].type] - order[b[0].type]);
  }, [employmentArtifacts]);

  const employmentSkillTaxonomy = useMemo(() => {
    const mappings = employmentTaxonomy.flatMap((profile) => profile.skillMappings);
    return [...new Map(mappings.map((mapping) => [mapping.input.toLocaleLowerCase("fr"), mapping])).values()];
  }, [employmentTaxonomy]);

  function operationKey(scope: string) {
    const existing = idempotencyKeys.current.get(scope);
    if (existing) return existing;
    const key = `${scope}-${crypto.randomUUID()}`.slice(0, 180);
    idempotencyKeys.current.set(scope, key);
    return key;
  }

  function releaseOperationKey(scope: string) {
    idempotencyKeys.current.delete(scope);
  }

  useEffect(() => {
    fetch("/api/prospecting/options")
      .then((response) => response.ok ? response.json() as Promise<{ sectors: string[]; communes: string[] }> : Promise.reject(new Error("Options indisponibles")))
      .then((data) => { setSectors(data.sectors); setCommunes(data.communes); })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/workspace", { signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<WorkspaceData> : Promise.reject(new Error("Espace de travail indisponible")))
      .then((data) => {
        setSavedSearches(data.savedSearches ?? []);
        setSavedShortlists(data.shortlists ?? []);
        setLeads(data.leads ?? []);
        setAlerts(data.alerts ?? []);
        const latest = data.shortlists?.[0]?.items ?? [];
        if (latest.length) setSelected(latest);
      })
      .catch((error) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) setWorkspaceStatus("Espace de travail temporairement indisponible");
      })
      .finally(() => {
        if (!controller.signal.aborted) setWorkspaceLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (mode !== "prospecting") return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setRequestError(null);
      try {
        const params = new URLSearchParams({ q: query, sector, commune, limit: "60" });
        const response = await fetch(`/api/prospecting?${params.toString()}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Recherche territoriale indisponible");
        const data = await response.json() as { results: Candidate[] };
        setCandidates(data.results);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) setRequestError(error instanceof Error ? error.message : "Erreur de recherche");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [commune, mode, query, sector]);

  useEffect(() => {
    if (mode !== "web") return;
    const controller = new AbortController();
    const params = new URLSearchParams({ status: webPresenceStatus, limit: "80" });
    if (webPresenceSector) params.set("sector", webPresenceSector);
    if (webPresenceCommune) params.set("commune", webPresenceCommune);
    void (async () => {
      setWebPresenceLoading(true);
      setWebPresenceError(null);
      try {
        const response = await fetch(`/api/prospecting/web-presence?${params.toString()}`, { signal: controller.signal });
        if (!response.ok) throw new Error("File de présence web indisponible");
        const data = await response.json() as WebPresenceData;
        if (!controller.signal.aborted) setWebPresence(data);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setWebPresenceError(error instanceof Error ? error.message : "File de présence web indisponible");
        }
      } finally {
        if (!controller.signal.aborted) setWebPresenceLoading(false);
      }
    })();
    return () => controller.abort();
  }, [mode, webPresenceCommune, webPresenceSector, webPresenceStatus]);

  const selectedSirens = useMemo(() => new Set(selected.map((item) => item.siren)), [selected]);
  const secondaryFacts = focusedInsight ? buildSecondaryFacts(focusedInsight) : [];

  function toggleCandidate(candidate: Candidate) {
    setSelected((current) => selectedSirens.has(candidate.siren)
      ? current.filter((item) => item.siren !== candidate.siren)
      : current.length >= 50 ? current : [...current, candidate]);
  }

  async function addToPipeline(candidate: Candidate) {
    const response = await fetch("/api/workspace/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ siren: candidate.siren, companyName: candidate.name, commune: candidate.commune, sector: candidate.sector, status: "qualifier", priority: "normal", tags: [] })
    });
    if (!response.ok) {
      setWorkspaceStatus("Impossible d’ajouter ce prospect au pipeline");
      return;
    }
    const data = await response.json() as { lead?: WorkspaceLead };
    if (data.lead) setLeads((current) => [data.lead!, ...current.filter((lead) => lead.siren !== data.lead?.siren)]);
    setWorkspaceStatus("Prospect ajouté au pipeline");
  }

  async function updateLeadStatus(lead: WorkspaceLead, status: WorkspaceLead["status"]) {
    const response = await fetch(`/api/workspace/leads/${lead.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    if (!response.ok) return;
    const data = await response.json() as { lead?: WorkspaceLead };
    if (data.lead) setLeads((current) => current.map((item) => item.id === data.lead?.id ? data.lead! : item));
  }

  async function updateLead(lead: WorkspaceLead, input: Partial<Pick<WorkspaceLead, "priority" | "nextActionAt">>) {
    const response = await fetch(`/api/workspace/leads/${lead.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    if (!response.ok) return;
    const data = await response.json() as { lead?: WorkspaceLead };
    if (data.lead) setLeads((current) => current.map((item) => item.id === data.lead?.id ? data.lead! : item));
  }

  function exportShortlist() {
    const header = ["siren", "siret", "nom", "raison_sociale", "commune", "secteur", "naf", "adresse", "effectif", "siege", "url"];
    const rows = selected.map((item) => [item.siren, item.siret, item.name, item.legalName, item.commune, item.sector, item.nafCode, item.address, item.workforceBand, item.isHeadOffice ? "oui" : "non", `${window.location.origin}${item.url}`]);
    downloadText("guadeloupe-prospection.csv", [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n"), "text/csv;charset=utf-8");
  }

  function exportPipeline() {
    const header = ["siren", "entreprise", "commune", "secteur", "statut", "priorite", "prochaine_action", "dernier_contact", "notes", "fiche"];
    const rows = leads.map((lead) => [lead.siren, lead.companyName, lead.commune, lead.sector, leadStatusLabels[lead.status], leadPriorityLabels[lead.priority], lead.nextActionAt, lead.lastContactedAt, lead.notes, `${window.location.origin}/api/companies/${lead.siren}/intelligence`]);
    downloadText("pipeline-prospection-guadeloupe.csv", [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n"), "text/csv;charset=utf-8");
  }

  async function saveSearch() {
    const name = [query.trim(), sector, commune].filter(Boolean).join(" · ") || "Exploration Guadeloupe";
    const response = await fetch("/api/workspace/saved-searches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, query, sector, commune })
    });
    if (!response.ok) {
      setWorkspaceStatus("Impossible d’enregistrer cette recherche");
      return;
    }
    const data = await response.json() as { savedSearch?: WorkspaceData["savedSearches"][number] };
    if (data.savedSearch) setSavedSearches((current) => [data.savedSearch!, ...current.filter((item) => item.id !== data.savedSearch?.id)].slice(0, 30));
    setWorkspaceStatus("Recherche enregistrée dans votre espace");
  }

  async function createAlert() {
    const name = [query.trim(), sector, commune].filter(Boolean).join(" · ") || "Nouveaux prospects Guadeloupe";
    const response = await fetch("/api/workspace/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, query, sector, commune, frequency: "daily", enabled: true })
    });
    if (!response.ok) {
      setWorkspaceStatus("Impossible de créer cette alerte");
      return;
    }
    const data = await response.json() as { alert?: WorkspaceAlert };
    if (data.alert) setAlerts((current) => [data.alert!, ...current.filter((item) => item.id !== data.alert?.id)].slice(0, 30));
    setWorkspaceStatus("Alerte créée dans votre espace");
  }

  async function toggleAlert(alert: WorkspaceAlert) {
    const response = await fetch(`/api/workspace/alerts/${alert.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !alert.enabled })
    });
    if (!response.ok) return;
    const data = await response.json() as { alert?: WorkspaceAlert };
    if (data.alert) setAlerts((current) => current.map((item) => item.id === data.alert?.id ? data.alert! : item));
  }

  async function runAlerts() {
    if (!alerts.length) return;
    setAlertsLoading(true);
    try {
      const response = await fetch("/api/workspace/alerts/digest");
      if (!response.ok) throw new Error("Digest indisponible");
      const data = await response.json() as AlertDigest;
      setAlertDigest(data);
      setWorkspaceStatus("Digest des alertes actualisé");
    } catch {
      setWorkspaceStatus("Impossible d’actualiser les alertes");
    } finally {
      setAlertsLoading(false);
    }
  }

  async function saveShortlist() {
    if (!selected.length) return;
    const response = await fetch("/api/workspace/shortlists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `Shortlist · ${new Date().toLocaleDateString("fr-FR")}`,
        items: selected
      })
    });
    if (!response.ok) {
      setWorkspaceStatus("Impossible d’enregistrer cette shortlist");
      return;
    }
    const data = await response.json() as { shortlist?: WorkspaceData["shortlists"][number] };
    if (data.shortlist) setSavedShortlists((current) => [data.shortlist!, ...current.filter((item) => item.id !== data.shortlist?.id)].slice(0, 30));
    setWorkspaceStatus("Shortlist enregistrée dans votre espace");
  }

  async function saveDraft(type: "cv" | "proposal", content: string, title: string, targetSiren: string | null) {
    if (!content.trim()) return;
    const response = await fetch("/api/workspace/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, title: title.trim() || (type === "cv" ? "CV ciblé" : "Proposition commerciale"), targetSiren, content })
    });
    setWorkspaceStatus(response.ok ? "Brouillon enregistré dans votre espace" : "Impossible d’enregistrer ce brouillon");
  }

  async function clearWorkspace() {
    if (!window.confirm("Supprimer les recherches, shortlists et brouillons de cet espace ?")) return;
    const response = await fetch("/api/workspace", { method: "DELETE" });
    if (!response.ok) {
      setWorkspaceStatus("Impossible de supprimer l’espace");
      return;
    }
    setSavedSearches([]);
    setSavedShortlists([]);
    setLeads([]);
    setAlerts([]);
    setAlertDigest(null);
    setSelected([]);
    setWorkspaceStatus("Espace de travail supprimé");
  }

  function restoreSearch(search: WorkspaceData["savedSearches"][number]) {
    setQuery(search.query);
    setSector(search.sector);
    setCommune(search.commune);
    setMode("prospecting");
    setWorkspaceStatus(`Recherche restaurée : ${search.name}`);
  }

  async function inspectCandidate(candidate: Candidate) {
    setFocusedCandidate(candidate);
    window.setTimeout(() => document.querySelector(".studio-insight")?.scrollIntoView({ block: "start", behavior: "auto" }), 0);
    setFocusedInsight(null);
    setFocusedLeadScore(null);
    setInsightError(null);
    setFocusedDossier(null);
    setDossierError(null);
    setInsightLoading(true);
    try {
      const [response, scoreResponse] = await Promise.all([
        fetch(`/api/companies/${candidate.siren}/intelligence`),
        fetch(`/api/companies/${candidate.siren}/lead-score`)
      ]);
      if (!response.ok) throw new Error("Profil BI indisponible");
      setFocusedInsight(await response.json() as CompanyInsight);
      if (scoreResponse.ok) {
        const scoreData = await scoreResponse.json() as { leadScore?: LeadScore };
        setFocusedLeadScore(scoreData.leadScore ?? null);
      }
    } catch (error) {
      setInsightError(error instanceof Error ? error.message : "Profil BI indisponible");
    } finally {
      setInsightLoading(false);
    }
  }

  async function loadDossier() {
    if (!focusedCandidate) return;
    setDossierLoading(true);
    setDossierError(null);
    try {
      const response = await fetch(`/api/companies/${focusedCandidate.siren}/dossier`);
      if (!response.ok) throw new Error("Dossier BI indisponible");
      setFocusedDossier(await response.json() as BusinessIntelligenceDossier);
    } catch (error) {
      setDossierError(error instanceof Error ? error.message : "Dossier BI indisponible");
    } finally {
      setDossierLoading(false);
    }
  }

  function targetCv(candidate: Candidate) {
    setCvTarget(candidate);
    setMode("cv");
  }

  async function loadCvFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/\.(txt|md|rtf|pdf|docx)$/i.test(file.name)) {
      setCvRecommendationError("Format non supporté. Importez un PDF, DOCX, TXT, MD ou RTF.");
      return;
    }
    setCvFile(file);
    setCvFileName(file.name);
    if (/\.(txt|md|rtf)$/i.test(file.name)) setCvSourceText((await file.text()).slice(0, 50_000));
    setCvRecommendationError(null);
  }

  async function runCvRecommendations() {
    if (!cvFile && cvSourceText.trim().length < 40) {
      setCvRecommendationError("Ajoutez au moins quelques lignes de CV pour construire un profil exploitable.");
      return;
    }
    setCvRecommendationLoading(true);
    setCvRecommendationError(null);
    setCvRecommendations([]);
    setEmploymentArtifacts([]);
    setEmploymentArtifactError(null);
    setCvMarketProfile(null);
    setCvProfileAttested(false);
    setEmploymentTaxonomy([]);
    setEmploymentShortlist({});
    setEmploymentArtifactResultId(null);
    try {
      const scope = "employment-profile-import";
      const formData = new FormData();
      if (cvFile) formData.append("file", cvFile);
      else formData.append("text", cvSourceText);
      formData.append("retainDocument", String(retainCvSource));
      const response = await fetch("/api/v2/employment/profiles/import", { method: "POST", headers: { "Idempotency-Key": operationKey(scope) }, body: formData });
      const data = await response.json() as { error?: unknown; profile?: CandidateProfile; document?: { retained?: boolean } };
      if (!response.ok || !data.profile) throw new Error(responseMessage(data, "Profil indisponible"));
      releaseOperationKey(scope);
      const studioProfile = canonicalProfileToStudio(data.profile);
      setEmploymentProfileId(data.profile.id);
      setEmploymentSourceRetained(data.document?.retained === true || data.profile.consent.persistence);
      setCvMarketRunId(null);
      setCvMarketProfile(studioProfile);
      setCvRecommendations([]);
      if (studioProfile.role) setCvRole(studioProfile.role);
      if (studioProfile.skills.length) setCvSkills(studioProfile.skills.join("\n"));
      setCvProfileExperiences(studioProfile.evidence.join("\n"));
      setCvProfileLanguages(studioProfile.constraints?.languages?.join("\n") ?? "");
    } catch (error) {
      setCvRecommendationError(error instanceof Error ? error.message : "Recommandations indisponibles");
    } finally {
      setCvRecommendationLoading(false);
    }
  }

  async function confirmCvRecommendations() {
    if (!employmentProfileId) return;
    if (!cvProfileAttested) {
      setCvRecommendationError("Confirmez explicitement les compétences, expériences, langues et préférences affichées avant le matching.");
      return;
    }
    setCvRecommendationLoading(true);
    setCvRecommendationError(null);
    try {
      const correctionSkills = cvSkills.split(/[;,\n]/).map((value) => value.trim()).filter(Boolean).slice(0, 50);
      const patchScope = `employment-profile-patch-${employmentProfileId}`;
      const confirmScope = `employment-profile-confirm-${employmentProfileId}`;
      const runScope = `employment-run-${employmentProfileId}`;
      const patchResponse = await fetch(`/api/v2/employment/profiles/${employmentProfileId}`, { method: "PATCH", headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(patchScope) }, body: JSON.stringify({ confirmedSkillIds: cvMarketProfile?.skillItems?.filter((item) => correctionSkills.includes(item.label)).map((item) => item.id) ?? [], confirmedSkills: correctionSkills, experienceClaims: cvProfileExperiences.split("\n").map((item) => item.trim()).filter(Boolean), languages: cvProfileLanguages.split(/[;,\n]/).map((item) => item.trim()).filter(Boolean), targetRoles: [cvRole.trim()].filter(Boolean), communes: [cvRecommendationCommune].filter(Boolean), targetSectors: [cvRecommendationSector].filter(Boolean) }) });
      if (!patchResponse.ok) throw new Error("Corrigez le profil avant de lancer le matching");
      const confirmResponse = await fetch(`/api/v2/employment/profiles/${employmentProfileId}/confirm`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(confirmScope) }, body: JSON.stringify({ scenario: cvIntent, targetRoles: [cvRole.trim()].filter(Boolean), communes: [cvRecommendationCommune].filter(Boolean) }) });
      const confirmed = await confirmResponse.json() as { error?: unknown; profile?: CandidateProfile; spec?: ProductSpec; productSpec?: ProductSpec };
      const spec = confirmed.spec ?? confirmed.productSpec;
      if (!confirmResponse.ok || !confirmed.profile || !spec) throw new Error(responseMessage(confirmed, "Confirmation impossible"));
      setEmploymentSpecId(spec.id);
      setEmploymentTaxonomy(spec.targetRoles);
      setCvMarketProfile(canonicalProfileToStudio(confirmed.profile));
      const response = await fetch("/api/v2/employment/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(runScope) },
        body: JSON.stringify({ productSpecId: spec.id })
      });
      const data = await response.json() as { error?: unknown; run?: { id: string }; results?: MatchResult[] };
      if (!response.ok) throw new Error(responseMessage(data, "Classement indisponible"));
      releaseOperationKey(patchScope);
      releaseOperationKey(confirmScope);
      releaseOperationKey(runScope);
      setCvMarketRunId(data.run?.id ?? null);
      const recommendations = (data.results ?? []).map(canonicalResultToStudio);
      setCvRecommendations(recommendations);
      setEmploymentArtifactResultId(recommendations[0]?.resultId ?? null);
    } catch (error) {
      setCvRecommendationError(error instanceof Error ? error.message : "Classement indisponible");
    } finally {
      setCvRecommendationLoading(false);
    }
  }

  async function saveCvProfileCorrections() {
    if (!employmentProfileId || !cvMarketProfile) return;
    setCvRecommendationLoading(true);
    setCvRecommendationError(null);
    try {
      const scope = `employment-profile-patch-${employmentProfileId}`;
      const skills = cvSkills.split(/[;,\n]/).map((value) => value.trim()).filter(Boolean).slice(0, 50);
      const selectedIds = cvMarketProfile.skillItems?.filter((item) => skills.includes(item.label)).map((item) => item.id) ?? [];
      const response = await fetch(`/api/v2/employment/profiles/${employmentProfileId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(scope) },
        body: JSON.stringify({ confirmedSkillIds: selectedIds, confirmedSkills: skills, experienceClaims: cvProfileExperiences.split("\n").map((item) => item.trim()).filter(Boolean), languages: cvProfileLanguages.split(/[;,\n]/).map((item) => item.trim()).filter(Boolean), targetRoles: [cvRole.trim()].filter(Boolean), targetSectors: [cvRecommendationSector].filter(Boolean), communes: [cvRecommendationCommune].filter(Boolean) })
      });
      const data = await response.json() as { error?: unknown; profile?: CandidateProfile };
      if (!response.ok || !data.profile) throw new Error(responseMessage(data, "Correction impossible"));
      releaseOperationKey(scope);
      setCvMarketProfile(canonicalProfileToStudio(data.profile));
      setCvProfileExperiences(data.profile.experiences.flatMap((experience) => experience.claims).map((claim) => claim.value).join("\n"));
      setCvProfileLanguages(data.profile.languages.map((claim) => claim.value).join("\n"));
    } catch (error) {
      setCvRecommendationError(error instanceof Error ? error.message : "Correction impossible");
    } finally {
      setCvRecommendationLoading(false);
    }
  }

  async function exportEmploymentProfile() {
    if (!employmentProfileId) return;
    setEmploymentPrivacyLoading(true);
    setEmploymentPrivacyStatus(null);
    try {
      const response = await fetch(`/api/v2/employment/export/${employmentProfileId}`);
      const data = await response.json() as { error?: unknown };
      if (!response.ok) throw new Error(responseMessage(data, "Export privé indisponible"));
      downloadText(`guad-employment-export-${employmentProfileId}.json`, JSON.stringify(data, null, 2), "application/json;charset=utf-8");
      setEmploymentPrivacyStatus("Export privé téléchargé");
    } catch (error) {
      setEmploymentPrivacyStatus(error instanceof Error ? error.message : "Export privé indisponible");
    } finally {
      setEmploymentPrivacyLoading(false);
    }
  }

  async function downloadEmploymentSourceDocument() {
    if (!employmentProfileId || !employmentSourceRetained) return;
    setEmploymentPrivacyLoading(true);
    setEmploymentPrivacyStatus(null);
    try {
      const response = await fetch(`/api/v2/employment/profiles/${employmentProfileId}/document`);
      if (!response.ok) {
        const data = await response.json() as { error?: unknown };
        throw new Error(responseMessage(data, "Document source indisponible"));
      }
      downloadBlob(responseFileName(response, "cv-source"), await response.blob());
      setEmploymentPrivacyStatus("Document CV source téléchargé");
    } catch (error) {
      setEmploymentPrivacyStatus(error instanceof Error ? error.message : "Document source indisponible");
    } finally {
      setEmploymentPrivacyLoading(false);
    }
  }

  async function deleteEmploymentProfile() {
    if (!employmentProfileId || !window.confirm("Supprimer définitivement ce profil CV, ses matchings, ses preuves privées, ses shortlists et tous ses brouillons ?")) return;
    setEmploymentPrivacyLoading(true);
    setEmploymentPrivacyStatus(null);
    const profileId = employmentProfileId;
    const scope = `employment-delete-${profileId}`;
    try {
      const response = await fetch(`/api/v2/employment/profiles/${profileId}`, { method: "DELETE", headers: { "Idempotency-Key": operationKey(scope) } });
      const data = await response.json() as { error?: unknown };
      if (!response.ok) throw new Error(responseMessage(data, "Suppression impossible"));
      idempotencyKeys.current.clear();
      setEmploymentProfileId(null);
      setEmploymentSpecId(null);
      setEmploymentTaxonomy([]);
      setEmploymentArtifacts([]);
      setEmploymentArtifactResultId(null);
      setEmploymentArtifactVersions({});
      setEmploymentArtifactError(null);
      setEmploymentShortlist({});
      setCvMarketRunId(null);
      setCvMarketProfile(null);
      setCvRecommendations([]);
      setCvProfileAttested(false);
      setCvExpandedRecommendation(null);
      setCvFile(null);
      setCvFileName("");
      setCvSourceText("");
      setRetainCvSource(false);
      setEmploymentSourceRetained(false);
      setCvRole("");
      setCvSkills("");
      setCvProfileExperiences("");
      setCvProfileLanguages("");
      setCvSummary("");
      setCvExperience("");
      setCvOutput("");
      setEmploymentPrivacyStatus("Données Employment supprimées");
    } catch (error) {
      setEmploymentPrivacyStatus(error instanceof Error ? error.message : "Suppression impossible");
    } finally {
      setEmploymentPrivacyLoading(false);
    }
  }

  async function sendCvFeedback(recommendation: CvRecommendation, label: "useful" | "not_relevant" | "wrong_company" | "unsupported_claim") {
    if (!cvMarketRunId) return;
    const scope = `employment-feedback-${cvMarketRunId}-${recommendation.resultId}-${label}`;
    await fetch(`/api/v2/employment/runs/${cvMarketRunId}/feedback`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(scope) }, body: JSON.stringify({ resultId: recommendation.resultId, label }) }).then((response) => { if (response.ok) releaseOperationKey(scope); }).catch(() => undefined);
  }

  async function saveEmploymentDecision(recommendation: CvRecommendation, status: "saved" | "rejected") {
    if (!cvMarketRunId) return;
    const scope = `employment-shortlist-${cvMarketRunId}-${recommendation.resultId}-${status}`;
    setCvRecommendationError(null);
    try {
      const response = await fetch(`/api/v2/employment/runs/${cvMarketRunId}/shortlist`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(scope) }, body: JSON.stringify({ resultId: recommendation.resultId, status }) });
      const data = await response.json() as { error?: unknown };
      if (!response.ok) throw new Error(responseMessage(data, "Décision impossible à enregistrer"));
      releaseOperationKey(scope);
      setEmploymentShortlist((current) => ({ ...current, [recommendation.resultId]: status }));
      setSelected((current) => status === "saved" ? (current.some((item) => item.siren === recommendation.candidate.siren) ? current : [...current, recommendation.candidate]) : current.filter((item) => item.siren !== recommendation.candidate.siren));
      if (status === "rejected") await sendCvFeedback(recommendation, "not_relevant");
    } catch (error) {
      setCvRecommendationError(error instanceof Error ? error.message : "Décision impossible à enregistrer");
    }
  }

  async function generateEmploymentArtifacts() {
    if (!cvMarketRunId || !cvRecommendations.length || !employmentArtifactResultId) return;
    setEmploymentArtifactLoading(true);
    setEmploymentArtifactError(null);
    const scope = `employment-artifacts-${cvMarketRunId}-${employmentArtifactResultId}`;
    try {
      const response = await fetch(`/api/v2/employment/runs/${cvMarketRunId}/artifacts`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(scope) }, body: JSON.stringify({ resultId: employmentArtifactResultId }) });
      const data = await response.json() as { error?: unknown; artifacts?: GeneratedArtifact[] };
      if (!response.ok) throw new Error(responseMessage(data, "Artifacts indisponibles"));
      releaseOperationKey(scope);
      setEmploymentArtifacts((current) => [...current, ...(data.artifacts ?? [])].filter((artifact, index, all) => all.findIndex((item) => item.id === artifact.id) === index));
      setEmploymentArtifactVersions((current) => ({ ...current, ...Object.fromEntries((data.artifacts ?? []).map((artifact) => [artifact.lineageId, artifact.id])) }));
    } catch (error) {
      setEmploymentArtifactError(error instanceof Error ? error.message : "Artifacts indisponibles");
    } finally {
      setEmploymentArtifactLoading(false);
    }
  }

  async function rollbackEmploymentArtifact(artifact: GeneratedArtifact) {
    const scope = `employment-artifact-rollback-${artifact.id}`;
    setEmploymentArtifactLoading(true);
    setEmploymentArtifactError(null);
    try {
      const response = await fetch(`/api/v2/employment/artifacts/${artifact.id}/rollback`, { method: "POST", headers: { "Idempotency-Key": operationKey(scope) } });
      const data = await response.json() as { error?: unknown; artifact?: GeneratedArtifact };
      if (!response.ok || !data.artifact) throw new Error(responseMessage(data, "Rollback impossible"));
      releaseOperationKey(scope);
      setEmploymentArtifacts((current) => [...current, data.artifact!].filter((item, index, all) => all.findIndex((candidate) => candidate.id === item.id) === index));
      setEmploymentArtifactVersions((current) => ({ ...current, [data.artifact!.lineageId]: data.artifact!.id }));
    } catch (error) {
      setEmploymentArtifactError(error instanceof Error ? error.message : "Rollback impossible");
    } finally {
      setEmploymentArtifactLoading(false);
    }
  }

  async function decideEmploymentArtifact(artifact: GeneratedArtifact, status: "approved" | "rejected") {
    const scope = `employment-artifact-approval-${artifact.id}-${status}`;
    setEmploymentArtifactLoading(true);
    setEmploymentArtifactError(null);
    try {
      const response = await fetch(`/api/v2/employment/artifacts/${artifact.id}/approve`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operationKey(scope) }, body: JSON.stringify({ status }) });
      const data = await response.json() as { error?: unknown; artifact?: GeneratedArtifact };
      if (!response.ok || !data.artifact) throw new Error(responseMessage(data, "Décision d’approbation impossible"));
      releaseOperationKey(scope);
      setEmploymentArtifacts((current) => current.map((item) => item.id === artifact.id ? data.artifact! : item));
    } catch (error) {
      setEmploymentArtifactError(error instanceof Error ? error.message : "Décision d’approbation impossible");
    } finally {
      setEmploymentArtifactLoading(false);
    }
  }

  function targetProposal(candidate: Candidate) {
    setProposalTarget(candidate);
    setMode("proposal");
  }

  function generateCv() {
    const target = cvTarget ?? focusedCandidate ?? selected[0] ?? null;
    const targetData = target && focusedCandidate?.siren === target.siren ? focusedInsight : null;
    const targetInsight = targetData?.companyProfile;
    const targetContext = target ? [
      "ENTREPRISE CIBLE",
      `${target.name} · ${target.commune} · ${target.sector} · NAF ${target.nafCode}`,
      targetInsight?.activity.label ? `Activité publiée : ${targetInsight.activity.label}${targetInsight.activity.code ? ` (${targetInsight.activity.code})` : ""}.` : target.description,
      targetInsight?.size.workforceBand ? `Taille publiée : ${targetInsight.size.workforceBand}${targetInsight.size.workforceYear ? ` · année ${targetInsight.size.workforceYear}` : ""} · ${targetInsight.size.establishmentCount} implantation(s).` : null,
      targetInsight?.services.length ? `Services explicitement observés : ${targetInsight.services.slice(0, 8).map((item) => item.label).join(", ")}.` : "Aucun service additionnel n’a été confirmé dans les sources consultées.",
      targetData?.publicContracts && targetData.publicContracts.total > 0 ? `Commande publique publiée : ${targetData.publicContracts.total} marché(s) rattaché(s) par SIRET.` : null,
      targetData?.press && targetData.press.total > 0 ? `Presse indexée : ${targetData.press.total} mention(s) dans le cache média (${targetData.press.cacheStatus ?? "statut non renseigné"}).` : null,
      targetData?.recruitment?.status === "ok" && targetData.recruitment.total > 0 ? `Recrutement : ${targetData.recruitment.total} offre(s) avec identifiant SIREN/SIRET correspondant.` : null,
      targetData?.annuaire?.dirigeants?.length ? `Gouvernance publique : ${targetData.annuaire.dirigeants.length} mandat(s) publié(s).` : null,
      targetData?.patents?.total ? `Innovation publiée : ${targetData.patents.total} famille(s) de brevets, dont ${targetData.patents.grantedCount} accordée(s).` : null,
      targetData?.financialRatios?.total && targetData.financialRatios.latestClosingDate ? `Données financières publiées : ${targetData.financialRatios.total} exercice(s), dernier arrêté ${targetData.financialRatios.latestClosingDate}.` : null,
      targetData?.publicGrants?.total ? `Subventions publiques rattachées : ${targetData.publicGrants.total} convention(s).` : null,
      targetData?.ademeAids?.total ? `Aides ADEME rattachées : ${targetData.ademeAids.total} dossier(s).` : null,
      targetData?.fondsVert?.total ? `Projets Fonds vert rattachés : ${targetData.fondsVert.total} projet(s).` : null,
      targetData?.trainingOrganizations?.total ? `Formation déclarée : ${targetData.trainingOrganizations.total} profil(s), dont ${targetData.trainingOrganizations.qualityCount} certifié(s) qualité.` : null,
      targetData?.rge?.activeCount ? `Qualification RGE active : ${targetData.rge.activeCount} qualification(s).` : null,
      targetData?.environmentalCompliance?.total ? `ICPE publiée : ${targetData.environmentalCompliance.total} installation(s) rattachée(s).` : null,
      "Vérifier les informations avant toute prise de contact."
    ].filter((line): line is string => Boolean(line)) : [];
    const territory = selected.slice(0, 5).map((item) => `- ${item.name} · ${item.sector} · ${item.commune}`).join("\n");
    const skills = cvSkills.split(/[;,\n]/).map((value) => value.trim()).filter(Boolean).map((value) => `- ${value}`).join("\n");
    const experiences = cvExperience.trim() || "À compléter avec des expériences vérifiables.";
    const output = [
      cvName.trim() || "NOM PRÉNOM",
      cvRole.trim() || "INTITULÉ CIBLÉ",
      "",
      "PROFIL",
      cvSummary.trim() || "Résumé professionnel à compléter.",
      "",
      "COMPÉTENCES",
      skills || "- À compléter",
      "",
      "EXPÉRIENCES",
      experiences,
      targetContext.length ? "" : null,
      ...targetContext,
      selected.length ? "REPÈRES TERRITORIAUX UTILISÉS POUR LE CIBLAGE" : "",
      territory,
      "",
      "NOTE DE TRANSPARENCE",
      "Brouillon local construit à partir des informations saisies et de noms/secteurs publics sélectionnés. Aucun diplôme, poste, résultat ou compétence n’est inventé."
    ].filter((line, index, lines) => line !== null && (line !== "" || lines[index - 1] !== "")).join("\n");
    setCvOutput(output);
  }

  function generateProposal() {
    const target = proposalTarget ?? focusedCandidate ?? selected[0] ?? null;
    const targetData = target && focusedCandidate?.siren === target.siren ? focusedInsight : null;
    const targetInsight = targetData?.companyProfile;
    const activityLine = targetInsight?.activity.label
      ? "Activité publiée : " + targetInsight.activity.label + (targetInsight.activity.code ? " (" + targetInsight.activity.code + ")" : "") + "."
      : target?.description;
    const observedFacts = target ? [
      target.name + " · " + target.commune + " · " + target.sector + " · NAF " + target.nafCode,
      activityLine,
      targetInsight?.size.workforceBand
        ? "Taille publiée : " + targetInsight.size.workforceBand + (targetInsight.size.workforceYear ? " · année " + targetInsight.size.workforceYear : "") + " · " + targetInsight.size.establishmentCount + " implantation(s)."
        : null,
      targetInsight?.services.length
        ? "Prestations explicitement observées : " + targetInsight.services.slice(0, 8).map((item) => item.label).join(", ") + "."
        : null,
      targetData?.publicContracts && targetData.publicContracts.total > 0
        ? "Commande publique publiée : " + targetData.publicContracts.total + " marché(s) rattaché(s) par SIRET."
        : null,
      targetData?.press && targetData.press.total > 0
        ? "Presse indexée : " + targetData.press.total + " mention(s) dans le cache média (" + (targetData.press.cacheStatus ?? "statut non renseigné") + ")."
        : null,
      targetData?.recruitment?.status === "ok" && targetData.recruitment.total > 0
        ? "Recrutement : " + targetData.recruitment.total + " offre(s) avec identifiant SIREN/SIRET correspondant."
        : null,
      targetData?.annuaire?.dirigeants?.length ? `Gouvernance publique : ${targetData.annuaire.dirigeants.length} mandat(s) publié(s).` : null,
      targetData?.patents?.total ? `Innovation publiée : ${targetData.patents.total} famille(s) de brevets, dont ${targetData.patents.grantedCount} accordée(s).` : null,
      targetData?.financialRatios?.total && targetData.financialRatios.latestClosingDate ? `Données financières publiées : ${targetData.financialRatios.total} exercice(s), dernier arrêté ${targetData.financialRatios.latestClosingDate}.` : null,
      targetData?.publicGrants?.total ? `Subventions publiques rattachées : ${targetData.publicGrants.total} convention(s).` : null,
      targetData?.ademeAids?.total ? `Aides ADEME rattachées : ${targetData.ademeAids.total} dossier(s).` : null,
      targetData?.fondsVert?.total ? `Projets Fonds vert rattachés : ${targetData.fondsVert.total} projet(s).` : null,
      targetData?.trainingOrganizations?.total ? `Formation déclarée : ${targetData.trainingOrganizations.total} profil(s), dont ${targetData.trainingOrganizations.qualityCount} certifié(s) qualité.` : null,
      targetData?.rge?.activeCount ? `Qualification RGE active : ${targetData.rge.activeCount} qualification(s).` : null,
      targetData?.environmentalCompliance?.total ? `ICPE publiée : ${targetData.environmentalCompliance.total} installation(s) rattachée(s).` : null,
    ].filter((line): line is string => Boolean(line)) : ["Aucune entreprise cible sélectionnée."];
    const output = [
      proposalTitle.trim() || (target ? "Proposition commerciale · " + target.name : "PROPOSITION COMMERCIALE"),
      "",
      "DESTINATAIRE / CONTEXTE PUBLIC OBSERVÉ",
      ...observedFacts,
      "",
      "OBJECTIF OU BESOIN À VALIDER",
      proposalObjective.trim() || "À préciser avec le prospect; aucun besoin n'est déduit automatiquement.",
      "",
      "PÉRIMÈTRE PROPOSÉ",
      proposalServices.trim() || "À compléter avec les prestations réellement proposées.",
      "",
      "LIVRABLES",
      proposalDeliverables.trim() || "À compléter.",
      "",
      "BUDGET / MODALITÉS",
      proposalBudget.trim() || "À compléter.",
      "",
      "DÉLAI INDICATIF",
      proposalTiming.trim() || "À compléter après validation du besoin.",
      "",
      "SOURCES ET TRANSPARENCE",
      targetData
        ? "Profil BI agrégé le " + targetData.retrievedAt.slice(0, 10) + " à partir de sources publiques; couverture observée : " + (targetInsight?.coverage.observedSources ?? 0) + " source(s)."
        : "Contexte limité aux informations SIRENE publiques sélectionnées.",
      "Ces éléments sont des signaux de qualification, pas une confirmation du besoin, du budget ou de la décision d'achat. Vérifier les informations avant envoi."
    ].join("\n");
    setProposalOutput(output);
  }

  return (
    <main className="studio-page">
      <header className="studio-header">
        <div>
          <Link className="small muted" href="/">← Retour à la carte</Link>
          <span className="panel-kicker"><Target size={15} aria-hidden="true" /> Studio de ciblage</span>
          <h1>Transformer la donnée en action</h1>
          <p className="muted">Shortlist professionnelle, export public et brouillon de CV ciblé à partir d’informations vérifiables.</p>
        </div>
        <div className="studio-source-note">SIRENE · établissements actifs · identifiants publics</div>
      </header>

      <div className="studio-tabs" role="tablist" aria-label="Outils territoriaux">
        <button type="button" role="tab" aria-selected={mode === "prospecting"} onClick={() => setMode("prospecting")}><Target size={16} aria-hidden="true" /> Prospection</button>
        <button type="button" role="tab" aria-selected={mode === "web"} onClick={() => setMode("web")}><Globe2 size={16} aria-hidden="true" /> Présence web</button>
        <button type="button" role="tab" aria-selected={mode === "cv"} onClick={() => setMode("cv")}><Lightbulb size={16} aria-hidden="true" /> CV ciblé</button>
        <button type="button" role="tab" aria-selected={mode === "proposal"} onClick={() => setMode("proposal")}><FileText size={16} aria-hidden="true" /> Proposition</button>
      </div>

      {mode === "prospecting" ? <section className="studio-grid" aria-label="Prospection territoriale">
        <div className="studio-main">
          <div className="studio-toolbar">
            <label><span className="label">Recherche entreprise ou secteur</span><div className="studio-input-wrap"><Search size={17} aria-hidden="true" /><input className="input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Ex. restauration, numérique, atelier" /></div></label>
            <label><span className="label">Secteur</span><select className="input" value={sector} onChange={(event) => setSector(event.target.value)}><option value="">Tous</option>{sectors.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
            <label><span className="label">Commune</span><select className="input" value={commune} onChange={(event) => setCommune(event.target.value)}><option value="">Toutes</option>{communes.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
             <div className="candidate-actions studio-action-row"><button className="button" type="button" onClick={() => void saveSearch()} title="Enregistrer la recherche dans l’espace de travail"><Bookmark size={16} aria-hidden="true" /> Enregistrer</button><button className="button" type="button" onClick={() => void createAlert()} title="Surveiller cette recherche"><Target size={15} aria-hidden="true" /> Alerter</button></div>
          </div>
          <div className="studio-result-heading"><div><h2>Entreprises à qualifier</h2><p className="small muted">{loading ? "Recherche…" : `${candidates.length} établissement(s) affiché(s)`}</p></div><span className="badge">Données publiques</span></div>
          {requestError ? <p className="studio-error" role="alert">{requestError}</p> : null}
          <div className="candidate-list" role="list">
            {candidates.map((candidate) => <article className="candidate-row" key={candidate.establishmentId} role="listitem">
              <div className="candidate-copy"><div className="candidate-heading"><h3>{candidate.name}</h3>{candidate.isHeadOffice ? <span className="badge">Siège</span> : null}</div><p className="small muted">{candidate.commune} · {candidate.sector} · NAF {candidate.nafCode}</p><p className="small">{candidate.description}</p><p className="small muted">SIREN {candidate.siren} · {candidate.workforceBand ?? "Effectif non renseigné"}</p></div>
              <div className="candidate-actions"><button className="button" type="button" onClick={() => toggleCandidate(candidate)}>{selectedSirens.has(candidate.siren) ? "Retirer" : "Ajouter"}</button><button className="button" type="button" onClick={() => void addToPipeline(candidate)} title="Ajouter au pipeline commercial"><Target size={15} aria-hidden="true" /> Pipeline</button><button className="button" type="button" onClick={() => void inspectCandidate(candidate)}><BarChart3 size={15} aria-hidden="true" /> {focusedCandidate?.siren === candidate.siren && insightLoading ? "Analyse…" : "BI"}</button><Link className="button" href={candidate.url as Route}>Fiche <span aria-hidden="true">↗</span></Link></div>
            </article>)}
            {!loading && !candidates.length ? <p className="empty-state" role="listitem">Aucun établissement correspondant dans l’index actif. Élargissez la commune ou la recherche.</p> : null}
          </div>
        </div>
        <aside className="studio-aside">
          <div className="studio-aside-heading"><div><span className="detail-eyebrow">Ma shortlist</span><h2>{selected.length} / 50</h2></div><button className="icon-button" type="button" onClick={() => setSelected([])} aria-label="Vider la shortlist" title="Vider la shortlist"><X size={17} aria-hidden="true" /></button></div>
          <p className="small muted">La sélection est conservée dans un espace anonyme pendant 180 jours. Elle ne contient que des identifiants et informations professionnelles publiques.</p>
          <div className="shortlist-list">{selected.map((candidate) => <div className="shortlist-item" key={candidate.establishmentId}><span>{candidate.name}</span><small>{candidate.commune} · {candidate.sector}</small></div>)}</div>
          <div className="candidate-actions studio-action-row"><button className="button primary" type="button" disabled={!selected.length} onClick={() => void saveShortlist()}><Bookmark size={16} aria-hidden="true" /> Enregistrer</button><button className="button" type="button" disabled={!selected.length} onClick={exportShortlist}><Download size={16} aria-hidden="true" /> Exporter CSV</button></div>
          <details className="profile-proof-details workspace-details" open={leads.length > 0}>
            <summary>Pipeline commercial · {leads.length} prospect(s)</summary>
            {leads.length ? <><div className="workspace-items">{leads.slice(0, 20).map((lead) => <div className="workspace-item" key={lead.id}><span>{lead.companyName}</span><small>{lead.commune} · {lead.sector}</small><select className="input" value={lead.status} aria-label={`Statut de ${lead.companyName}`} onChange={(event) => void updateLeadStatus(lead, event.target.value as WorkspaceLead["status"])}>{Object.entries(leadStatusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><select className="input" value={lead.priority} aria-label={`Priorité de ${lead.companyName}`} onChange={(event) => void updateLead(lead, { priority: event.target.value as WorkspaceLead["priority"] })}>{Object.entries(leadPriorityLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select><input className="input" type="date" value={lead.nextActionAt ? lead.nextActionAt.slice(0, 10) : ""} aria-label={`Prochaine action pour ${lead.companyName}`} onChange={(event) => void updateLead(lead, { nextActionAt: event.target.value ? new Date(`${event.target.value}T09:00:00`).toISOString() : null })} /></div>)}</div><button className="button" type="button" onClick={exportPipeline}><Download size={15} aria-hidden="true" /> Exporter le pipeline</button></> : <p className="small muted">Ajoutez une entreprise au pipeline depuis les résultats.</p>}
          </details>
          <details className="profile-proof-details workspace-details" open={alerts.length > 0}>
            <summary>Veille commerciale · {alerts.length} alerte(s)</summary>
            {alerts.length ? <><div className="workspace-items">{alerts.slice(0, 12).map((alert) => <div className="workspace-item" key={alert.id}><span>{alert.name}</span><small>{alert.frequency === "daily" ? "Quotidienne" : "Hebdomadaire"} · {alert.enabled ? "active" : "en pause"}{alert.lastRunAt ? ` · ${dossierDate(alert.lastRunAt)}` : ""}</small><button className="button" type="button" onClick={() => void toggleAlert(alert)}>{alert.enabled ? "Mettre en pause" : "Activer"}</button></div>)}</div><button className="button primary" type="button" onClick={() => void runAlerts()} disabled={alertsLoading}>{alertsLoading ? "Actualisation…" : "Actualiser le digest"}</button>{alertDigest ? <div className="workspace-items alert-digest"><strong>Dernière lecture · {dossierDate(alertDigest.generatedAt)}</strong>{alertDigest.alerts.map((item) => <div className="workspace-item" key={item.alert.id}><span>{item.alert.name} · {item.resultCount} résultat(s)</span><small>{item.interpretation}</small>{item.results.slice(0, 4).map((result) => <small key={result.establishmentId}>{result.name} · {result.commune}</small>)}{item.limitations.map((limit) => <small className="muted" key={limit}>{limit}</small>)}</div>)}</div> : null}</> : <p className="small muted">Créez une alerte depuis une recherche pour surveiller de nouveaux prospects.</p>}
          </details>
          <details className="profile-proof-details workspace-details">
            <summary>{workspaceLoading ? "Chargement de l’espace…" : `Espace de travail · ${savedSearches.length} recherche(s), ${savedShortlists.length} shortlist(s)`}</summary>
            {savedSearches.length ? <div className="workspace-items"><strong>Recherches enregistrées</strong>{savedSearches.slice(0, 8).map((search) => <button className="workspace-item" type="button" key={search.id} onClick={() => restoreSearch(search)}><span>{search.name}</span><small>{search.query || search.sector || search.commune || "Territoire complet"}</small></button>)}</div> : null}
            {savedShortlists.length ? <div className="workspace-items"><strong>Shortlists enregistrées</strong>{savedShortlists.slice(0, 8).map((shortlist) => <button className="workspace-item" type="button" key={shortlist.id} onClick={() => { setSelected(shortlist.items); setWorkspaceStatus(`Shortlist restaurée : ${shortlist.name}`); }}><span>{shortlist.name}</span><small>{shortlist.items.length} entreprise(s)</small></button>)}</div> : null}
            {!savedSearches.length && !savedShortlists.length ? <p className="small muted">Aucun élément enregistré.</p> : null}
            <button className="button" type="button" onClick={() => void clearWorkspace()}>Supprimer mes données</button>
          </details>
          {workspaceStatus ? <p className="small" role="status">{workspaceStatus}</p> : null}
          {focusedCandidate ? <div className="studio-insight" aria-live="polite">
            <div className="studio-aside-heading"><div><span className="detail-eyebrow">Lecture BI</span><h2>{focusedCandidate.name}</h2></div><span className="badge">À la demande</span></div>
            {insightLoading ? <p className="small muted">Agrégation des sources publiques…</p> : null}
            <div className="candidate-actions studio-insight-primary-actions"><button className="button primary" type="button" onClick={() => targetProposal(focusedCandidate)}><FileText size={15} aria-hidden="true" /> Proposition</button><button className="button" type="button" onClick={() => targetCv(focusedCandidate)}><FileText size={15} aria-hidden="true" /> Cibler le CV</button><button className="button" type="button" onClick={() => void loadDossier()} disabled={dossierLoading}><Database size={15} aria-hidden="true" /> {dossierLoading ? "Chargement…" : focusedDossier ? "Actualiser le dossier" : "Ouvrir le dossier BI"}</button></div>
            {insightError ? <p className="studio-error" role="alert">{insightError}</p> : null}
            {focusedInsight?.companyProfile ? <>
              <p className="small">{focusedInsight.companyProfile.summary}</p>
              {focusedLeadScore ? <section className="lead-score-card" aria-label="Score de prospection"><div className="studio-aside-heading"><div><span className="detail-eyebrow">Priorité commerciale</span><h3>{focusedLeadScore.score}/100 · {focusedLeadScore.band}</h3></div><span className="badge">Confiance {focusedLeadScore.confidence}</span></div><p className="small muted">{focusedLeadScore.methodology}</p><div className="studio-insight-chips">{focusedLeadScore.signals.slice(0, 5).map((signal) => <span className="badge" key={signal.id}>{signal.points > 0 ? "+" : ""}{signal.points} · {signal.label}</span>)}</div></section> : null}
              <p className="small muted">{focusedInsight.companyProfile.size.workforceBand ?? "Effectif non renseigné"} · {focusedInsight.companyProfile.size.establishmentCount} implantation(s) · {focusedInsight.companyProfile.coverage.observedSources} source(s) avec donnée</p>
              <dl className="studio-facts">
                <div><dt>Prestations observées</dt><dd>{focusedInsight.companyProfile.services.length}</dd></div>
                <div><dt>Événements BODACC</dt><dd>{focusedInsight.bodacc?.total ?? 0}</dd></div>
                <div><dt>Marchés publics</dt><dd>{focusedInsight.publicContracts?.total ?? 0}</dd></div>
                <div><dt>Mentions presse</dt><dd>{focusedInsight.press?.total ?? 0}</dd></div>
                <div><dt>Offres identifiées</dt><dd>{focusedInsight.recruitment?.status === "ok" ? focusedInsight.recruitment.total : "NC"}</dd></div>
                <div><dt>Sites accessibles</dt><dd>{focusedInsight.websites?.accessibleSitesCount ?? 0}</dd></div>
              </dl>
              {secondaryFacts.length ? <details className="profile-proof-details">
                <summary>Autres signaux BI ({secondaryFacts.length})</summary>
                <dl className="studio-facts">
                  {secondaryFacts.map((fact) => <div key={fact.label}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
                </dl>
              </details> : null}
              {focusedInsight.companyProfile.services.length ? <div className="studio-insight-chips">{focusedInsight.companyProfile.services.slice(0, 8).map((item) => <span className="badge" key={`${item.source}-${item.label}`}>{item.label}</span>)}</div> : null}
              {focusedInsight.companyProfile.signals.length ? <p className="small muted">Signaux : {focusedInsight.companyProfile.signals.slice(0, 3).map((item) => item.label).join(" · ")}</p> : null}
              <div className="candidate-actions dossier-actions">
                <button className="button primary" type="button" onClick={() => void loadDossier()} disabled={dossierLoading}><Database size={15} aria-hidden="true" /> {dossierLoading ? "Chargement…" : focusedDossier ? "Actualiser le dossier" : "Ouvrir le dossier BI"}</button>
                {focusedDossier ? <button className="button" type="button" onClick={() => downloadText(`dossier-bi-${focusedDossier.siren}.md`, dossierMarkdown(focusedDossier), "text/markdown;charset=utf-8")}><Download size={15} aria-hidden="true" /> Exporter Markdown</button> : null}
              </div>
              {dossierError ? <p className="studio-error" role="alert">{dossierError}</p> : null}
              {focusedDossier ? <section className="dossier-readout" aria-label={`Dossier BI de ${focusedCandidate.name}`}>
                <div className="dossier-heading"><div><span className="detail-eyebrow">Dossier sourcé</span><h3>{focusedCandidate.name}</h3></div><span className="badge">{focusedDossier.coverage.observedSources}/{focusedDossier.coverage.totalSources} sources observées</span></div>
                <p className="small">{focusedDossier.description.evidence} Source : {focusedDossier.description.source}. Confiance : {focusedDossier.description.confidence}. Récupéré le {dossierDate(focusedDossier.retrievedAt)}.</p>
                <div className="dossier-highlights">
                  {focusedDossier.highlights.slice(0, 4).map((item) => <DossierEvidenceRow key={item.id} item={item} />)}
                </div>
                <div className="dossier-sections">
                  {focusedDossier.sections.map((section, index) => <details className="dossier-block" key={section.id} open={index === 0}>
                    <summary>{section.title} <span>{section.evidence.length} preuve(s)</span></summary>
                    <p className="small muted">{section.intro}</p>
                    <div className="dossier-evidence-list">{section.evidence.map((item) => <DossierEvidenceRow key={item.id} item={item} />)}</div>
                  </details>)}
                  {focusedDossier.governance.edges.length ? <details className="dossier-block">
                    <summary>Mandats légaux publiés <span>{focusedDossier.governance.edges.length}</span></summary>
                    <div className="dossier-governance-list">{focusedDossier.governance.edges.map((edge) => <div className="dossier-governance-row" key={edge.id}><strong>{edge.from}</strong><span>{edge.role} → {edge.to}</span><small>{edge.source} · {dossierDate(edge.referenceDate)}</small></div>)}</div>
                    <p className="small muted">{focusedDossier.governance.note}</p>
                  </details> : null}
                  {focusedDossier.press.length ? <details className="dossier-block">
                    <summary>Mentions média <span>{focusedDossier.press.length}</span></summary>
                    <div className="dossier-press-list">{focusedDossier.press.map((mention) => <article key={mention.url}><a href={mention.url} target="_blank" rel="noopener noreferrer"><strong>{mention.title}</strong></a><small>{mention.source}{mention.domain ? ` · ${mention.domain}` : ""}{mention.publishedAt ? ` · ${dossierDate(mention.publishedAt)}` : ""}</small></article>)}</div>
                    <p className="small muted">La veille média dépend des index disponibles et ne constitue pas une couverture exhaustive.</p>
                  </details> : null}
                  {focusedDossier.timeline.length ? <details className="dossier-block">
                    <summary>Chronologie publique <span>{focusedDossier.timeline.length}</span></summary>
                    <div className="dossier-timeline-list">{focusedDossier.timeline.map((event) => <article key={event.id}><time dateTime={event.date}>{dossierDate(event.date)}</time><div><strong>{event.label}</strong>{event.detail ? <p>{event.detail}</p> : null}<small>{event.source}</small></div></article>)}</div>
                  </details> : null}
                  <details className="dossier-block">
                    <summary>Limites et couverture <span>{focusedDossier.coverage.totalSources}</span></summary>
                    <ul className="dossier-limits">{focusedDossier.limits.map((limit) => <li key={limit}>{limit}</li>)}</ul>
                    <div className="dossier-source-list">{focusedDossier.coverage.sources.map((source) => <div key={source.source} data-status={source.status}><strong>{source.source}</strong><span>{source.status}</span>{source.detail ? <small>{source.detail}</small> : null}</div>)}</div>
                  </details>
                </div>
              </section> : null}
            </> : null}
          </div> : null}
        </aside>
      </section> : mode === "web" ? <section className="studio-grid" aria-label="Couverture des présences web et sociales">
        <div className="studio-main">
          <div className="studio-toolbar">
            <label><span className="label">File à traiter</span><select className="input" value={webPresenceStatus} onChange={(event) => setWebPresenceStatus(event.target.value as typeof webPresenceStatus)}><option value="missing">Sans présence identifiée</option><option value="incomplete">Présence incomplète</option><option value="all">Toutes les entreprises</option></select></label>
            <label><span className="label">Secteur</span><select className="input" value={webPresenceSector} onChange={(event) => setWebPresenceSector(event.target.value)}><option value="">Tous</option>{sectors.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
            <label><span className="label">Commune</span><select className="input" value={webPresenceCommune} onChange={(event) => setWebPresenceCommune(event.target.value)}><option value="">Toutes</option>{communes.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          </div>
          <div className="studio-result-heading"><div><h2>Entreprises à enrichir</h2><p className="small muted">{webPresenceLoading ? "Calcul de la couverture…" : `${webPresence?.results.length ?? 0} priorité(s) affichée(s)`}</p></div><span className="badge">URLs non devinées</span></div>
          {webPresenceError ? <p className="studio-error" role="alert">{webPresenceError}</p> : null}
          <p className="small muted">Cette file ne considère comme “présence” que des URL publiques rattachées à une source identifiée. Une entreprise sans site n’est pas considérée inactive.</p>
          <div className="candidate-list" role="list">
            {webPresence?.results.map((candidate) => <article className="candidate-row" key={candidate.establishmentId} role="listitem">
              <div className="candidate-copy"><div className="candidate-heading"><h3>{candidate.name}</h3><span className="badge">{candidate.priorityBand === "high" ? "Priorité haute" : candidate.priorityBand === "normal" ? "Priorité normale" : "Priorité basse"}</span></div><p className="small muted">{candidate.commune} · {candidate.sector} · SIREN {candidate.siren}</p><p className="small">{candidate.status === "missing" ? "Aucun site ou réseau social public identifié dans les sources locales." : candidate.status === "site_only" ? "Site identifié, réseau social à rechercher." : "Réseau social identifié, site à rechercher."}</p><p className="small"><strong>Recherche web :</strong> {candidate.searchStatus === "confirmed" ? "site confirmé" : candidate.searchStatus === "probable" ? "site probable" : candidate.searchStatus === "not_found" ? candidate.searchProvider === "Local deterministic" ? "aucun site trouvé après vérifications locales" : "aucun site fiable trouvé après recherche web" : candidate.searchStatus === "error" ? "recherche en erreur" : "recherche web non exécutée"}{candidate.searchProvider ? <> · <span className="muted">{candidate.searchProvider}</span></> : null}{candidate.searchUrl ? <> · <a href={candidate.searchUrl} target="_blank" rel="noopener noreferrer">preuve ↗</a></> : null}</p><p className="small muted">{candidate.priorityReasons.join(" · ")}</p></div>
              <div className="candidate-actions"><button className="button" type="button" onClick={() => void addToPipeline(candidate)}><Target size={15} aria-hidden="true" /> Pipeline</button><Link className="button" href={candidate.url as Route}>Fiche <span aria-hidden="true">↗</span></Link></div>
            </article>)}
            {!webPresenceLoading && !webPresence?.results.length ? <p className="empty-state" role="listitem">Aucune entreprise dans cette file avec ces filtres.</p> : null}
          </div>
        </div>
        <aside className="studio-aside">
          <div className="studio-aside-heading"><div><span className="detail-eyebrow">Couverture territoriale</span><h2>{webPresence?.summary.coverageRate ?? 0}%</h2></div><Globe2 size={22} aria-hidden="true" /></div>
          <p className="small muted">Mesure des présences publiques identifiées dans les sources actuellement indexées.</p>
          <div className="studio-insight-chips"><span className="badge">{webPresence?.summary.complete ?? 0} site + social</span><span className="badge">{webPresence?.summary.siteOnly ?? 0} site seul</span><span className="badge">{webPresence?.summary.socialOnly ?? 0} social seul</span><span className="badge">{webPresence?.summary.missing ?? 0} sans présence locale</span></div>
          <div className="info-box"><h3 className="title">Résultat de la recherche web</h3><p className="small">{webPresence?.summary.searched ?? 0} entreprise(s) ont été recherchées par le moteur web : {webPresence?.summary.searchConfirmed ?? 0} site(s) confirmé(s), {webPresence?.summary.searchProbable ?? 0} probable(s), {webPresence?.summary.searchNotFound ?? 0} sans résultat fiable.</p><p className="small muted">{webPresence?.summary.notSearched ?? 0} n’ont pas encore été recherchées.</p></div>
          <div className="info-box"><h3 className="title">Méthode de traitement</h3><p className="small">Les URL viennent d’OpenStreetMap, des sites déjà rattachés, du RNA ou d’une déclaration approuvée. Chaque candidate peut ensuite être vérifiée manuellement puis ajoutée au pipeline.</p><p className="small muted">Snapshot : {webPresence ? dossierDate(webPresence.generatedAt) : "en attente"}</p></div>
        </aside>
      </section> : mode === "cv" ? <>
        <section className="cv-market-layout" aria-label="Recommandation intelligente à partir du CV">
          <div className="cv-market-main">
            <div className="studio-result-heading"><div><span className="panel-kicker"><Lightbulb size={15} aria-hidden="true" /> Intelligence marché</span><h2>Ne cherchez pas seulement un poste. Explorez votre marché.</h2><p className="small muted">Votre CV sert à comprendre vos leviers professionnels, puis à les croiser avec les activités, offres et signaux publics des entreprises.</p></div><span className="badge">Profil local · sans envoi</span></div>
            <div className="cv-import-card">
              <div className="cv-import-heading"><div><span className="detail-eyebrow">Étape 1 · Votre matière</span><h3>Déposez ou collez votre CV</h3></div><label className="button" htmlFor="cv-file-input"><FileText size={16} aria-hidden="true" /> Importer un fichier<input id="cv-file-input" className="sr-only" type="file" accept=".pdf,.docx,.txt,.md,.rtf" onChange={(event) => void loadCvFile(event)} /></label></div>
              {cvFileName ? <p className="small muted">Fichier chargé : {cvFileName} · extraction serveur au lancement</p> : <p className="small muted">PDF, DOCX, TXT, MD ou RTF. Sans consentement ci-dessous, le document source est détruit après extraction.</p>}
              <textarea className="input studio-textarea cv-source-textarea" value={cvSourceText} onChange={(event) => setCvSourceText(event.target.value)} placeholder="Collez ici le contenu de votre CV : expériences, compétences, secteurs, résultats, outils…" aria-label="Contenu du CV" />
              <label className="employment-retention-consent"><input type="checkbox" checked={retainCvSource} onChange={(event) => setRetainCvSource(event.target.checked)} /><span><strong>Conserver mon document source pendant 30 jours</strong><small>Optionnel et désactivé par défaut. La copie est chiffrée, liée à cet espace privé, exportable et supprimable avec le profil.</small></span></label>
              <div className="cv-market-filters"><label><span className="label">Objectif</span><select className="input" value={cvIntent} onChange={(event) => setCvIntent(event.target.value as "employment" | "spontaneous_application")}><option value="employment">Trouver des offres publiées</option><option value="spontaneous_application">Candidature spontanée / capacités</option></select></label><label><span className="label">Secteur à privilégier (facultatif)</span><select className="input" value={cvRecommendationSector} onChange={(event) => setCvRecommendationSector(event.target.value)}><option value="">Laisser l’algorithme explorer</option>{sectors.map((item) => <option key={item} value={item}>{item}</option>)}</select></label><label><span className="label">Commune à privilégier (facultatif)</span><select className="input" value={cvRecommendationCommune} onChange={(event) => setCvRecommendationCommune(event.target.value)}><option value="">Toute la Guadeloupe</option>{communes.map((item) => <option key={item} value={item}>{item}</option>)}</select></label></div>
              <div className="candidate-actions"><button className="button primary" type="button" onClick={() => void runCvRecommendations()} disabled={cvRecommendationLoading}><FileText size={16} aria-hidden="true" /> {cvRecommendationLoading ? "Préparation du profil…" : "Analyser mon CV"}</button>{cvMarketProfile && employmentProfileId && !cvMarketRunId ? <button className="button" type="button" onClick={() => void confirmCvRecommendations()} disabled={cvRecommendationLoading || !cvProfileAttested}><Lightbulb size={16} aria-hidden="true" /> {cvRecommendationLoading ? "Recherche…" : "Confirmer et explorer le marché"}</button> : null}</div>
            </div>
            {cvRecommendationError ? <p className="studio-error" role="alert">{cvRecommendationError}</p> : null}
            {cvMarketProfile ? <section className="cv-profile-strip" aria-label="Profil CV extrait">
              <div><span className="detail-eyebrow">Profil structuré · à confirmer</span><h3>{cvMarketProfile.roleFamily ?? cvMarketProfile.role ?? "Profil professionnel transversal"}</h3><p className="small muted">{cvMarketProfile.seniority} · {cvMarketProfile.location ?? "mobilité non précisée"}</p><p className="small muted">Corrigez les éléments ci-dessous. Les attributs personnels interdits ont été masqués avant cette étape.</p><label><span className="label">Rôle à retenir</span><input className="input" value={cvRole} onChange={(event) => { setCvRole(event.target.value); setCvProfileAttested(false); }} placeholder="Rôle ou famille de rôle" /></label><label><span className="label">Langues attestées</span><textarea className="input studio-textarea" value={cvProfileLanguages} onChange={(event) => { setCvProfileLanguages(event.target.value); setCvProfileAttested(false); }} placeholder="Une langue par ligne" /></label></div>
              <div><div className="cv-profile-chips">{cvMarketProfile.skills.slice(0, 8).map((skill) => <span className="badge" key={skill}>{skill}</span>)}{cvMarketProfile.excludedSkills?.slice(0, 4).map((skill) => <span className="badge" key={`excluded-${skill}`}>Exclu : {skill}</span>)}</div><label><span className="label">Compétences attestées</span><textarea className="input studio-textarea" value={cvSkills} onChange={(event) => { setCvSkills(event.target.value); setCvProfileAttested(false); }} placeholder="Une compétence par ligne" /></label><label><span className="label">Expériences attestées</span><textarea className="input studio-textarea" value={cvProfileExperiences} onChange={(event) => { setCvProfileExperiences(event.target.value); setCvProfileAttested(false); }} placeholder="Une expérience vérifiable par ligne" /></label><button className="button" type="button" onClick={() => void saveCvProfileCorrections()} disabled={cvRecommendationLoading}>Enregistrer les corrections</button></div>
              <div className="employment-profile-confirmation"><label><input type="checkbox" checked={cvProfileAttested} onChange={(event) => setCvProfileAttested(event.target.checked)} /><span>Je confirme que les compétences, expériences, langues, rôle et préférences affichés sont exacts et peuvent être utilisés pour le matching et les brouillons.</span></label><p className="small muted">{cvMarketProfile.privacy}{cvMarketProfile.unknowns?.length ? ` · À préciser : ${cvMarketProfile.unknowns.join(" ; ")}` : ""}</p></div>
            </section> : null}
            {employmentProfileId ? <section className="employment-privacy-controls" aria-label="Confidentialité du profil Employment"><div><span className="detail-eyebrow">Vos données privées</span><p className="small muted">{employmentSourceRetained ? "Votre document source est conservé chiffré pendant 30 jours. Vous pouvez le télécharger séparément ; l’export JSON ne contient jamais son texte brut." : "Le document source n’a pas été conservé. L’export JSON contient uniquement le profil minimisé, les preuves, décisions et brouillons."}</p></div><div className="candidate-actions">{employmentSourceRetained ? <button className="button" type="button" onClick={() => void downloadEmploymentSourceDocument()} disabled={employmentPrivacyLoading}><Download size={15} aria-hidden="true" /> Télécharger mon CV source</button> : null}<button className="button" type="button" onClick={() => void exportEmploymentProfile()} disabled={employmentPrivacyLoading}><Download size={15} aria-hidden="true" /> Exporter mes données</button><button className="button danger" type="button" onClick={() => void deleteEmploymentProfile()} disabled={employmentPrivacyLoading}>Supprimer ce profil et ses sorties</button></div></section> : null}
            {employmentPrivacyStatus ? <p className="small" role="status" aria-live="polite">{employmentPrivacyStatus}</p> : null}
            {employmentTaxonomy.length ? <section className="employment-taxonomy-panel" aria-labelledby="employment-taxonomy-title">
              <div className="studio-result-heading"><div><span className="detail-eyebrow">Normalisation métier · versionnée</span><h3 id="employment-taxonomy-title">Rapprochements ROME 4.0 à examiner</h3><p className="small muted">Un rapprochement « candidat » reste une hypothèse de classement, pas une affirmation sur votre métier ni une probabilité d’embauche.</p></div><span className="badge">Snapshot {employmentTaxonomy[0]?.sourceSnapshot}</span></div>
              <div className="employment-taxonomy-grid">{employmentTaxonomy.map((job) => <article key={job.id} className="employment-taxonomy-card"><div className="candidate-heading"><h4>{job.label}</h4><span className="badge">{job.mappingStatus === "exact" ? "Correspondance exacte" : job.mappingStatus === "candidate" ? "Rapprochement candidat" : job.mappingStatus === "local_extension" ? "Extension locale GUAD" : "Non résolu"}</span></div><p className="small"><strong>{job.taxonomyCode?.startsWith("GUAD:") ? "Code local" : job.taxonomyCode ? "Code ROME" : "Code ROME"} :</strong> {job.taxonomyCode ?? "aucun attribué"}{job.parentTaxonomyCode && job.parentTaxonomyCode !== job.taxonomyCode ? ` · parent ${job.parentTaxonomyCode}` : ""}</p><p className="small muted">Confiance de rapprochement : {Math.round(job.mappingConfidence * 100)}% · termes : {job.matchedTerms.join(" · ") || "aucun terme suffisamment spécifique"}</p>{job.sourceUrl ? <a className="small" href={job.sourceUrl} target="_blank" rel="noopener noreferrer">Consulter la source France Travail ↗</a> : <p className="small muted">Cette entrée n’est pas un code officiel France Travail.</p>}</article>)}</div>
              <details className="employment-taxonomy-skills"><summary>Voir la normalisation des compétences ({employmentSkillTaxonomy.length})</summary><ul>{employmentSkillTaxonomy.map((mapping) => <li key={`${mapping.input}-${mapping.taxonomyCode ?? "none"}`}><strong>{mapping.input}</strong><span aria-hidden="true"> → </span><span>{mapping.taxonomyCode ? `${mapping.label} (${mapping.taxonomyCode})` : "aucune correspondance affirmée"}</span><small>{mapping.mappingStatus === "exact" ? "Exacte" : mapping.mappingStatus === "candidate" ? "Candidate" : "Non résolue"} · confiance {Math.round(mapping.mappingConfidence * 100)}%</small></li>)}</ul></details>
            </section> : null}
            <div className="studio-result-heading cv-recommendation-heading"><div><span className="detail-eyebrow">Étape 2 · Lecture du marché</span><h2>{cvRecommendations.length ? `${cvRecommendations.length} entreprises à explorer` : "Une shortlist expliquée, pas une liste automatique"}</h2><p className="small muted">Chaque grade combine adéquation métier, potentiel de marché et qualité des preuves disponibles.</p></div>{cvRecommendations.length ? <span className="badge"><Activity size={14} /> Grading explicable</span> : null}</div>
            <div className="cv-recommendation-list" role="list">
              {cvRecommendations.map((recommendation, index) => { const expanded = cvExpandedRecommendation === recommendation.candidate.siren; return <article className="cv-recommendation-card" data-grade={recommendation.grade} key={recommendation.candidate.siren} role="listitem">
                <div className="cv-recommendation-rank" aria-label={`Priorité ${index + 1}, grade ${recommendation.grade}, score de tri ${recommendation.overallScore} sur 100`}><span>#{index + 1}</span><strong>{recommendation.grade}</strong><small>{recommendation.overallScore}/100 · tri</small></div>
                <div className="cv-recommendation-body"><div className="candidate-heading"><div><h3>{recommendation.candidate.name}</h3><p className="small muted"><MapPin size={13} aria-hidden="true" /> {recommendation.candidate.commune} · {recommendation.candidate.sector}</p></div><span className="confidence-chip">{recommendation.abstained ? "À vérifier" : `Confiance des preuves ${recommendation.confidence}`} · {employmentOpportunityLabel(recommendation.opportunityType)} · {employmentActivityLabel(recommendation.coverage?.status)}</span></div><div className="cv-score-grid"><div><span>Compatibilité</span><strong>{recommendation.scores.profileFit}</strong></div><div><span>Opportunité</span><strong>{recommendation.scores.demandSignal}</strong></div><div><span>Preuves</span><strong>{recommendation.scores.evidenceQuality}</strong></div><div><span>Action</span><strong>{recommendation.scores.actionability}</strong></div><div><span>Identité</span><strong>{recommendation.scores.identityConfidence ?? recommendation.scores.evidenceQuality}</strong></div></div><p className="small muted employment-priority-note">Le score de tri ordonne les pistes ; il ne mesure pas une probabilité d’embauche.</p><div className="cv-reason-list">{recommendation.reasons.slice(0, 3).map((reason) => <span className="profile-signal" key={reason}><Lightbulb size={13} aria-hidden="true" /> {reason}</span>)}</div>{expanded ? <div className="cv-recommendation-detail"><div><span className="detail-eyebrow">Prestations observées</span><p className="small">{recommendation.observedServices.length ? recommendation.observedServices.join(" · ") : "Aucune prestation structurée observée"}</p></div><div><span className="detail-eyebrow">Hypothèses de mission</span>{recommendation.inferredMissions?.length ? <ul className="cv-evidence-list">{recommendation.inferredMissions.map((mission) => <li key={mission.ruleId}><strong>Hypothèse</strong> — {mission.label} <small>Règle {mission.ruleId} · confiance maximale {Math.round(mission.confidence * 100)}%</small></li>)}</ul> : <p className="small">Aucune mission inférée : les données ne permettent pas de dépasser l’exploration.</p>}</div><div><span className="detail-eyebrow">Compétences à prouver ou renforcer</span><p className="small">{recommendation.skillGaps?.length ? recommendation.skillGaps.join(" · ") : "Aucun écart explicite calculé ; vérifier néanmoins les attendus réels avant de candidater."}</p></div><div><span className="detail-eyebrow">Preuves et sources</span>{recommendation.evidence?.length ? <ul className="cv-evidence-list">{recommendation.evidence.slice(0, 4).map((evidence) => <li key={evidence.id}><strong>{evidence.label}</strong> — {evidence.detail} <small>{evidence.source}{evidence.referenceDate ? ` · ${dossierDate(evidence.referenceDate)}` : ""}{evidence.sourceUrl ? <> · <a href={evidence.sourceUrl} target="_blank" rel="noopener noreferrer">ouvrir ↗</a></> : null}</small></li>)}</ul> : <p className="small">Aucune preuve exploitable rattachée.</p>}</div><div><span className="detail-eyebrow">À vérifier / inconnues</span><p className="small">{[...(recommendation.attentionPoints ?? []), ...(recommendation.unknowns ?? []), ...(recommendation.contradictions ?? [])].length ? [...(recommendation.attentionPoints ?? []), ...(recommendation.unknowns ?? []), ...(recommendation.contradictions ?? [])].join(" · ") : "Aucun point d’attention détecté dans les sources consultées."}</p></div><div><span className="detail-eyebrow">Prochaine action</span><p className="small">{recommendation.nextAction}</p></div></div> : null}<div className="candidate-actions"><button className="button" type="button" onClick={() => setCvExpandedRecommendation(expanded ? null : recommendation.candidate.siren)}>{expanded ? "Réduire" : "Comprendre le grade"}</button><button className="button" type="button" aria-pressed={employmentShortlist[recommendation.resultId] === "saved"} onClick={() => void saveEmploymentDecision(recommendation, "saved")}>{employmentShortlist[recommendation.resultId] === "saved" ? "Enregistrée" : "Enregistrer la piste"}</button><button className="button" type="button" aria-pressed={employmentShortlist[recommendation.resultId] === "rejected"} onClick={() => void saveEmploymentDecision(recommendation, "rejected")}>{employmentShortlist[recommendation.resultId] === "rejected" ? "Écartée" : "Écarter"}</button><button className="button" type="button" onClick={() => void inspectCandidate(recommendation.candidate)}><BarChart3 size={15} aria-hidden="true" /> Dossier BI</button><Link className="button primary" href={recommendation.candidate.url as Route}>Fiche ↗</Link></div></div>
              </article>; })}
              {!cvRecommendationLoading && !cvRecommendations.length ? <div className="cv-empty-market" role="listitem"><Lightbulb size={23} aria-hidden="true" /><h3>Le marché apparaîtra ici</h3><p>Importez votre CV pour repérer les entreprises compatibles, les signaux d’opportunité et les zones qui méritent une qualification humaine.</p></div> : null}
            </div>
            {cvRecommendations.length && cvMarketRunId ? <section className="employment-artifacts" aria-label="Artifacts de candidature">
              <div className="studio-result-heading"><div><span className="detail-eyebrow">Étape 3 · Passer à l’action</span><h2>Préparer sans inventer</h2><p className="small muted">Choisissez une entreprise puis générez trois brouillons. Chaque phrase peut être inspectée, comparée, approuvée ou restaurée.</p></div><div className="employment-generation-controls"><label><span className="label">Entreprise cible</span><select className="input" value={employmentArtifactResultId ?? ""} onChange={(event) => setEmploymentArtifactResultId(event.target.value)}>{cvRecommendations.map((recommendation) => <option key={recommendation.resultId} value={recommendation.resultId}>{recommendation.candidate.name} · {recommendation.grade}</option>)}</select></label><button className="button primary" type="button" onClick={() => void generateEmploymentArtifacts()} disabled={employmentArtifactLoading || !employmentArtifactResultId}>{employmentArtifactLoading ? "Traitement…" : employmentArtifactGroups.length ? "Créer une nouvelle version" : "Générer les 3 sorties"}</button></div></div>
              {employmentArtifactLoading ? <p className="small muted" role="status" aria-live="polite">Création ou validation en cours…</p> : null}
              {employmentArtifactError ? <p className="studio-error" role="alert">{employmentArtifactError}</p> : null}
              {employmentArtifactGroups.length ? <div className="employment-artifact-grid">{employmentArtifactGroups.map((versions) => <EmploymentArtifactCard key={versions[0].lineageId} versions={versions} selectedId={employmentArtifactVersions[versions[0].lineageId]} loading={employmentArtifactLoading} targetSiren={cvRecommendations.find((recommendation) => recommendation.resultId === employmentArtifactResultId)?.candidate.siren ?? null} onSelect={(lineageId, artifactId) => setEmploymentArtifactVersions((current) => ({ ...current, [lineageId]: artifactId }))} onRollback={(artifact) => void rollbackEmploymentArtifact(artifact)} onDecision={(artifact, status) => void decideEmploymentArtifact(artifact, status)} onSave={(artifact, targetSiren) => void saveDraft("cv", artifact.content, `GUAD · ${artifact.type} · v${artifact.version}`, targetSiren)} />)}</div> : <p className="empty-state">Aucun artifact généré. Les sorties resteront des brouillons et aucun message ne sera envoyé.</p>}
            </section> : null}
          </div>
          <aside className="cv-market-aside"><div className="studio-aside-heading"><div><span className="detail-eyebrow">Ce que le grade mesure</span><h2>Une vue marché</h2></div><Activity size={22} aria-hidden="true" /></div><div className="cv-grade-legend"><div><strong>A</strong><span>Adéquation forte + marché activé</span></div><div><strong>B</strong><span>Bonne piste à qualifier</span></div><div><strong>C</strong><span>Potentiel contextuel</span></div><div><strong>D</strong><span>Veille, pas priorité immédiate</span></div></div><div className="info-box"><h3 className="title">Les indicateurs combinés</h3><ul className="cv-method-list"><li><strong>Adéquation métier</strong><span>Compétences, rôle, secteur et activités observées.</span></li><li><strong>Potentiel de marché</strong><span>Recrutement, marchés publics, financements, presse et dynamique visible.</span></li><li><strong>Qualité des preuves</strong><span>Sites accessibles, prestations explicites et sources rattachées par identifiant.</span></li></ul></div><div className="info-box"><h3 className="title">Décision assistée</h3><p className="small">Le grade ne recommande pas automatiquement une candidature. Il aide à choisir où investir votre temps, quoi vérifier et quel angle de prise de contact préparer.</p></div><p className="small muted">Les absences de données restent neutres ; elles réduisent la confiance mais ne pénalisent pas automatiquement les petites entreprises.</p></aside>
        </section>
        <details className="cv-legacy-details" open={Boolean(cvTarget || proposalTarget || mode === "cv")}><summary>Préparer ensuite un CV ciblé pour une entreprise choisie</summary><section className="cv-layout" aria-label="Générateur de CV ciblé">
          <div className="cv-form">
            <div className="studio-result-heading"><div><h2>Construire un brouillon ciblé</h2><p className="small muted">Les champs personnels viennent de vous. Les entreprises sélectionnées servent uniquement de repères de ciblage.</p></div></div>
            {cvTarget ? <div className="cv-target-banner"><span className="detail-eyebrow">Cible sélectionnée</span><strong>{cvTarget.name}</strong><span className="small muted">{cvTarget.commune} · {cvTarget.sector} · SIREN {cvTarget.siren}</span>{focusedInsight?.companyProfile ? <p className="small">{focusedInsight.companyProfile.summary}</p> : <p className="small muted">Analyse BI non chargée pour cette cible. Le brouillon restera limité aux données SIRENE publiées.</p>}</div> : null}
            <label><span className="label">Nom affiché</span><input className="input" value={cvName} onChange={(event) => setCvName(event.target.value)} placeholder="Votre nom" /></label>
            <label><span className="label">Poste recherché</span><input className="input" value={cvRole} onChange={(event) => setCvRole(event.target.value)} placeholder="Ex. chargé de projet" /></label>
            <label><span className="label">Résumé professionnel</span><textarea className="input studio-textarea" value={cvSummary} onChange={(event) => setCvSummary(event.target.value)} placeholder="Votre expérience, votre valeur et le contexte recherché." /></label>
            <label><span className="label">Compétences</span><textarea className="input studio-textarea" value={cvSkills} onChange={(event) => setCvSkills(event.target.value)} placeholder="Une compétence par ligne ou séparée par des virgules." /></label>
            <label><span className="label">Expériences vérifiables</span><textarea className="input studio-textarea studio-textarea-large" value={cvExperience} onChange={(event) => setCvExperience(event.target.value)} placeholder="Périodes, employeurs, réalisations et résultats que vous pouvez justifier." /></label>
            <button className="button primary" type="button" onClick={generateCv}><FileText size={16} aria-hidden="true" /> Générer le brouillon</button>
          </div>
          <aside className="cv-preview">
            <div className="studio-aside-heading"><div><span className="detail-eyebrow">Sortie locale</span><h2>CV ciblé</h2></div><span className="badge">Sans envoi</span></div>
            {cvOutput ? <><pre className="cv-output">{cvOutput}</pre><div className="candidate-actions"><button className="button primary" type="button" onClick={() => void saveDraft("cv", cvOutput, cvName || "CV ciblé", cvTarget?.siren ?? focusedCandidate?.siren ?? null)}><Bookmark size={16} aria-hidden="true" /> Enregistrer</button><button className="button" type="button" onClick={() => downloadText("cv-cible-guadeloupe.txt", cvOutput)}><Download size={16} aria-hidden="true" /> Télécharger le texte</button></div></> : <p className="empty-state">Le brouillon apparaîtra ici après génération.</p>}
          </aside>
        </section></details>
      </> : <section className="cv-layout" aria-label="Préparation de proposition commerciale">
        <div className="cv-form">
          <div className="studio-result-heading"><div><h2>Préparer une proposition commerciale</h2><p className="small muted">Le contexte public est prérempli; votre offre et les conditions restent sous votre contrôle.</p></div></div>
          {proposalTarget ? <div className="cv-target-banner"><span className="detail-eyebrow">Cible sélectionnée</span><strong>{proposalTarget.name}</strong><span className="small muted">{proposalTarget.commune} · {proposalTarget.sector} · SIREN {proposalTarget.siren}</span>{focusedInsight?.companyProfile ? <p className="small">{focusedInsight.companyProfile.summary}</p> : <p className="small muted">Analyse BI non chargée pour cette cible. Le brief restera limité aux données publiques de base.</p>}</div> : null}
          <label><span className="label">Objet de la proposition</span><input className="input" value={proposalTitle} onChange={(event) => setProposalTitle(event.target.value)} placeholder="Ex. Accompagnement de la présence numérique" /></label>
          <label><span className="label">Objectif ou besoin à valider</span><textarea className="input studio-textarea" value={proposalObjective} onChange={(event) => setProposalObjective(event.target.value)} placeholder="Ce que le prospect a exprimé ou ce que vous devez confirmer." /></label>
          <label><span className="label">Prestations proposées</span><textarea className="input studio-textarea" value={proposalServices} onChange={(event) => setProposalServices(event.target.value)} placeholder="Une prestation par ligne; ne conserver que ce que vous pouvez réellement délivrer." /></label>
          <label><span className="label">Livrables</span><textarea className="input studio-textarea" value={proposalDeliverables} onChange={(event) => setProposalDeliverables(event.target.value)} placeholder="Livrables, jalons et critères de validation." /></label>
          <label><span className="label">Budget / modalités</span><input className="input" value={proposalBudget} onChange={(event) => setProposalBudget(event.target.value)} placeholder="Ex. Forfait, régie ou budget à définir" /></label>
          <label><span className="label">Délai indicatif</span><input className="input" value={proposalTiming} onChange={(event) => setProposalTiming(event.target.value)} placeholder="Ex. 6 semaines après validation" /></label>
          <button className="button primary" type="button" onClick={generateProposal}><FileText size={16} aria-hidden="true" /> Générer la proposition</button>
        </div>
        <aside className="cv-preview">
          <div className="studio-aside-heading"><div><span className="detail-eyebrow">Sortie locale</span><h2>Proposition commerciale</h2></div><span className="badge">Sans envoi</span></div>
          {proposalOutput ? <><pre className="cv-output">{proposalOutput}</pre><div className="candidate-actions"><button className="button primary" type="button" onClick={() => void saveDraft("proposal", proposalOutput, proposalTitle || "Proposition commerciale", proposalTarget?.siren ?? focusedCandidate?.siren ?? null)}><Bookmark size={16} aria-hidden="true" /> Enregistrer</button><button className="button" type="button" onClick={() => downloadText("proposition-commerciale-guadeloupe.txt", proposalOutput)}><Download size={16} aria-hidden="true" /> Télécharger le texte</button></div></> : <p className="empty-state">La proposition apparaîtra ici après génération.</p>}
        </aside>
      </section>}
    </main>
  );
}
