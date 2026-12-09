import "server-only";

/** Server-side switches: UI availability never starts an ingestion worker. */
export function foncierUiEnabled(environment: Record<string, string | undefined> = process.env): boolean {
  return environment.FEATURE_FONCIER_ENABLED === "1";
}

export function foncierIngestionEnabled(environment: Record<string, string | undefined> = process.env): boolean {
  return environment.FEATURE_FONCIER_INGESTION_ENABLED === "1";
}
