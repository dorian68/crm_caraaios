import { z } from "zod";
import { FONCIER_BUILDING_STATES, FONCIER_QUALIFICATION_STATUSES, FONCIER_SOURCE_STATUSES, FONCIER_SOURCES, FONCIER_VERIFICATION_STATUSES } from "./foncier-contract";

const commune = z.string().regex(/^971\d{2}$/);
export const foncierId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const booleanQuery = z.enum(["true", "false"]).transform(value => value === "true");
const amount = z.coerce.number().finite().min(0).max(1_000_000_000);
const bbox = z.string().max(150).transform(value => value.split(",").map(Number)).refine(value => value.length === 4 && value.every(Number.isFinite) && value[0] >= -180 && value[2] <= 180 && value[1] >= -90 && value[3] <= 90 && value[0] < value[2] && value[1] < value[3], "Emprise géographique invalide.").transform(value => value as [number, number, number, number]);
export const foncierSearchSchema = z.object({
  bbox, zoom: z.coerce.number().finite().min(0).max(24).default(12),
  commune: z.string().max(300).default("").refine(value => !value || value.split(",").every(code => commune.safeParse(code).success), "Codes INSEE invalides."),
  minArea: amount.optional(), maxArea: amount.optional(), buildingState: z.enum(FONCIER_BUILDING_STATES).optional(),
  maxBuiltRatio: z.coerce.number().finite().min(0).max(1).optional(), zone: z.string().trim().min(1).max(120).optional(),
  risk: z.enum(["intersecting", "unknown"]).optional(), friche: booleanQuery.optional(), authorization: booleanQuery.optional(),
  qualification: z.enum([...FONCIER_QUALIFICATION_STATUSES, "followed", "untracked"]).optional(), coverage: z.enum([...FONCIER_SOURCE_STATUSES, "unknown"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200), offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
}).strict().refine(value => value.minArea === undefined || value.maxArea === undefined || value.minArea <= value.maxArea, "Surface maximale inférieure à la surface minimale.");
export const foncierTransactionSchema = z.object({ commune: commune.optional(), parcelId: foncierId.optional(), bbox: bbox.optional(), from: z.string().date().optional(), to: z.string().date().optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }).strict().refine(value => !value.from || !value.to || value.from <= value.to, "Période invalide.");
export const foncierVacancySchema = z.object({
  commune: commune.optional(), year: z.coerce.number().int().min(1900).max(2200).optional(),
  search: z.string().trim().max(120).optional(), bbox: bbox.optional(),
  zoom: z.coerce.number().finite().min(0).max(24).default(12),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0)
}).strict();
export const foncierAddSchema = z.object({ parcelId: foncierId }).strict();
export const foncierProspectListSchema = z.object({ parcelId: foncierId.optional(), status: z.enum(FONCIER_QUALIFICATION_STATUSES).optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }).strict();
export const foncierProspectPatchSchema = z.object({
  expectedVersion: z.number().int().positive(), status: z.enum(FONCIER_QUALIFICATION_STATUSES).optional(), notes: z.string().max(20000).optional(), nextActionAt: z.string().datetime({ offset: true }).nullable().optional(),
  propertyVerification: z.enum(FONCIER_VERIFICATION_STATUSES).optional(), indivisionVerification: z.enum(FONCIER_VERIFICATION_STATUSES).optional(),
  evidence: z.array(z.object({ title: z.string().trim().min(1).max(300), url: z.string().url().max(2048).refine(value => /^https?:\/\//i.test(value)).nullable(), date: z.string().date().nullable() }).strict()).max(20).optional()
}).strict().refine(value => Object.keys(value).some(key => key !== "expectedVersion"), "Aucune modification fournie.");
export const foncierImportSchema = z.object({ source: z.enum([...FONCIER_SOURCES, "all"]), commune: commune, action: z.enum(["import", "recalculate"]).default("import") }).strict();
