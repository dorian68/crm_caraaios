import { z } from "zod";

const identifier = z.string().min(1);
const timestamp = z.string().datetime({ offset: true });
const nullableText = z.string().nullable();
const httpUrl = nullableText.transform((value) => {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? value : null;
  } catch {
    return null;
  }
});

export const prospectingPerformanceSnapshotSchema = z.object({
  generatedAt: timestamp,
  gmailAsOf: timestamp.nullable(),
  crmAsOf: timestamp,
  latestLinkedActivityAt: timestamp.nullable().optional(),
  accounts: z.array(z.object({
    id: identifier,
    name: identifier,
    siren: nullableText,
    territory: nullableText,
    city: nullableText,
    sector: nullableText,
    sectorCode: nullableText,
    sectorQuality: nullableText,
    sectorSource: nullableText,
    sectorUrl: httpUrl,
    ape: nullableText,
    employeeBand: nullableText,
    employeeYear: z.number().int().nullable(),
    employeeQuality: nullableText,
    signal: nullableText.optional(),
    signalUrl: httpUrl.optional(),
    signalDate: nullableText.optional(),
    signalDateType: nullableText.optional(),
    sectorRaw: nullableText.optional(),
    activityRaw: nullableText.optional(),
    sectorConflict: z.boolean().nullable().optional(),
    sectorDate: nullableText.optional(),
    sectorProof: nullableText.optional(),
    sectorReview: z.object({
      status: z.enum(["verified", "insufficient"]),
      originalConflict: z.boolean(),
      at: z.string().date(),
      url: httpUrl,
      relatedUrls: z.array(httpUrl),
      proof: identifier,
      identity: identifier,
    }).optional(),
    commercialOpposition: z.boolean().nullable().optional(),
    commercialOppositionUrl: httpUrl.optional(),
    employeeScope: nullableText.optional(),
    employeeSource: nullableText.optional(),
    employeeUrl: httpUrl.optional(),
    employeeRaw: nullableText.optional(),
  })),
  targets: z.array(z.object({
    accountId: identifier,
    campaign: identifier,
    signal: nullableText,
    signalUrl: httpUrl,
    signalDate: nullableText,
    signalDateType: nullableText,
    box: nullableText,
    origin: nullableText,
    state: nullableText,
    hasAddress: z.boolean().nullable(),
  })),
  sends: z.array(z.object({
    id: identifier,
    accountId: identifier.nullable(),
    campaign: identifier,
    phase: identifier,
    at: timestamp,
    box: nullableText,
    signal: nullableText,
    source: nullableText.optional(),
    link: httpUrl.optional(),
  })),
  returns: z.array(z.object({
    id: identifier,
    sendId: identifier,
    at: timestamp,
    kind: identifier,
    source: nullableText.optional(),
    link: httpUrl.optional(),
  })),
  campaigns: z.array(z.object({
    id: identifier,
    label: identifier,
  })),
});

export type ProspectingPerformanceSnapshot = z.infer<typeof prospectingPerformanceSnapshotSchema>;
export type ProspectingPerformanceFreshness = "recent" | "stale" | "unavailable";
export type ProspectingPerformance = ProspectingPerformanceSnapshot & {
  freshness: {
    crm: ProspectingPerformanceFreshness;
    gmail: ProspectingPerformanceFreshness;
  };
};
