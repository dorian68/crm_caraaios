import type { TrackedProspect } from "./prospect-factory-crm-contract";

export type ResearchGoal = "identity" | "business" | "commercial_contact" | "decision_maker" | "corroboration";
export type WebEnrichmentMode = "full" | "contacts";
export type ContactPurpose = "commercial" | "general" | "press" | "recruitment" | "legal" | "vendor" | "personal" | "unknown";
export type EnrichmentEvidence = { url: string; excerpt: string; collectedAt: string; sourceKind?: string };
export type WebEnrichmentCoverage = {
  status: "complete" | "partial" | "insufficient";
  goals: Array<{ goal: ResearchGoal; status: "missing" | "found" | "corroborated" | "conflicting" | "blocked"; evidenceIds: string[]; sources: string[]; detail: string }>;
  stopReason: string;
};
export type WebEnrichmentPerson = { name: string; title?: string; email?: string; phone?: string; linkedin?: string };
export type WebEnrichmentCandidate = {
  id: string;
  field: "email" | "phone" | "website" | "address" | "contact" | "business" | "fact";
  value: string;
  label: string;
  sourceUrl: string;
  excerpt: string;
  collectedAt: string;
  confidence: "identity" | "domain";
  person?: WebEnrichmentPerson;
  purpose?: ContactPurpose;
  relevance?: number;
  recommended?: boolean;
  relevanceReason?: string;
  evidenceSources?: EnrichmentEvidence[];
  disputed?: boolean;
  publicationYear?: number;
};
export type WebEnrichmentRun = {
  id: string;
  prospectId: string;
  mode?: WebEnrichmentMode;
  state: "queued" | "running" | "completed" | "partial" | "failed";
  createdAt: string;
  completedAt: string | null;
  candidates: WebEnrichmentCandidate[];
  sources: Array<{ url: string; status: number | null; error?: string; kind?: string; identity?: "matched" | "known" | "unresolved" | "conflict"; title?: string; publicationYear?: number }>;
  warnings: string[];
  appliedCandidateIds: string[];
  coverage?: WebEnrichmentCoverage;
  searches?: Array<{ query: string; goals: ResearchGoal[]; round: number; provider: string | null; at: string }>;
  searchAttempts?: Array<{ goals: ResearchGoal[]; round: number; status: "running" | "completed" | "failed"; at: string; error?: string; webCalls?: number }>;
  progress?: { phase: string; documents: number; rounds: number; updatedAt: string };
  metrics?: { documents: number; rendered: number; pdfs: number; requests: number; searches: number; elapsedMs: number; searchBudgetUsed?: number };
};
export type WebEnrichmentSettings = { searchConfigured: boolean; provider: "brave" | "codex" | null };
export type WebEnrichmentResponse = { run: WebEnrichmentRun | null; settings?: WebEnrichmentSettings; prospect?: TrackedProspect; idempotent?: boolean };

export type WebEnrichmentActivity = Pick<WebEnrichmentRun, "id" | "prospectId" | "state" | "progress" | "createdAt"> & {
  companyName: string;
  mode: WebEnrichmentMode;
  candidateCount: number;
};

export function webEnrichmentInProgress(state: WebEnrichmentRun["state"]) {
  return state === "queued" || state === "running";
}

export function describeWebEnrichment(run: WebEnrichmentRun, companyName: string): WebEnrichmentActivity {
  const { id, prospectId, state, progress, createdAt } = run;
  return { id, prospectId, state, progress, createdAt, companyName, mode: run.mode ?? "full", candidateCount: run.candidates.length };
}
