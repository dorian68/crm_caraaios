import { z } from "zod";

export const sourcingPreparationSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(180),
  includeSurplus: z.boolean().default(false),
  maxCompanies: z.number().int().min(1).max(10_000).optional(),
  campaign: z.enum(["auto", "A", "B"]).default("auto"),
  apify: z.object({
    maxBudgetCents: z.number().int().min(5).max(5_000_000),
    perCompanyCents: z.number().int().min(5).max(500).default(15),
    maxProfiles: z.number().int().min(1).max(100).default(25),
  }).strict().refine(
    ({ maxBudgetCents, perCompanyCents }) => maxBudgetCents >= perCompanyCents,
    { path: ["maxBudgetCents"], message: "Le budget doit couvrir au moins une collecte." },
  ).optional(),
}).strict();

export type SourcingPreparationRequest = z.output<typeof sourcingPreparationSchema>;
export type SourcingPreparation = {
  id: string;
  sourcingRunId: string;
  state: "pending" | "enqueued";
  createdAt: string;
  counts: {
    eligible: number;
    alreadyAssigned: number;
    alreadyInCrm?: number;
    deferred: number;
    planned: number;
    enqueued: number;
    deduplicated: number;
  };
  budget: {
    apifyLimitCents: number;
    apifyAllocatedCents: number;
    companiesWithDiscovery: number;
  };
  batches: Array<{
    position: number;
    companyCount: number;
    enqueuedCompanyCount: number;
    jobId: string | null;
    apifyLimitCents: number;
  }>;
  canSend: false;
};
