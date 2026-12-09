import type { Feature, FeatureCollection, Geometry } from "geojson";

export const FONCIER_SOURCES = ["cadastre", "rnb", "gpu", "georisques", "deal_pprn", "dvf", "cartofriches", "sitadel", "orthophoto", "lovac", "cangt_vacancy"] as const;
export type FoncierSourceCode = typeof FONCIER_SOURCES[number];
export const FONCIER_SOURCE_STATUSES = ["not_configured", "pending", "running", "available", "stale", "partial", "error", "out_of_coverage"] as const;
export type FoncierSourceStatus = typeof FONCIER_SOURCE_STATUSES[number];
export const FONCIER_BUILDING_STATES = ["unknown", "none", "present", "low"] as const;
export type FoncierBuildingState = typeof FONCIER_BUILDING_STATES[number];
export const FONCIER_QUALIFICATION_STATUSES = ["to_review", "researching", "to_contact", "contacted", "monitoring", "discarded"] as const;
export type FoncierQualificationStatus = typeof FONCIER_QUALIFICATION_STATUSES[number];
export const FONCIER_VERIFICATION_STATUSES = ["not_verified", "in_progress", "documented"] as const;
export type FoncierVerificationStatus = typeof FONCIER_VERIFICATION_STATUSES[number];
export type FoncierCommune = { code: string; nom: string; bbox: [number, number, number, number] | null };
export type FoncierCoverage = {
  completeness?: "available" | "partial" | "unknown";
  source: FoncierSourceCode; status: FoncierSourceStatus; versionId: string | null;
  vintage: string | null; importedAt: string | null; method: string | null; limitation: string | null;
};
export type FoncierSource = {
  completeness?: "available" | "partial" | "unknown";
  code: FoncierSourceCode; name: string; publisher: string; license: string; catalogUrl: string;
  resourceUrl: string | null; status: FoncierSourceStatus; vintage: string | null;
  importedAt: string | null; recordCount: number | null; limitation: string | null;
};
export type FoncierParcelProperties = {
  id: string; reference: string; communeCode: string; communeName: string;
  declaredAreaM2: number | null; geometricAreaM2: number; buildingState: FoncierBuildingState;
  buildingCount: number | null; builtAreaM2: number | null; builtRatio: number | null;
  versionId: string; calculatedAt: string | null;
};
export type FoncierParcelFeature = Feature<Geometry, FoncierParcelProperties>;
export type FoncierParcelSearch = FeatureCollection<Geometry, FoncierParcelProperties> & {
  metadata: { total: number; limit: number; offset: number; returned: number; truncated: boolean; requiresZoom: boolean; minZoom: number; available: boolean };
  sources: FoncierSource[];
};
export type FoncierObservation = {
  id: string; source: FoncierSourceCode; kind: string; method: string; scope: "parcel" | "commune";
  intersectionAreaM2: number | null; overlapRatio: number | null; versionId: string | null;
  properties: Record<string, unknown>; geometry?: Geometry | null;
  vintage?: string | null; importedAt?: string | null; resourceUrl?: string | null; calculatedAt?: string | null;
};
export type FoncierParcelDetail = {
  parcel: FoncierParcelFeature;
  observations: { zones: FoncierObservation[]; risks: FoncierObservation[]; transactions: FoncierObservation[]; friches: FoncierObservation[]; authorizations: FoncierObservation[]; buildings: FoncierObservation[] };
  coverage: FoncierCoverage[]; sources: FoncierSource[];
  calculation?: { id: string; method: string; computedAt: string | null; lowBuiltRatioThreshold: number | null; sourceVersions: Record<string, unknown> };
  vacancy?: { housing: FoncierHousingVacancy[]; commercial: FoncierCommercialVacancy[]; commercialTotal: number; commercialTruncated: boolean };
};
export type FoncierVacancyProvenance = {
  versionId: string; vintage: string | null; importedAt: string | null; resourceUrl: string | null; limitation: string;
};
export type FoncierHousingVacancy = FoncierVacancyProvenance & {
  communeCode: string; communeName: string; year: number;
  vacantCount: number | null; longVacantCount: number | null; privateHousingCount: number | null;
  privateHousingYear: number | null;
  secrecy: { vacantCount: boolean; longVacantCount: boolean; privateHousingCount: boolean };
};
export type FoncierCommercialVacancy = FoncierVacancyProvenance & {
  id: string; communeCode: string; communeName: string; year: number; address: string | null;
  invariant: string | null; categoryCode: string | null; categoryLabel: string | null;
  section: string | null; planNumber: string | null;
  parcelId: string | null; parcelReference: string | null;
  parcelBbox: [number, number, number, number] | null;
  parcelVersionId: string | null; parcelVintage: string | null;
  matchingMethod: string; matchingCheckedAt: string;
  matchQuality: "exact" | "partial_unique" | "ambiguous" | "unmatched"; matchCount: number;
};
export type FoncierVacancyMapProperties = { id: string; parcelId: string; reference: string; localCount: number; recordIds: string[] };
export type FoncierVacancySearch = {
  housing: FoncierHousingVacancy[];
  commercial: {
    records: FoncierCommercialVacancy[];
    map: FeatureCollection<Geometry, FoncierVacancyMapProperties>;
    total: number; limit: number; offset: number; matchedTotal: number; unmatchedTotal: number;
    year: number | null; availableYears: number[]; available: boolean;
    requiresZoom: boolean; listScope: "commune" | "department"; mapScope: "page_in_viewport";
    mapVisible: number;
  };
  sources: FoncierSource[];
};
export type FoncierEvidence = { title: string; url: string | null; date: string | null; author: string; restriction: "private_workspace"; recordedAt: string };
export type FoncierProspect = {
  id: string; parcelId: string; reference: string; communeCode: string; communeName: string;
  status: FoncierQualificationStatus; notes: string; nextActionAt: string | null;
  propertyVerification: FoncierVerificationStatus; indivisionVerification: FoncierVerificationStatus;
  evidence: FoncierEvidence[]; version: number; createdAt: string; updatedAt: string;
  sourceVersionId?: string;
};
export type FoncierTransaction = {
  id: string; versionId: string; date: string | null; nature: string | null; valueEur: number | null;
  parcelIds: string[]; properties: Record<string, unknown>; matchQuality: string;
};
