"use client";

import { createContext, useContext } from "react";
import type { TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import type { WebEnrichmentActivity, WebEnrichmentMode } from "@/lib/prospect-web-enrichment-contract";

export type EnrichmentTarget = {
  key: string;
  companyName: string;
  prospectId?: string;
  ensureProspect?: () => Promise<TrackedProspect>;
  refresh?: boolean;
  website?: string;
  mode: WebEnrichmentMode;
};

export type EnrichmentReviewTarget = { prospectId: string; companyName: string; mode: WebEnrichmentMode };
type AppliedListener = (prospect: TrackedProspect) => void;

export const webEnrichmentUrl = (id: string, mode?: WebEnrichmentMode) => `/api/prospect-factory/crm/prospects/${encodeURIComponent(id)}/web-enrichment${mode ? `?mode=${mode}` : ""}`;
export const prospectDetailUrl = (id: string) => `/api/prospect-factory/crm/prospects/${encodeURIComponent(id)}`;
export const enrichmentTaskKey = (id: string, mode: WebEnrichmentMode) => `${id}:${mode}`;

export const ProspectEnrichmentContext = createContext<{
  activity: WebEnrichmentActivity[];
  pendingKeys: string[];
  start: (target: EnrichmentTarget) => void;
  showActivity: () => void;
  showResults: (target: EnrichmentReviewTarget) => void;
  subscribeApplied: (prospectId: string, listener: AppliedListener) => () => void;
} | null>(null);

export function useProspectEnrichment() {
  const context = useContext(ProspectEnrichmentContext);
  if (!context) throw new Error("ProspectEnrichmentProvider is required.");
  return context;
}
