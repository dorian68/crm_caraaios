import "server-only";

import type { CvIntent, CvMarketProfile, MarketRecommendation } from "@/lib/cv-market-intelligence";
import {
  CV_MARKET_SCORING_VERSION,
  CV_MARKET_SCHEMA_VERSION,
  CV_MARKET_TAXONOMY_VERSION
} from "@/lib/cv-market-intelligence";

export type CvMarketRunStatus =
  | "received"
  | "validating"
  | "extracting"
  | "awaiting_user_confirmation"
  | "planning_queries"
  | "retrieving_candidates"
  | "loading_company_profiles"
  | "computing_features"
  | "ranking"
  | "generating_explanations"
  | "ready"
  | "ready_with_abstentions"
  | "retryable_error"
  | "queued_retry"
  | "failed_with_reason"
  | "deleted";

export type CvMarketFeedbackLabel =
  | "useful"
  | "not_relevant"
  | "wrong_company"
  | "unsupported_claim"
  | "outdated_source"
  | "other";

export type CvMarketRun = {
  runId: string;
  profileId: string;
  workspaceId: string | null;
  status: CvMarketRunStatus;
  profile: CvMarketProfile;
  recommendations: MarketRecommendation[];
  intent: CvIntent | null;
  filters: {
    sector: string | null;
    commune: string | null;
    radiusKm: number | null;
    workMode: string[];
    contractTypes: string[];
    languages: string[];
  };
  metadata: {
    schemaVersion: string;
    taxonomyVersion: string;
    scoringVersion: string;
    generatedAt: string | null;
    sourceSnapshots: string[];
    privacy: {
      rawCvStored: false;
      rawCvLogged: false;
      embeddingStored: false;
      retention: "ephemeral-until-expiry";
    };
    error: string | null;
    latencyMs: number | null;
  };
  feedback: Array<{
    recommendationId: string;
    label: CvMarketFeedbackLabel;
    detail: string | null;
    createdAt: string;
  }>;
  expiresAt: number;
};

const runStore = new Map<string, CvMarketRun>();
const profileToRun = new Map<string, string>();
const RUN_TTL_MS = 30 * 60 * 1000;

function purgeExpired() {
  const now = Date.now();
  for (const [runId, run] of runStore) {
    if (run.expiresAt <= now) {
      runStore.delete(runId);
      profileToRun.delete(run.profileId);
    }
  }
}

function id(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

export function createCvMarketRun(input: {
  profile: CvMarketProfile;
  workspaceId?: string | null;
  intent?: CvIntent | null;
}) {
  purgeExpired();
  const runId = id("cvm");
  const profileId = id("cvp");
  const profile: CvMarketProfile = {
    ...input.profile,
    profileId,
    schemaVersion: CV_MARKET_SCHEMA_VERSION,
    intent: input.intent ?? null,
    privacy: "profil structuré dérivé localement; texte CV non conservé"
  };
  const run: CvMarketRun = {
    runId,
    profileId,
    workspaceId: input.workspaceId ?? null,
    status: "awaiting_user_confirmation",
    profile,
    recommendations: [],
    intent: input.intent ?? null,
    filters: { sector: null, commune: null, radiusKm: null, workMode: [], contractTypes: [], languages: [] },
    metadata: {
      schemaVersion: CV_MARKET_SCHEMA_VERSION,
      taxonomyVersion: CV_MARKET_TAXONOMY_VERSION,
      scoringVersion: CV_MARKET_SCORING_VERSION,
      generatedAt: null,
      sourceSnapshots: [],
      privacy: { rawCvStored: false, rawCvLogged: false, embeddingStored: false, retention: "ephemeral-until-expiry" },
      error: null,
      latencyMs: null
    },
    feedback: [],
    expiresAt: Date.now() + RUN_TTL_MS
  };
  runStore.set(runId, run);
  profileToRun.set(profileId, runId);
  return run;
}

export function getCvMarketRun(runId: string) {
  purgeExpired();
  return runStore.get(runId) ?? null;
}

export function updateCvMarketRun(runId: string, patch: Partial<Pick<CvMarketRun, "status" | "profile" | "recommendations" | "intent" | "filters" | "metadata">>) {
  const run = getCvMarketRun(runId);
  if (!run) return null;
  Object.assign(run, patch);
  return run;
}

export function deleteCvMarketProfile(profileId: string) {
  purgeExpired();
  const runId = profileToRun.get(profileId);
  if (!runId) return false;
  const run = runStore.get(runId);
  if (run) {
    run.status = "deleted";
    run.recommendations = [];
    run.feedback = [];
    run.metadata = { ...run.metadata, generatedAt: null };
  }
  runStore.delete(runId);
  profileToRun.delete(profileId);
  return true;
}

export function addCvMarketFeedback(input: {
  runId: string;
  recommendationId: string;
  label: CvMarketFeedbackLabel;
  detail?: string | null;
}) {
  const run = getCvMarketRun(input.runId);
  if (!run) return null;
  const feedback = {
    recommendationId: input.recommendationId,
    label: input.label,
    detail: input.detail?.trim().slice(0, 500) || null,
    createdAt: new Date().toISOString()
  };
  run.feedback.push(feedback);
  return feedback;
}
