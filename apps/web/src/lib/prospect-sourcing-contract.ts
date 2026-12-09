import { z } from "zod";

export const sourcingTerritories = ["971", "972", "973", "all"] as const;
export const sourcingClassifications = ["target", "surplus", "outside", "uncertain", "existing"] as const;
export const sourcingPublicFeeds = [
  "agence_bio", "hve", "decp", "alim_confiance", "ademe_syderep", "rge", "icpe", "transport_routier", "formation_pro",
] as const;
export const sourcingPublicFeedLabels = {
  agence_bio: "Agence Bio",
  hve: "Haute valeur environnementale",
  decp: "Marchés publics (DECP)",
  alim_confiance: "Alim’confiance",
  ademe_syderep: "ADEME (SYDEREP, emballages et papiers)",
  rge: "Entreprises qualifiées RGE",
  icpe: "Sites industriels (Géorisques ICPE)",
  transport_routier: "Registre des transporteurs",
  formation_pro: "Organismes de formation",
};
export const sourcingRequestSchema = z.object({
  name: z.string().trim().min(1).max(140),
  territory: z.enum(sourcingTerritories),
  activityCodes: z.array(z.string().trim().toUpperCase()
    .regex(/^\d{2}(?:\.?\d{1,2}|\.?\d{2}[A-Z])?$/)
    .transform((value) => value.replace(".", ""))).max(40)
    .transform((values) => [...new Set(values)].sort()),
  employeeMin: z.number().int().min(0).max(1_000_000).optional(),
  employeeMax: z.number().int().min(0).max(1_000_000).optional(),
  targetCount: z.number().int().min(1).max(10_000),
  priorityFeeds: z.array(z.enum(sourcingPublicFeeds)).max(sourcingPublicFeeds.length)
    .transform((values) => [...new Set(values)].sort()).optional(),
}).strict().refine(
  ({ employeeMin, employeeMax }) => employeeMin === undefined || employeeMax === undefined || employeeMin <= employeeMax,
  { path: ["employeeMax"], message: "La borne maximale doit être supérieure ou égale à la borne minimale." },
);

export const createSourcingRunSchema = z.object({
  idempotencyKey: z.string().trim().min(1).max(180),
  request: sourcingRequestSchema,
}).strict();

export const sourcingPageSchema = z.object({
  classification: z.enum(sourcingClassifications).optional(),
  after: z.string().regex(/^\d{9}$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export type SourcingRequest = z.output<typeof sourcingRequestSchema>;
export type CreateSourcingRun = z.output<typeof createSourcingRunSchema>;
export type SourcingPage = z.output<typeof sourcingPageSchema>;
export type SourcingClassification = typeof sourcingClassifications[number];
export type SourcingTerritory = Exclude<typeof sourcingTerritories[number], "all">;
export type SourcingPublicFeed = typeof sourcingPublicFeeds[number];
export type SourcingReason = "criteria_met" | "target_quota_met" | "activity_missing"
  | "activity_outside" | "workforce_unknown" | "workforce_overlap" | "workforce_outside"
  | "crm_existing_identity" | "crm_existing_name_commune" | "crm_existing_name_domain" | "crm_ambiguous_identity"
  | "official_identity_unconfirmed";
export type SourcingFeedEvidence = {
  source: SourcingPublicFeed;
  observedAt: string;
  referenceDate: string | null;
  category: string;
  sourceType?: "discovery" | "trigger" | "context";
  claim: string;
  url: string;
  territory: SourcingTerritory | null;
  siret: string | null;
};
export type SourcingCrmMatch = {
  kind: "siren" | "name_commune" | "name_domain" | "ambiguous";
  companyId: string | null;
};
export type SourcingSource = {
  name: string;
  url: string;
  referenceDate: string | null;
  retrievedAt: string | null;
  priority?: { selected: SourcingPublicFeed[]; observedAt: string; siretMatches: number; candidates: number };
};
export type SourcingRun = {
  id: string;
  request: SourcingRequest;
  state: "running" | "target_reached" | "exhausted";
  createdAt: string;
  updatedAt: string;
  source: SourcingSource;
  counts: Record<Exclude<SourcingClassification, "existing"> | "total", number> & { existing?: number };
  targetReached: boolean;
  backgroundError?: string;
  noveltyPolicy?: "new_crm_only";
};
export type SourcingEntry = {
  siren: string;
  siret: string;
  companyName: string;
  city: string;
  territory: SourcingTerritory;
  establishmentCount: number;
  establishmentCountScope: "registry_coverage";
  classification: SourcingClassification;
  reasonCodes: SourcingReason[];
  crmCompanyId: string | null;
  crmMatch?: SourcingCrmMatch;
  companyAlias?: string | null;
  establishmentAlias?: string | null;
  companyInput: { companyId?: string; companyName: string; country: "France"; registrySiren: string; sourcingRunId: string };
  activityCode: string | null;
  establishmentActivityCode: string | null;
  workforce: {
    band: string | null;
    minimum: number | null;
    maximum: number | null;
    year: number | null;
    scope: "legal_unit";
  };
  sourceUrl: string;
  establishmentSourceUrl: string;
  referenceDate: string | null;
  feedEvidence?: SourcingFeedEvidence[];
};
