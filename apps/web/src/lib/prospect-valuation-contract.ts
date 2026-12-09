import { z } from "zod";
import type { ProspectQualificationStatus } from "./prospect-factory-crm-contract";
import type { SalesOfferFamily } from "./sales-offers";

export const VALUATION_OPEN_STATUSES = ["to_qualify", "qualified", "to_contact", "contacted", "in_conversation", "opportunity"] as const;
export type ValuationOpenStatus = typeof VALUATION_OPEN_STATUSES[number];
export type ValuationOfferEconomics = {
  oneTimeRevenue: number; deliveryDays: number; recurringEligible: boolean;
  source: "document" | "modelling_proxy" | "user_assumption"; note: string;
};
export type ValuationParameters = {
  horizonMonths: number; internalDayCost: number | null; workingDaysPerMonth: number;
  signatureDelayMonths: number; presalesDaysPerProspect: number; presalesCashPerProspect: number; perWinCashCost: number;
  stagePriors: Record<ValuationOpenStatus, number>; stageConcentration: number;
  offerWeights: Record<string, number>; economics: Record<string, ValuationOfferEconomics>;
  recurringAttachProbability: number; recurringChurnMonthly: number; recurringForecastMonths: number;
  recurring: Record<SalesOfferFamily, { monthlyRevenue: number; monthlyDeliveryDays: number; note: string }>;
  simulations: number; seed: number; sensitivityDayCosts: number[];
};
export type ValuationSettings = ValuationParameters & { version: number; updatedAt: string };
export type ProspectValuationOverride = {
  version: number; probability: number | null; family: SalesOfferFamily | null;
  offerWeights: Record<string, number> | null; presalesDays: number | null;
  economics: Record<string, { oneTimeRevenue?: number; deliveryDays?: number }> | null;
};
export type ValuationAccountInput = {
  id: string; companyName: string; status: ProspectQualificationStatus; territory: string; country: string;
  owner: string | null; manualProbability: number | null; manualPotential: number | null;
  expectedCloseAt: string | null; employeeRange: string | null; employeeCountEstimate: number | null;
  businessSummary: string | null; offerHypothesis: string | null; notes: string; activityDetail: string | null;
  operationalSignals: string[]; icpName: string | null; override?: ProspectValuationOverride;
};
export type ValuationScenario = {
  offerId: string; offerName: string; weight: number; oneTimeRevenue: number; deliveryDays: number;
  recognizedFraction: number; recurringMonthsAvailable: number; expectedRecurringMonths: number;
  conditionalRevenue: number; conditionalDeliveryDays: number;
  economicsSource: ValuationOfferEconomics["source"]; note: string;
};
export type ValuationQuantiles = { p5: number; p50: number; p95: number };
export type ValuationAffinePnl = { intercept: number; dayCostSlope: number; breakEvenDayCost: number | null };
export type ProspectValuation = {
  id: string; companyName: string; status: ProspectQualificationStatus; owner: string | null;
  eligible: boolean; family: SalesOfferFamily; matchLevel: "low" | "medium" | "high";
  reasons: string[]; assumptions: string[]; manualPotential: number | null;
  employeeBounds: { min: number; max: number | null; source: string } | null;
  pWin: number; pWin12Months: number; probabilitySource: "crm_manual" | "stage_prior" | "override" | "excluded";
  probabilityGroup: string | null; signatureDelayMonths: number;
  scenarios: ValuationScenario[]; conditionalRevenue: number; conditionalDeliveryDays: number;
  expectedRevenue: number; expectedDeliveryDays: number; presalesDays: number; expectedTotalDays: number;
  expectedPnl: number | null; affinePnl: ValuationAffinePnl;
  revenueVariance: number; pnlVariance: number | null;
  revenueRange: ValuationQuantiles; pnlRange: ValuationQuantiles | null;
  override: ProspectValuationOverride;
};
export type ValuationDistribution = {
  simulations: number; seed: number; method: string;
  revenue: ValuationQuantiles & { mean: number; standardError: number; exactMean: number; exactStandardDeviation: number };
  pnl: (ValuationQuantiles & { mean: number; standardError: number; exactMean: number; exactStandardDeviation: number; probabilityOfLoss: number }) | null;
  expectedWins: number; empiricalMeanWins: number;
  histogram: { revenue: Array<{ lower: number; upper: number; count: number }>; pnl: Array<{ lower: number; upper: number; count: number }> | null };
};
export type ValuationTotals = {
  accountCount: number; eligibleCount: number; excludedCount: number; wonAccountCount: number;
  expectedWins: number; expectedRevenue: number; expectedDeliveryDays: number; presalesDays: number; expectedTotalDays: number;
  expectedPnl: number | null; affinePnl: ValuationAffinePnl;
  manualPotentialKnownCount: number; manualPotentialTotal: number;
};
export type ProspectValuationResponse = {
  asOf: string; horizonEnd: string; settings: ValuationSettings;
  prospects: ProspectValuation[]; totals: ValuationTotals; distribution: ValuationDistribution;
  sensitivity: Array<{ dayCost: number; expectedPnl: number; p5: number; p50: number; p95: number; probabilityOfLoss: number }>;
  coverage: { manualProbabilityCount: number; stagePriorCount: number; proxyEconomicsCount: number; structuredSignalsCount: number; employeeBoundsCount: number; textContextCount: number };
  assumptions: string[];
};

