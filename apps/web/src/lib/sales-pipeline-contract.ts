import { z } from "zod";
import type { SalesOffer } from "./sales-offers";

export const SALES_STAGES = ["qualification", "discovery", "proposal", "negotiation", "won", "lost"] as const;
export type SalesStage = (typeof SALES_STAGES)[number];
export const SALES_STAGE_LABELS: Record<SalesStage, string> = {
  qualification: "Besoin qualifié", discovery: "Découverte", proposal: "Proposition", negotiation: "Négociation", won: "Gagnée", lost: "Perdue"
};
export const SALES_OPEN_STAGES = SALES_STAGES.slice(0, 4) as SalesStage[];
export type SalesDeal = {
  id: string; accountId: string; accountName: string; name: string; description: string;
  offerId: string | null; stage: SalesStage; owner: string | null;
  /** Estimated total contractual value, EUR excluding tax. Never mixed with monthly revenue. */
  amount: number | null; probability: number | null; finalSignedAmount: number | null;
  oneTimeAmount: number | null; monthlyAmount: number | null; durationMonths: number | null;
  expectedCloseAt: string | null; actualClosedAt: string | null;
  nextActionAt: string | null; nextActionLabel: string | null;
  lastCommercialActivityAt: string | null; lostReason: string | null;
  createdAt: string; openedAt: string | null; updatedAt: string; stageEnteredAt: string; version: number;
  /** Legacy mappings do not pretend that prior stage history was observed. */
  historyStartAt: string; origin: "manual" | "map" | "legacy";
};
export type SalesPipelineEvent = {
  id: string; dealId: string; type: "created" | "updated" | "activity" | "imported" | "archived";
  occurredAt: string; actorId: string | null; actorRole: string;
  before: SalesDeal | null; after: SalesDeal; changedFields: string[];
  note: string | null;
};
export type SalesPipelineMetrics = {
  openCount: number; pipelineValue: number; weightedPipelineValue: number;
  amountKnownCount: number; weightedKnownCount: number;
  wonCount: number; lostCount: number; wonValue: number; wonAmountKnownCount: number;
  winRate: number | null; averageWonValue: number | null; averageCycleDays: number | null;
  cycleSampleCount: number; atRiskCount: number;
};
export type SalesPipelineRisk = {
  dealId: string; accountName: string; name: string;
  reasons: Array<"no_next_action" | "overdue_action" | "overdue_close" | "stale_activity" | "stalled_stage">;
  nextAction: string;
};
export type SalesPipelineConversion = {
  fromStage: SalesStage; toStage: SalesStage; entered: number; converted: number;
  rate: number | null; pending: number;
};
export type SalesPipelineFilters = { from?: string; to?: string; owner?: string; offerId?: string; accountId?: string; stage?: SalesStage };
export type SalesPipelineResponse = {
  asOf: string; period: { from: string; to: string };
  deals: SalesDeal[]; offers: SalesOffer[];
  metrics: SalesPipelineMetrics;
  stages: Array<{ stage: SalesStage; label: string; count: number; amount: number; amountKnownCount: number }>;
  conversions: SalesPipelineConversion[];
  trend: Array<{ date: string; pipelineValue: number; weightedPipelineValue: number; openCount: number }>;
  risks: SalesPipelineRisk[];
  legacy: { accountCount: number; knownValue: number; accounts: Array<{ accountId: string; accountName: string; amount: number | null; status: string; reason: string; version: number; canImport: boolean }> };
  filterOptions: { owners: string[]; accounts: Array<{ id: string; name: string }>; opportunities: Array<{ id: string; accountId: string; name: string }> };
  methodology: { conversion: string; trend: string; currency: "EUR"; amounts: string; staleDays: number; stalledDays: number };
};

const nullableText = (max: number) => z.string().trim().min(1).max(max).nullable();
const money = z.number().finite().min(0).max(1_000_000_000).nullable();
const date = z.string().datetime({ offset: true }).nullable();
const fields = z.object({
  name: z.string().trim().min(1).max(240), description: z.string().max(20_000),
  offerId: nullableText(120), stage: z.enum(SALES_STAGES), owner: nullableText(240),
  amount: money, probability: z.number().finite().min(0).max(100).nullable(), finalSignedAmount: money,
  oneTimeAmount: money, monthlyAmount: money, durationMonths: z.number().int().min(1).max(120).nullable(),
  expectedCloseAt: date, actualClosedAt: date, nextActionAt: date, nextActionLabel: nullableText(2_000),
  lastCommercialActivityAt: date, lostReason: nullableText(2_000)
}).strict();
export const createSalesDealSchema = fields.partial().extend({
  accountId: z.string().uuid(), opportunityId: z.string().uuid().optional(),
  openedAt: z.string().datetime({ offset: true }).optional(),
  name: fields.shape.name, idempotencyKey: z.string().trim().min(8).max(160).optional()
}).strict();
export const patchSalesDealSchema = fields.partial().extend({
  expectedVersion: z.number().int().positive(), note: nullableText(2_000).optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional()
}).strict().refine((value) => Object.keys(value).some((key) => !["expectedVersion", "note", "idempotencyKey"].includes(key)), "Aucun champ à modifier.");
export const pipelineActivitySchema = z.object({
  expectedVersion: z.number().int().positive(), occurredAt: z.string().datetime({ offset: true }).optional(),
  note: z.string().trim().min(1).max(2_000),
  nextActionAt: date.optional(), nextActionLabel: nullableText(2_000).optional(),
  idempotencyKey: z.string().trim().min(8).max(160).optional()
}).strict();
export type CreateSalesDealInput = z.infer<typeof createSalesDealSchema>;
export type PatchSalesDealInput = z.infer<typeof patchSalesDealSchema>;
export type SalesPipelineActivityInput = z.infer<typeof pipelineActivitySchema>;
