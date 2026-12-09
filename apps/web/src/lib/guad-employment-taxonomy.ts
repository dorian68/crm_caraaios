import { z } from "zod";
import snapshotJson from "./guad-employment-taxonomy.snapshot.json";
import {
  JobProfileSchema,
  SkillTaxonomyMappingSchema,
  type JobProfile,
  type SkillTaxonomyMapping,
  type TaxonomyMappingStatus
} from "@/lib/guad-employment-contracts";

const OfficialTaxonomySchema = z.object({
  name: z.string().min(1),
  publisher: z.literal("France Travail"),
  version: z.string().min(1),
  releaseNumber: z.number().int().positive(),
  releaseDate: z.string().date(),
  retrievedAt: z.string().datetime({ offset: true }),
  datasetUpdatedAt: z.string().date(),
  datasetUrl: z.string().url(),
  resourceId: z.string().uuid(),
  archiveUrl: z.string().url(),
  archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
  archiveBytes: z.number().int().positive(),
  license: z.string().min(1),
  licenseUrl: z.string().url()
});

const OfficialJobSchema = z.object({
  code: z.string().regex(/^[A-Z][0-9]{4}$/),
  parentCode: z.string().regex(/^[A-Z][0-9]{4}$/),
  label: z.string().min(1).max(180),
  officialAliases: z.array(z.string().min(1).max(180)).min(1),
  candidateAliases: z.array(z.string().min(1).max(180)),
  contextTerms: z.array(z.string().min(1).max(180))
});

const OfficialSkillSchema = z.object({
  code: z.string().regex(/^[0-9]+$/),
  parentCode: z.string().regex(/^[0-9]+$/).nullable(),
  label: z.string().min(1).max(240),
  aliases: z.array(z.string().min(1).max(180)).min(1)
});

const LocalExtensionSchema = z.object({
  code: z.string().regex(/^GUAD:[a-z0-9-]+$/),
  label: z.string().min(1).max(180),
  aliases: z.array(z.string().max(180)),
  reason: z.string().min(1).max(300)
});

export const TaxonomySnapshotSchema = z.object({
  schemaVersion: z.literal("guad-taxonomy-snapshot-v1"),
  snapshotId: z.string().min(1).max(180),
  officialTaxonomy: OfficialTaxonomySchema,
  jobs: z.array(OfficialJobSchema).min(1),
  skills: z.array(OfficialSkillSchema).min(1),
  localExtensions: z.array(LocalExtensionSchema).min(1),
  localExtensionVersion: z.string().min(1).max(100)
});