const nonnegative = z.number().finite().min(0);
const probability = z.number().finite().min(0).max(1);
const weights = z.record(z.string().min(1).max(120), nonnegative.max(1_000_000));
export const valuationEconomicsSchema = z.object({ oneTimeRevenue: nonnegative.max(1_000_000_000), deliveryDays: nonnegative.max(1_000), recurringEligible: z.boolean(), source: z.enum(["document", "modelling_proxy", "user_assumption"]), note: z.string().max(4_000) }).strict();
export const valuationParametersSchema = z.object({
  horizonMonths: z.number().int().min(1).max(36), internalDayCost: nonnegative.max(100_000).nullable(), workingDaysPerMonth: z.number().finite().min(1).max(31),
  signatureDelayMonths: nonnegative.max(36), presalesDaysPerProspect: nonnegative.max(100), presalesCashPerProspect: nonnegative.max(1_000_000), perWinCashCost: nonnegative.max(1_000_000),
  stagePriors: z.object({ to_qualify: probability, qualified: probability, to_contact: probability, contacted: probability, in_conversation: probability, opportunity: probability }).strict(),
  stageConcentration: z.number().finite().min(0.1).max(100_000), offerWeights: weights,
  economics: z.record(z.string().min(1).max(120), valuationEconomicsSchema),
  recurringAttachProbability: probability, recurringChurnMonthly: probability, recurringForecastMonths: z.number().int().min(0).max(36),
  recurring: z.object({
    reporting_operations: z.object({ monthlyRevenue: nonnegative.max(1_000_000), monthlyDeliveryDays: nonnegative.max(100), note: z.string().max(4_000) }).strict(),
    guadeloupe: z.object({ monthlyRevenue: nonnegative.max(1_000_000), monthlyDeliveryDays: nonnegative.max(100), note: z.string().max(4_000) }).strict()
  }).strict(),
  simulations: z.number().int().min(256).max(8_192), seed: z.number().int().min(0).max(4_294_967_295),
  sensitivityDayCosts: z.array(nonnegative.max(100_000)).min(1).max(12)
}).strict();
export const patchValuationSettingsSchema = z.object({ expectedVersion: z.number().int().positive(), settings: valuationParametersSchema.partial().refine((value) => Object.keys(value).length > 0, "Aucun paramètre à modifier.") }).strict();
export const patchProspectValuationSchema = z.object({
  expectedVersion: z.number().int().min(0),
  override: z.object({ probability: probability.nullable().optional(), family: z.enum(["reporting_operations", "guadeloupe"]).nullable().optional(),
    offerWeights: weights.nullable().optional(), presalesDays: nonnegative.max(100).nullable().optional(),
    economics: z.record(z.string().min(1).max(120), z.object({ oneTimeRevenue: nonnegative.max(1_000_000_000).optional(), deliveryDays: nonnegative.max(1_000).optional() }).strict()).nullable().optional()
  }).strict().refine((value) => Object.keys(value).length > 0, "Aucune hypothèse à modifier.")
}).strict();
