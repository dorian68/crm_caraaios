import { z } from "zod";
import type { CallPlaybook } from "./cold-call-contract";
import type { KnowledgeBlock, KnowledgeBlockRef } from "./commercial-knowledge-contract";

export const COMMERCIAL_CHANNELS = ["cold_call", "cold_email", "follow_up"] as const;
export type CommercialChannel = typeof COMMERCIAL_CHANNELS[number];
export const commercialPlaybookSchema = z.object({
  id: z.string().min(1).max(100), version: z.number().int().positive(), name: z.string().min(1).max(200), objective: z.string().max(3000), persona: z.string().max(2000), createdAt: z.string().datetime(),
  scenarios: z.array(z.object({ id: z.string().min(1).max(100), name: z.string().min(1).max(200), stage: z.string().max(200), conditions: z.string().max(2000), phrase: z.string().max(3000), question: z.string().max(1000), collect: z.array(z.string().max(500)).max(30), transitions: z.array(z.string().max(100)).max(30), outcomes: z.array(z.string().max(100)).max(30), evidence: z.array(z.string().max(2000)).max(30) }).strict()).min(1).max(60)
}).strict();
export const commercialClaimSchema = z.object({ text: z.string().trim().min(1).max(3000), blockId: z.string().min(1).max(100), excerpt: z.string().trim().min(1).max(8000) }).strict();
export const commercialOutputSchema = z.object({ subject: z.string().max(300), body: z.string().max(15000), nextStep: z.string().max(2000), playbook: commercialPlaybookSchema.optional(), claims: z.array(commercialClaimSchema).max(60).default([]) }).strict();
export type CommercialOutput = z.infer<typeof commercialOutputSchema>;
export const commercialGenerateSchema = z.object({
  requestId: z.string().trim().min(1).max(180),
  channel: z.enum(COMMERCIAL_CHANNELS),
  blockRefs: z.array(z.object({ blockId: z.string().min(1).max(100), version: z.number().int().min(1) }).strict()).min(3).max(24),
  prospectId: z.string().uuid().optional(), contactId: z.string().uuid().optional(),
  objective: z.string().trim().min(3).max(2000), mode: z.enum(["template", "ai"]).default("template")
}).strict();
export type CommercialGenerationInput = z.infer<typeof commercialGenerateSchema>;
export const commercialAutomaticSchema = z.object({
  requestId: z.string().trim().min(1).max(180), channel: z.enum(COMMERCIAL_CHANNELS),
  objective: z.string().trim().min(3).max(2000).optional(),
  prospectId: z.string().uuid().optional(), contactId: z.string().uuid().optional(),
  offerKey: z.string().trim().min(1).max(180).optional()
}).strict();
export type CommercialAutomaticInput = z.infer<typeof commercialAutomaticSchema>;
export const commercialAssemblyPlanSchema = z.object({
  objective: z.string().trim().min(3).max(2000), rationale: z.string().trim().min(3).max(3000),
  selections: z.array(z.object({ blockId: z.string().min(1).max(100), version: z.number().int().min(1), reason: z.string().trim().min(3).max(1000) }).strict()).min(3).max(24)
}).strict();
export type CommercialAssemblyPlan = z.infer<typeof commercialAssemblyPlanSchema>;
export type CommercialAutomaticAssembly = {
  mode: "automatic"; rationale: string; selections: CommercialAssemblyPlan["selections"];
  pendingApprovalRefs: KnowledgeBlockRef[]; plannedAt: string; plannerLatencyMs: number; approvedAt?: string;
};
export const commercialUpdateSchema = z.object({ expectedVersion: z.number().int().min(1), title: z.string().trim().min(1).max(220).optional(), output: commercialOutputSchema.optional() }).strict().refine(v => v.title !== undefined || v.output !== undefined, "Aucune modification fournie.");
export type CommercialReview = { blockers: string[]; warnings: string[]; usedBlockIds: string[] };
export type CommercialProspectContext = {
  id: string; companyName: string; version: number;
  contact: { id: string; name: string; title: string | null } | null;
  observedFacts: Array<{ text: string; source: string | null }>;
  hypotheses: string[];
  recentExchanges: Array<{ id: string; type: string; direction: string | null; occurredAt: string; body: string }>;
};
export type CommercialSnapshot = {
  blocks: KnowledgeBlock[];
  documents: Array<{ id: string; version: number; title: string; hash: string; excerpts: string[] }>;
  prospect: CommercialProspectContext | null;
};
export type CommercialApplication = { playbookId?: string; playbookVersion?: number; emailDraftId?: string; prospectId?: string; appliedAt: string };
export type CommercialAsset = {
  id: string; version: number; title: string; channel: CommercialChannel; mode: "template" | "ai";
  state: "draft" | "applied"; objective: string;
  blockRefs: KnowledgeBlockRef[];
  snapshot: CommercialSnapshot;
  output: CommercialOutput;
  review: CommercialReview;
  application: CommercialApplication | null;
  createdAt: string; updatedAt: string;
  modelAttempts?: number;
  assembly?: CommercialAutomaticAssembly;
};
export type CommercialAssetSummary = Pick<CommercialAsset, "id" | "version" | "title" | "channel" | "state" | "updatedAt">;
export type CommercialGenerationSettings = { configured: boolean; provider: "codex_cli"; templateAvailable: true; message: string };
export type CommercialGenerationResult = { asset: CommercialAsset; settings: CommercialGenerationSettings };
export type CommercialPlaybook = CallPlaybook;
