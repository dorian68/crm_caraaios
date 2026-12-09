import type { ProspectActivityOutcome } from "./prospect-factory-crm-contract";

export type CallScenario = {
  id: string;
  name: string;
  stage: string;
  conditions: string;
  phrase: string;
  question: string;
  collect: string[];
  transitions: string[];
  outcomes: string[];
  evidence: string[];
};
export type CallPlaybook = { id: string; version: number; name: string; objective: string; persona: string; scenarios: CallScenario[]; createdAt: string };
export type CallPreparation = {
  objective: string;
  opening: string;
  questions: string[];
  facts: Array<{ text: string; source: string }>;
  hypotheses: string[];
  missing: string[];
  nextStep: string;
};
export type CallSegment = {
  id: string;
  sourceId: string;
  externalId: string;
  text: string;
  startMs: number | null;
  endMs: number | null;
  sourceTiming?: Record<string, string | number>;
  speaker: string | null;
  speakerRole: "prospect" | "salesperson" | "unknown";
  /** Set only after an explicit human assignment; survives synchronization. */
  speakerRoleConfirmed?: boolean;
  final: boolean;
  updatedAt: string;
};
export type CallProposal = { id: string; field: "verifiedTitle" | "email" | "phone" | "organization" | "tools" | "pain" | "responsible" | "deadline" | "phonePreference"; value: string; sourceSegmentIds: string[]; sourceTexts?: Record<string,string>; accepted: boolean };
export type CallReview = {
  outcome: ProspectActivityOutcome | "do_not_contact";
  summary: string;
  learned: string;
  toConfirm: string;
  nextAction: string;
  callbackAt: string | null;
  proposals: CallProposal[];
  followUpDraft: string;
};
export type CallSuggestion = { id: string; scenarioId: string; situation: string; phrase: string; question: string; basedOnChoiceRevision: number; createdAt: string; latencyMs?: number };
export type CallMeetilyBinding = { meetingId: string; recordingId: string | null };
export type CallSelectedPrompt = { scenarioId: string; phrase: string; question: string };
export type CallSession = {
  id: string;
  prospectId: string;
  contactId: string;
  revision: number;
  status: "preparing" | "active" | "closed";
  playbook: CallPlaybook;
  preparation: CallPreparation;
  scenarioId: string;
  scenarioHistory: string[];
  pinnedPhrase: string | null;
  /** Undefined/null preserves the legacy scenario question; an empty string suppresses it. */
  pinnedQuestion?: string | null;
  /** A formulation explicitly chosen by the operator; new speech never replaces it. */
  selectedPrompt?: CallSelectedPrompt | null;
  choiceRevision: number;
  askedQuestions: string[];
  notes: string;
  review: CallReview;
  reviewEdited: boolean;
  segments: CallSegment[];
  suggestions: CallSuggestion[];
  meetily: CallMeetilyBinding | null;
  activityId: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  closedAt: string | null;
  retentionUntil: string;
};
export type CallSessionPatch = {
  expectedRevision: number;
  status?: "preparing" | "active";
  preparation?: CallPreparation;
  scenarioId?: string;
  goBack?: boolean;
  pinnedPhrase?: string | null;
  pinnedQuestion?: string | null;
  selectedPrompt?: CallSelectedPrompt | null;
  askedQuestions?: string[];
  notes?: string;
  review?: CallReview;
  meetily?: CallMeetilyBinding | null;
  segmentRoles?: Record<string, CallSegment["speakerRole"]>;
};
export type TranscriptImport = { format: "text" | "json" | "srt" | "vtt"; text: string; sourceId?: string; eventId?: string; meetingId?: string; reconcile?: boolean };
