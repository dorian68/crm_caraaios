import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);
const url = z
  .string()
  .url()
  .max(2048)
  .refine(
    (value) => new URL(value).protocol === "https:",
    "Une URL HTTPS est requise.",
  );
const apolloUrl = (kind: "people" | "organizations") =>
  url.refine((value) => {
    const parsed = new URL(value);
    return (
      parsed.hostname === "app.apollo.io" &&
      new RegExp(`^#/${kind}/[a-f0-9]{24}(?:[?&].*)?$`, "i").test(parsed.hash)
    );
  }, "Une référence Apollo exacte est requise.");
export const apolloSourceSchema = z
  .object({
    type: z.literal("apollo_export"),
    companyUrl: apolloUrl("organizations"),
    observedDate: z.string().refine(validDate, "Date d’observation invalide."),
    reference: text(1500),
    employeeCount: z.number().int().min(0).max(1000000).optional(),
    warnings: z.array(text(2000)).max(20).optional(),
    contacts: z
      .array(
        z
          .object({
            name: text(500),
            title: text(1000),
            apolloUrl: apolloUrl("people"),
            linkedin: url
              .refine(
                (value) =>
                  /(^|\.)linkedin\.com$/.test(new URL(value).hostname) &&
                  new URL(value).pathname.startsWith("/in/"),
              )
              .optional(),
            location: text(500).optional(),
            rowReference: text(1500),
            nameIncomplete: z.boolean().optional(),
            candidateName: text(500).optional(),
            candidateSource: url.optional(),
            email: z.string().email().max(320).optional(),
            phone: text(80).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();
export type ApolloSource = z.infer<typeof apolloSourceSchema>;
export const companyInputSchema = z
  .object({
    companyId: z.string().uuid().optional(),
    companyName: text(500).optional(),
    website: url.optional(),
    country: text(200).optional(),
    registrySiren: z.string().regex(/^\d{9}$/).optional(),
    sourcingRunId: z.string().uuid().optional(),
    source: apolloSourceSchema.optional(),
    linkedinCompanyUrl: url
      .refine(
        (value) =>
          /^(www\.)?linkedin\.com$/.test(new URL(value).hostname) &&
          new URL(value).pathname.startsWith("/company/"),
      )
      .optional(),
  })
  .strict()
  .refine(
    (value) => value.companyId || value.companyName,
    "Indiquez un nom ou un compte CRM.",
  )
  .refine((value) => !value.sourcingRunId || value.registrySiren, "Le lot de sourcing exige un SIREN.");
export const pipelineConfigSchema = z
  .object({
    campaign: z.enum(["auto", "A", "B"]).default("auto"),
    mode: z.enum(["research", "auto"]).optional(),
    discoverEmployees: z.boolean().default(false),
    maxProfiles: z.number().int().min(1).max(100).default(25),
    maxApifyUsd: z.number().min(0).max(100).default(0),
    perCompanyApifyUsd: z.number().min(0.05).max(5).default(0.15),
  })
  .strict()
  .default({})
  .superRefine((v, ctx) => {
    if (v.discoverEmployees && v.maxApifyUsd < v.perCompanyApifyUsd)
      ctx.addIssue({
        code: "custom",
        message: "Le budget total doit couvrir au moins une collecte.",
      });
  });
export const createPipelineJobSchema = z
  .object({
    idempotencyKey: text(180),
    companies: z.array(companyInputSchema).min(1).max(100),
    config: pipelineConfigSchema,
  })
  .strict();
export type PipelineConfig = z.infer<typeof pipelineConfigSchema>;
export type CompanyInput = z.infer<typeof companyInputSchema>;
export type CreatePipelineJob = z.infer<typeof createPipelineJobSchema>;

export const SECTION_TITLES = [
  "Brief exécutif et décision",
  "Identité, périmètre et taille",
  "Business, produits, clients et ICP",
  "Acquisition, production et livraison",
  "Organisation et exécution du travail",
  "Stack et circulation des données",
  "Signaux et timing",
  "Campagnes A/B et comité d’achat",
  "Processus précis et pertinence Caraaios",
  "Priorité, découverte et prochaine action",
  "Incertitudes et limites",
  "Journal des sources",
] as const;
const ref = text(180);
const sourceRefs = z.array(ref).max(35);
export const researchSchema = z
  .object({
    identity: z
      .object({
        resolved: z.boolean(),
        companyName: text(500),
        website: url.nullable(),
        country: text(200),
        reason: text(2000),
      })
      .strict(),
    verdict: z.enum(["ready", "needs_enrichment", "out_of_scope"]),
    businessSummary: text(5000),
    sections: z
      .array(
        z
          .object({
            number: z.number().int().min(1).max(12),
            body: text(18000),
            sourceIds: sourceRefs,
          })
          .strict(),
      )
      .length(12),
    sources: z
      .array(
        z
          .object({
            id: ref,
            url,
            title: text(500),
            kind: z.enum(["primary", "secondary"]),
            publishedAt: z.string().nullable(),
            quote: text(1200),
          })
          .strict(),
      )
      .max(35),
    signals: z
      .array(
        z
          .object({
            id: ref,
            title: text(500),
            fact: text(4000),
            kind: z.enum(["job_posting","article","press_release","company_announcement","funding","leadership_change","product_launch","website","other"]).nullable().optional(),
            interpretation: text(4000),
            sourceIds: sourceRefs.min(1),
            eventDate: z.string().nullable(),
          })
          .strict(),
      )
      .max(20),
    people: z
      .array(
        z
          .object({
            ref,
            name: text(2000),
            title: text(1000),
            linkedin: url.nullable(),
            sourceIds: sourceRefs.min(1),
            employment: z.enum(["current", "uncertain", "former"]),
          })
          .strict(),
      )
      .max(100),
    targets: z
      .array(
        z
          .object({
            role: z.enum([
              "entry_point",
              "potential_champion",
              "potential_sponsor",
            ]),
            contactRef: ref,
            rationale: text(2500),
            verificationQuestion: text(1000),
          })
          .strict(),
      )
      .max(3),
    scores: z
      .object({
        fit: z.number().int().min(0).max(30),
        pain: z.number().int().min(0).max(30),
        timing: z.number().int().min(0).max(20),
        persona: z.number().int().min(0).max(20),
        reason: text(3000),
      })
      .strict(),
    email: z
      .object({
        contactRef: ref,
        subject: text(240),
        body: text(5000),
        signalIds: sourceRefs.min(1),
        publishedAddress: z.object({ email: z.string().email().max(320), sourceId: ref }).strict().nullable().optional(),
      })
      .strict()
      .nullable(),
    limitations: text(6000),
    nextVerification: text(3000),
  })
  .strict();
export type Research = z.infer<typeof researchSchema>;
export const auditSchema = z
  .object({
    passed: z.boolean(),
    checkedSourceIds: sourceRefs,
    issues: z.array(text(2000)).max(40),
    summary: text(4000),
  })
  .strict();
export type ResearchAudit = z.infer<typeof auditSchema>;
export type EvidencePage = {
  id: string;
  url: string;
  checkedAt: string;
  status: number | null;
  quoteFound: boolean;
  text: string;
  error: string | null;
};
export type PipelineStage =
  "collect" | "research" | "verify" | "apply" | "done";
export type PipelineItem = {
  id: string;
  jobId: string;
  input: CompanyInput;
  prospectId: string | null;
  stage: PipelineStage;
  state:
    | "queued"
    | "running"
    | "completed"
    | "needs_enrichment"
    | "failed"
    | "cancelled";
  error: string | null;
  attempts: number;
  research: Research | null;
  audit: ResearchAudit | null;
  receipts: Record<string, unknown>;
  metrics: Record<string, unknown>;
  updatedAt: string;
};
export type PipelineJob = {
  id: string;
  state: "active" | "paused" | "cancelled" | "completed";
  config: PipelineConfig;
  createdAt: string;
  updatedAt: string;
  items: PipelineItem[];
};
export function wordCount(body: string) {
  return body.trim().split(/\s+/u).filter(Boolean).length;
}
export function parseCompanyList(input: string): CompanyInput[] {
  const value = input.replace(/^\uFEFF/, "").trim();
  if (!value) return [];
  const first = value.split(/\r?\n/, 1)[0];
  if (!/company_name|company_id|linkedin_company_url/i.test(first))
    return value
      .split(/\r?\n/)
      .map((name) => name.trim())
      .filter(Boolean)
      .map((companyName) => companyInputSchema.parse({ companyName }));
  const delimiter = first.includes(";") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"') {
      if (quoted && value[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === delimiter && !quoted) {
      row.push(field);
      field = "";
    } else if (c === "\n" && !quoted) {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (quoted)
    throw new Error("Une cellule CSV comporte des guillemets non fermés.");
  row.push(field.replace(/\r$/, ""));
  rows.push(row);
  const aliases: Record<string, string> = {
    company_name: "companyName",
    company_id: "companyId",
    website: "website",
    country: "country",
    linkedin_company_url: "linkedinCompanyUrl",
  };
  const headers = rows.shift()!.map((h) => h.trim().toLowerCase());
  if (new Set(headers).size !== headers.length)
    throw new Error("Les en-têtes CSV doivent être uniques.");
  if (headers.some((h) => !aliases[h]))
    throw new Error(
      "Colonnes CSV acceptées : company_name, company_id, website, country, linkedin_company_url.",
    );
  if (
    rows.some((row) => row.slice(headers.length).some((value) => value.trim()))
  )
    throw new Error(
      "Une ligne CSV comporte trop de colonnes : vérifiez les séparateurs et les guillemets.",
    );
  return rows
    .filter((r) => r.some((c) => c.trim()))
    .map((r) =>
      companyInputSchema.parse(
        Object.fromEntries(
          headers.flatMap((h, i) =>
            r[i]?.trim() ? [[aliases[h], r[i].trim()]] : [],
          ),
        ),
      ),
    );
}
export function validateResearch(
  value: unknown,
  knownRefs: readonly string[],
  now = new Date(),
): Research {
  const r = researchSchema.parse(value);
  if (new Set(r.sections.map((s) => s.number)).size !== 12)
    throw new Error("Les douze sections distinctes sont requises.");
  if (
    r.sections.some((s) => s.body.length < 60) ||
    r.sections.reduce((n, s) => n + s.body.length, 0) < 3500
  )
    throw new Error(
      "Analyse trop courte : les douze sections doivent être développées.",
    );
  const sources = new Set(r.sources.map((s) => s.id)),
    people = new Set([...knownRefs, ...r.people.map((p) => p.ref)]),
    signals = new Set(r.signals.map((s) => s.id));
  if (
    sources.size !== r.sources.length ||
    new Set(r.people.map((p) => p.ref)).size !== r.people.length ||
    signals.size !== r.signals.length
  )
    throw new Error("Références dupliquées dans l’analyse.");
  if (r.people.some((p) => knownRefs.includes(p.ref)))
    throw new Error(
      "Une nouvelle personne ne peut pas remplacer une référence CRM ou Apify existante.",
    );
  for (const ids of [
    ...r.sections.map((s) => s.sourceIds),
    ...r.signals.map((s) => s.sourceIds),
    ...r.people.map((p) => p.sourceIds),
  ])
    for (const id of ids)
      if (!sources.has(id)) throw new Error("Référence à une source absente.");
  for (const s of r.sources) {
    if (wordCount(s.quote) > 25)
      throw new Error("Un extrait de source dépasse 25 mots.");
    if (
      s.publishedAt &&
      (!validDate(s.publishedAt) || Date.parse(s.publishedAt) > now.getTime())
    )
      throw new Error("Date de publication invalide ou future.");
  }
  for (const s of r.signals)
    if (s.eventDate && !validDate(s.eventDate))
      throw new Error("Date de signal invalide.");
  if (new Set(r.targets.map((t) => t.role)).size !== r.targets.length)
    throw new Error("Plusieurs cibles pour un même rôle.");
  for (const t of r.targets)
    if (
      !people.has(t.contactRef) ||
      r.people.some((p) => p.ref === t.contactRef && p.employment === "former")
    )
      throw new Error(
        "Une cible doit désigner un contact actuel ou explicitement incertain, jamais un ancien employé.",
      );
  if (r.email) {
    if (
      !people.has(r.email.contactRef) ||
      r.email.contactRef !==
        r.targets.find((t) => t.role === "entry_point")?.contactRef
    )
      throw new Error("Le J0 doit cibler le point d’entrée identifié.");
    if (wordCount(r.email.body) >= 100)
      throw new Error("Le cold email doit contenir moins de 100 mots.");
    if (
      (r.email.body.match(/\?/g) ?? []).length !== 1 ||
      /https?:\/\/|www\./i.test(r.email.body)
    )
      throw new Error("Le J0 doit contenir une seule question et aucun lien.");
    if (
      /notre guide|notre skill|notre prompt|notre CRM|schéma JSON/i.test(
        r.email.body,
      )
    )
      throw new Error(
        "Le J0 ne doit pas exposer les instructions internes de rédaction.",
      );
    if (
      !/Caraaios/i.test(r.email.body) ||
      !/Dorian/i.test(r.email.body) ||
      /Reporting Operations/i.test(r.email.body) ||
      !r.email.body.includes("?")
    )
      throw new Error(
        "Le J0 doit identifier Dorian/Caraaios et poser une question métier.",
      );
    for (const id of r.email.signalIds)
      if (!signals.has(id)) throw new Error("Le mail cite un signal absent.");
    if (r.email.publishedAddress) {
      const {email,sourceId} = r.email.publishedAddress;
      const source = r.sources.find((value) => value.id === sourceId);
      if (!source?.quote.toLowerCase().includes(email.toLowerCase()))
        throw new Error("L’adresse publiée doit figurer dans l’extrait d’une source identifiée.");
    }
  }
  if (
    r.verdict === "ready" &&
    (!r.identity.resolved ||
      !r.email ||
      !r.signals.length ||
      !r.targets.some((t) => t.role === "potential_champion"))
  )
    throw new Error(
      "Un résultat prêt exige identité résolue, champion potentiel, signal et email.",
    );
  return r;
}
/** Preserve precision: a month or year is context, never a made-up publication day. */
export function normalizeResearchEvidence(value: unknown): Research {
  const research = researchSchema.parse(value);
  const preciseDate = (value: string | null) => {
    const date = value?.trim() || null;
    return date && /^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(date) ? null : date;
  };
  for (const source of research.sources) {
    source.publishedAt = preciseDate(source.publishedAt);
    if (wordCount(source.quote) <= 25) continue;
    const words = source.quote.split(/\s+/);
    const proof = research.email?.publishedAddress;
    const addressIndex = proof?.sourceId === source.id
      ? words.findIndex((word) => word.toLowerCase().includes(proof.email.toLowerCase())) : -1;
    const offset = addressIndex < 0 ? 0 : Math.max(0,addressIndex-9);
    const excerpt: string[] = [];
    for (const word of words.slice(offset)) {
      if (wordCount([...excerpt,word].join(" ")) > 25) break;
      excerpt.push(word);
    }
    if (excerpt.length) source.quote = excerpt.join(" ");
  }
  for (const signal of research.signals) signal.eventDate = preciseDate(signal.eventDate);
  return research;
}

export const researchEvidenceFormatErrors = [
  "Date de publication invalide ou future.",
  "Date de signal invalide.",
  "Un extrait de source dépasse 25 mots.",
] as const;

function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
