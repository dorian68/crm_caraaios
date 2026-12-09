export const FONCIER_PRICE_LAND_CULTURES = ["AB", "T", "P", "S"] as const;
export type FoncierPriceLandCulture = typeof FONCIER_PRICE_LAND_CULTURES[number];
export type FoncierPriceInput = {
  commune: string; assetType: "apartment" | "land"; surfaceM2: number;
  landCulture?: FoncierPriceLandCulture; limit: number; offset: number;
};
export type FoncierPriceStatus = "available" | "insufficient_data" | "data_not_loaded" | "configuration_required" | "inconsistent_data";
export type FoncierPriceComparable = {
  id: string; date: string; priceEur: number; surfaceM2: number; pricePerM2: number; parcelId: string;
  segment: string; deliveryId: string; sourceYear: number; vintage: string | null; resourceUrl: string | null;
};
export type FoncierPriceEstimate = {
  medianPricePerM2: number; p25PricePerM2: number; p75PricePerM2: number;
  medianValueEur: number; lowValueEur: number; highValueEur: number;
};
export type FoncierPriceSource = { deliveryId: string; year: number; vintage: string | null; resourceUrl: string | null; importedAt: string | null };
export type FoncierPriceResult = {
  status: FoncierPriceStatus;
  calculatedAt: string;
  subject: { communeCode: string; assetType: "apartment" | "land"; surfaceM2: number; landCulture: FoncierPriceLandCulture | null };
  estimate: FoncierPriceEstimate | null; comparables: FoncierPriceComparable[];
  comparableCount: number; totalCandidates: number; excludedCounts: Record<string, number>;
  minimumComparables: 5; limit: number; offset: number;
  method: {
    id: string; label: string; priceBasis: string;
    comparableSurfaceBasis: "surface_reelle_bati" | "surface_terrain";
    surfaceBand: { minM2: number; maxM2: number; minFactor: 0.5; maxFactor: 2 };
    quantileMethod: "linear-R7"; geography: "commune"; note: string;
  };
  coverage: { from: string | null; to: string | null; requestedYears: number[]; loadedYears: number[]; latestSaleDate: string | null; publicationId: string | null; importedAt: string | null };
  sources: FoncierPriceSource[]; message: string; limitations: string[];
};