export const GUAD_EMPLOYMENT_TAXONOMY = TaxonomySnapshotSchema.parse(snapshotJson);
export const ROME_TAXONOMY_VERSION = GUAD_EMPLOYMENT_TAXONOMY.officialTaxonomy.version;
export const GUAD_TAXONOMY_EXTENSION_VERSION = GUAD_EMPLOYMENT_TAXONOMY.localExtensionVersion;
export const TAXONOMY_SNAPSHOT_ID = GUAD_EMPLOYMENT_TAXONOMY.snapshotId;

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, " ")
    .replace(/[^a-zA-Z0-9+#.]+/g, " ")
    .trim()
    .toLocaleLowerCase("fr");
}

function unique(values: string[]) {
  return [...new Map(values.filter(Boolean).map((value) => [normalize(value), value.trim()])).values()];
}

function includesPhrase(value: string, phrase: string) {
  const normalizedValue = ` ${normalize(value)} `;
  const normalizedPhrase = ` ${normalize(phrase)} `;
  return normalizedPhrase.trim().length > 1 && normalizedValue.includes(normalizedPhrase);
}

function exactTerm(value: string, alias: string) {
  return normalize(value) === normalize(alias);
}

export function mapSkillsToTaxonomy(skills: string[]): SkillTaxonomyMapping[] {
  return unique(skills).slice(0, 100).map((input) => {
    const candidates = GUAD_EMPLOYMENT_TAXONOMY.skills.flatMap((skill) => {
      const exactAlias = skill.aliases.find((alias) => exactTerm(input, alias));
      const includedAlias = exactAlias ?? skill.aliases.find((alias) => includesPhrase(input, alias) || includesPhrase(alias, input));
      if (!includedAlias) return [];
      return [{ skill, alias: includedAlias, exact: Boolean(exactAlias) }];
    });
    const selected = candidates.sort((left, right) => Number(right.exact) - Number(left.exact) || normalize(right.alias).length - normalize(left.alias).length)[0];
    if (!selected) {
      return SkillTaxonomyMappingSchema.parse({
        input,
        taxonomyCode: null,
        parentTaxonomyCode: null,
        taxonomyVersion: ROME_TAXONOMY_VERSION,
        label: input,
        mappingStatus: "unresolved",
        mappingConfidence: 0,
        matchedTerm: null,
        sourceSnapshot: TAXONOMY_SNAPSHOT_ID,
        source: "GUAD ROME adapter — no asserted mapping"
      });
    }
    return SkillTaxonomyMappingSchema.parse({
      input,
      taxonomyCode: selected.skill.code,
      parentTaxonomyCode: selected.skill.parentCode,
      taxonomyVersion: ROME_TAXONOMY_VERSION,
      label: selected.skill.label,
      mappingStatus: selected.exact ? "exact" : "candidate",
      mappingConfidence: selected.exact ? 0.98 : 0.86,
      matchedTerm: selected.alias,
      sourceSnapshot: TAXONOMY_SNAPSHOT_ID,
      source: "France Travail ROME 4.0 curated snapshot"
    });
  });
}

function jobConfidence(status: Extract<TaxonomyMappingStatus, "exact" | "candidate">, contextCount: number) {
  const base = status === "exact" ? 0.96 : 0.68;
  return Math.min(0.99, Number((base + Math.min(3, contextCount) * 0.04).toFixed(2)));
}

export function resolveJobProfiles(input: {
  targetRoles: string[];
  role?: string | null;
  roleFamily?: string | null;
  skills: string[];
  keywords?: string[];
  contexts: string[];
  transferableSkills: string[];
}): JobProfile[] {
  const roleTerms = unique([...input.targetRoles, input.role ?? "", input.roleFamily ?? ""]);
  const contextCorpus = unique([...roleTerms, ...input.skills, ...(input.keywords ?? []), ...input.contexts]);
  const skillMappings = mapSkillsToTaxonomy(input.skills);

  const official = GUAD_EMPLOYMENT_TAXONOMY.jobs.flatMap((job) => {
    const officialMatches = unique(roleTerms.flatMap((role) => job.officialAliases.filter((alias) => exactTerm(role, alias))));
    const candidateMatches = unique(roleTerms.flatMap((role) => job.candidateAliases.filter((alias) => includesPhrase(role, alias) || includesPhrase(alias, role))));
    if (!officialMatches.length && !candidateMatches.length) return [];
    const contextMatches = unique(contextCorpus.flatMap((value) => job.contextTerms.filter((term) => includesPhrase(value, term) || includesPhrase(term, value))));
    const mappingStatus = officialMatches.length ? "exact" as const : "candidate" as const;
    return [{
      job,
      mappingStatus,
      mappingConfidence: jobConfidence(mappingStatus, contextMatches.length),
      matchedTerms: unique([...officialMatches, ...candidateMatches, ...contextMatches])
    }];
  }).sort((left, right) => right.mappingConfidence - left.mappingConfidence || left.job.code.localeCompare(right.job.code));

  if (official.length) {
    return official.slice(0, 8).map(({ job, mappingStatus, mappingConfidence, matchedTerms }) => JobProfileSchema.parse({
      id: `job-rome-${job.code.toLocaleLowerCase("fr")}`,
      label: job.label,
      taxonomyCode: job.code,
      parentTaxonomyCode: job.parentCode,
      taxonomyVersion: ROME_TAXONOMY_VERSION,
      appellations: unique([...job.officialAliases, ...job.candidateAliases]),
      skills: unique(input.skills),
      skillMappings,
      contexts: unique(input.contexts),
      transferableSkills: unique(input.transferableSkills),
      mappingStatus,
      mappingConfidence,
      matchedTerms,
      sourceSnapshot: TAXONOMY_SNAPSHOT_ID,
      sourceUrl: GUAD_EMPLOYMENT_TAXONOMY.officialTaxonomy.datasetUrl,
      source: "France Travail ROME 4.0 curated snapshot"
    }));
  }

  const local = GUAD_EMPLOYMENT_TAXONOMY.localExtensions.find((extension) => extension.aliases.some((alias) => roleTerms.some((role) => includesPhrase(role, alias))))
    ?? GUAD_EMPLOYMENT_TAXONOMY.localExtensions.find((extension) => extension.code === "GUAD:cross-functional-unresolved")!;
  const matchedTerms = unique(local.aliases.filter((alias) => roleTerms.some((role) => includesPhrase(role, alias))));
  return [JobProfileSchema.parse({
    id: `job-${local.code.replace(/[^a-z0-9]+/gi, "-").toLocaleLowerCase("fr")}`,
    label: local.label,
    taxonomyCode: local.code === "GUAD:cross-functional-unresolved" ? null : local.code,
    parentTaxonomyCode: null,
    taxonomyVersion: GUAD_TAXONOMY_EXTENSION_VERSION,
    appellations: local.aliases,
    skills: unique(input.skills),
    skillMappings,
    contexts: unique(input.contexts),
    transferableSkills: unique(input.transferableSkills),
    mappingStatus: local.code === "GUAD:cross-functional-unresolved" ? "unresolved" : "local_extension",
    mappingConfidence: local.code === "GUAD:cross-functional-unresolved" ? 0 : 0.4,
    matchedTerms,
    sourceSnapshot: TAXONOMY_SNAPSHOT_ID,
    sourceUrl: null,
    source: "GUAD local extension — not an official ROME code"
  })];
}

export function resolveRoleHypothesis(role: string, skills: string[]) {
  const resolved = resolveJobProfiles({ targetRoles: [role], role, roleFamily: null, skills, contexts: [], transferableSkills: [], keywords: [] })[0];
  return {
    taxonomyCode: resolved.mappingStatus === "exact" || resolved.mappingStatus === "candidate" ? resolved.taxonomyCode : null,
    confidence: resolved.mappingConfidence,
    mappingStatus: resolved.mappingStatus,
    sourceSnapshot: resolved.sourceSnapshot
  };
}
