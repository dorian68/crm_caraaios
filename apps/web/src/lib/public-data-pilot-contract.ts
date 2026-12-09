export type PublicDataSource = "tourism" | "dila";
export type PublicDataPilotMode = "off" | "shadow" | "pilot" | "serve";
export type PublicDataCandidate = {
  id: string;
  source: PublicDataSource;
  sourceRecordKey: string;
  fingerprint: string;
  name: string;
  siren: string | null;
  siret: string | null;
  commune: string;
  communeCode: string;
  postalCode: string | null;
  address: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  emailClassification: "functional" | "withheld" | "absent";
  activity: string;
  details: {
    accommodationType?: string | null;
    classification?: string | null;
    capacityPersons?: number | null;
    roomCount?: number | null;
    unitCount?: number | null;
    classificationDate?: string | null;
    classificationExtended?: boolean;
    functionalEmailCount?: number;
    publishedEmailCount?: number;
  };
  sourceUrl: string;
  datasetId: string;
  resourceId: string | null;
  sourceUpdatedAt: string | null;
  observedAt: string;
  sourceVersion: string;
  payloadHash: string;
  parserVersion: string;
  importRunId: string;
  license: string;
  licenseUrl: string;
  matchStatus: "exact" | "unresolved" | "conflict";
};

export type PublicDataCandidatePage = {
  items: PublicDataCandidate[];
  total: number;
  limit: number;
  offset: number;
  generation: string | null;
  availability: "available" | "unavailable";
  sourceCounts: Record<PublicDataSource, number>;
};

export type PublicDataPilotManifest = {
  schemaVersion: 1;
  generation: string;
  database: string;
  sha256: string;
  createdAt: string;
  importRunId: string;
  inputHash: string;
  counts: Record<PublicDataSource, number>;
  previous: Omit<PublicDataPilotManifest, "previous"> | null;
};
