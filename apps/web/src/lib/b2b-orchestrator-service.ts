import "server-only";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  addProspect,
  addProspectFromMap,
  addProspectActivity,
  createAccountPersona,
  createProspectContact,
  createProspectEmailDraft,
  getProspect,
  getProspectByWarehouseId,
  listAccountPersonas,
  listProspectActivities,
  listProspectEmailDrafts,
  listProspectStrategyActivities,
  updateProspectContact,
} from "./prospect-factory-crm-db";
import {
  emailReviewDatabase,
  getEmailReviewCard,
  listEmailReviewCardsForAccount,
  updateEmailReview,
} from "./prospect-email-review-db";
import { assembleProspectStrategies } from "./prospect-strategy";
import {
  checkpointPipelineItem,
  claimPipelineItem,
  getPipelineJob,
  pipelineDb,
  savePipelineItem,
} from "./b2b-orchestrator-db";
import {
  auditSchema,
  normalizeResearchEvidence,
  researchSchema,
  SECTION_TITLES,
  validateResearch,
  wordCount,
  type PipelineItem,
  type PipelineJob,
} from "./b2b-orchestrator-contract";
import {
  codexEntry,
  privatePipelineRoot,
  runStructuredModel,
} from "./b2b-orchestrator-model";
import { verifyEvidence } from "./b2b-orchestrator-evidence";
import { stopPipelineProcess } from "./b2b-orchestrator-process";
import {
  allPipelineAccounts,
  companySiteKey,
  companyNameKey,
  contactByExternalIdentity,
  contactNameCandidates,
  externalContactsElsewhere,
  professionalIdentity,
  resolvedCompanyMatches,
  sourceCompanyWarehouse,
} from "./b2b-orchestrator-identity";
import { assertSourcingQualificationInput } from "./prospect-sourcing-service";
import { firstContactBlocker, legacyWaveProofs, prepareSignature, verifyMatchingPreparation } from "./b2b-matching-preparation";
import { registryEvidenceHints } from "./b2b-sourced-evidence";
import { recordAuditedCompanySignals } from "./b2b-company-signals";

const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const root = () =>
  process.cwd().replaceAll("\\", "/").endsWith("/apps/web")
    ? resolve(process.cwd(), "../..")
    : process.cwd();
export function pipelineSettings() {
  return {
    model: "Codex CLI · connexion locale",
    codexInstalled: Boolean(codexEntry()),
    apifyConfigured: Boolean(process.env.APIFY_API_TOKEN),
    sendEnabled: false,
    workerMode: "processus local indépendant de l’onglet",
  };
}
type KnownPerson = {
  ref: string;
  name: string;
  title: string;
  linkedin: string | null;
  source: string;
  employment: string;
  apolloUrl?: string;
  email?: string;
  phone?: string;
};
function apolloPeople(item: PipelineItem): KnownPerson[] {
  return (item.input.source?.contacts ?? []).map((c) => ({
    ref: `apollo:${new URL(c.apolloUrl).hash.match(/people\/([a-f0-9]{24})/i)![1].toLowerCase()}`,
    name: c.name,
    title: c.title,
    linkedin: c.linkedin ?? null,
    apolloUrl: c.apolloUrl,
    email: c.email,
    phone: c.phone,
    source: `${c.apolloUrl}; ${c.rowReference}; observé ${item.input.source!.observedDate}; Apollo non confirmé`,
    employment: "uncertain",
  }));
}
async function providerManifest(item: PipelineItem) {
  const path = item.receipts.manifestPath;
  return typeof path === "string"
    ? JSON.parse(await readFile(path, "utf8"))
    : null;
}
async function contextFor(item: PipelineItem, job: PipelineJob) {
  const p = item.prospectId ? getProspect(item.prospectId) : null;
  const known: KnownPerson[] = (p?.contacts ?? []).map((c) => ({
    ref: `crm:${c.id}`,
    name: c.name,
    title: c.verifiedTitle ?? c.inputTitle ?? "",
    linkedin: c.linkedin,
    source: c.sourceRowOrRecord ?? c.evidenceType,
    employment: "observed_in_crm",
  }));
  const manifest = await providerManifest(item);
  for (const [i, person] of (manifest?.people ?? []).entries()) {
    if (!person.name) continue;
    const existing =
      person.linkedin_url &&
      known.find(
        (k) =>
          Boolean(professionalIdentity(person.linkedin_url)) &&
          professionalIdentity(k.linkedin) ===
            professionalIdentity(person.linkedin_url),
      );
    if (!existing)
      known.push({
        ref: `apify:${i}`,
        name: person.name,
        title: person.title,
        linkedin: person.linkedin_url ?? null,
        source: `${manifest.actor} run ${manifest.provider_run?.id ?? "inconnu"}; observé ${person.observed_at ?? "date inconnue"}`,
        employment: person.employment_status,
      });
  }
  const sourceConflicts = item.input.source
    ? externalContactsElsewhere(item.prospectId, item.input.source)
    : [];
  const unresolvedSourceNames = [];
  for (const person of apolloPeople(item)) {
    if (p && contactByExternalIdentity(p.contacts, person)) continue;
    const candidates = p ? contactNameCandidates(p.contacts, person.name) : [];
    if (candidates.length) {
      unresolvedSourceNames.push({
        sourceRef: person.ref,
        sourceName: person.name,
        candidates: candidates.map((c) => ({
          contactRef: `crm:${c.id}`,
          name: c.name,
        })),
        reason:
          "Correspondance de nom seulement : pas de nouveau contact automatiquement.",
      });
      continue;
    }
    if (sourceConflicts.some((c) => c.sourceUrl === person.apolloUrl)) continue;
    known.push({
      ref: person.ref,
      name: person.name,
      title: person.title,
      linkedin: person.linkedin,
      source: person.source,
      employment: person.employment,
    });
  }
  const existingOutreach = p
    ? listEmailReviewCardsForAccount(p.id)
        .map((c) => ({
          id: c.id,
          contactRef: c.contactId ? `crm:${c.contactId}` : null,
          contactName: c.contactName,
          contactTitle: c.contactTitle,
          state: c.state,
          subject: c.subject,
          body: c.body,
        }))
        .slice(0, 12)
    : [];
  const targets = p ? listAccountPersonas(p.id) : [];
  const strategies = p
    ? assembleProspectStrategies(listProspectStrategyActivities(p.id))
        .slice(0, 2)
        .map((s) => ({ date: s.occurredAt, body: s.body.slice(0, 65000) }))
    : [];
  const replies = p
    ? listProspectActivities(p.id, 100)
        .filter((a) => a.direction === "inbound")
        .map((a) => ({
          at: a.occurredAt,
          subject: a.subject,
          body: a.body.slice(0, 5000),
        }))
    : [];
  // All contacts stay in CRM/raw; bound only the language-model context.
  const relevant = (k: KnownPerson) =>
    /account|partner|channel|finance|financi|contr[oô]l|operations|customer success|reporting|directeur|director|head|chief|DAF|CFO/i.test(
      k.title,
    )
      ? 1
      : 0;
  const roster = [...known]
    .sort((a, b) => relevant(b) - relevant(a))
    .slice(0, 400);
  const registry = item.input.sourcingRunId && item.input.registrySiren
    ? assertSourcingQualificationInput(item.input.sourcingRunId,item.input.registrySiren) : null;
  return {
    input: item.input,
    registry,
    registryHints: item.input.registrySiren ? registryEvidenceHints(item.input.registrySiren,registry?.territory) : null,
    preparationMode: job.config.mode ?? "research",
    campaign: job.config.campaign,
    company: p
      ? {
          name: p.snapshot.companyName,
          website: p.enrichment.website ?? p.snapshot.website,
          country: p.snapshot.country,
          size: p.snapshot.employeeRange,
          status: p.qualification.status,
          business: p.research.businessSummary,
        }
      : null,
    people: roster,
    rosterCount: known.length,
    rosterContextLimit: 400,
    allProfilesPreserved: true,
    previousTargets: targets,
    previousStrategies: strategies,
    replies,
    existingOutreach,
    sourceConflicts,
    unresolvedSourceNames,
    collectionLimitations: manifest?.limitations ?? [],
    budgetNote: item.receipts.discoverySkipped ?? null,
    repairFeedback:
      item.audit && !item.audit.passed
        ? { issues: item.audit.issues, previousDossier: item.research }
        : null,
  };
}
function reserveCollection(
  item: PipelineItem,
  job: PipelineJob,
  token: string,
) {
  const db = pipelineDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const rows = db
      .prepare("SELECT id,metrics_json FROM b2b_pipeline_items WHERE job_id=?")
      .all(job.id) as { id: string; metrics_json: string }[];
    const used = rows
      .filter((r) => r.id !== item.id)
      .reduce(
        (n, r) => n + (Number(JSON.parse(r.metrics_json).apifyReserved) || 0),
        0,
      );
    if (
      used + job.config.perCompanyApifyUsd >
      job.config.maxApifyUsd + 0.000001
    ) {
      db.exec("COMMIT");
      return false;
    }
    item.metrics.apifyReserved = job.config.perCompanyApifyUsd;
    checkpointPipelineItem(item, token);
    db.exec("COMMIT");
    return true;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
async function collect(
  item: PipelineItem,
  job: PipelineJob,
  token: string,
  folder: string,
) {
  const p = item.prospectId ? getProspect(item.prospectId) : null;
  if (!job.config.discoverEmployees) {
    item.receipts.discoverySkipped =
      "Collecte externe désactivée ; utilisation du CRM et des sources publiques.";
    return;
  }
  if (!process.env.APIFY_API_TOKEN)
    throw new Error("La clé Apify n’est pas configurée sur le serveur.");
  if (!reserveCollection(item, job, token)) {
    item.receipts.discoverySkipped =
      "Budget Apify du lot atteint ; aucun nouveau run lancé.";
    return;
  }
  const discoveryRoot = resolve(root(), "scripts/b2b-discovery");
  const csv = join(folder, "companies.csv"),
    out = join(folder, "collection");
  await mkdir(out, { recursive: true });
  const values = [
    item.input.companyName ?? p?.snapshot.companyName ?? "",
    item.input.linkedinCompanyUrl ?? "",
    item.input.country ?? p?.snapshot.country ?? "",
    item.input.website ?? p?.enrichment.website ?? p?.snapshot.website ?? "",
  ];
  const escape = (v: string) => `"${v.replaceAll('"', '""')}"`;
  await writeFile(
    csv,
    "company_name,linkedin_company_url,country,website\n" +
      values.map(escape).join(",") +
      "\n",
  );
  await new Promise<void>((ok, fail) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      APIFY_API_TOKEN: process.env.APIFY_API_TOKEN,
    };
    delete env.ADMIN_ACCESS_TOKEN;
    delete env.GMAIL_CLIENT_SECRET;
    delete env.GMAIL_SCHEDULER_SECRET;
    delete env.CARAAIOS_AUTH_HEADER;
    delete env.OPENAI_API_KEY;
    const child = spawn(
      process.env.B2B_PYTHON_EXECUTABLE ?? "python",
      [
        "-m",
        "src.pipeline",
        "--companies",
        csv,
        "--provider",
        "scrapeforge",
        "--max-profiles",
        String(job.config.maxProfiles),
        "--take-pages",
        String(Math.ceil(job.config.maxProfiles / 25)),
        "--max-charge-usd",
        String(job.config.perCompanyApifyUsd),
        "--max-batch-charge-usd",
        String(job.config.perCompanyApifyUsd),
        "--max-actor-runs",
        "1",
        "--output",
        out,
      ],
      {
        cwd: discoveryRoot,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const timer = setTimeout(() => {
      stopPipelineProcess(child);
      fail(
        new Error(
          "Collecte encore en cours : checkpoint conservé. Reprenez le compte pour relire le même run.",
        ),
      );
    }, 12 * 60_000);
    child.stdout.resume();
    child.stderr.resume();
    child.once("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) ok();
      else
        fail(
          new Error(
            "Collecte arrêtée : vérifiez les checkpoints Apify conservés avant de reprendre. Aucun relancement aveugle.",
          ),
        );
    });
  });
  const dirs = await readdir(out, { withFileTypes: true });
  let manifestPath: string | undefined;
  for (const dir of dirs) {
    const file = join(out, dir.name, "manifest.json");
    if (dir.isDirectory() && existsSync(file)) {
      manifestPath = file;
      break;
    }
  }
  if (!manifestPath)
    throw new Error(
      "La collecte n’a pas produit de manifeste ; aucun profil n’a été inventé.",
    );
  const m = JSON.parse(await readFile(manifestPath, "utf8"));
  item.receipts.manifestPath = manifestPath;
  item.metrics.collection = m.metrics;
  if (
    m.metrics.cost_is_final &&
    typeof m.metrics.actual_apify_cost === "number"
  )
    item.metrics.apifyReserved = m.metrics.actual_apify_cost;
  checkpointPipelineItem(item, token);
}
function safeSourceUrl(raw: string | null) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
async function applyResearch(
  item: PipelineItem,
  job: PipelineJob,
  token: string,
  known: KnownPerson[],
) {
  const r = item.research!;
  const registry = item.input.sourcingRunId && item.input.registrySiren
    ? assertSourcingQualificationInput(item.input.sourcingRunId,item.input.registrySiren) : null;
  if (!r.identity.resolved) {
    item.state = "needs_enrichment";
    item.error =
      "Identité d’entreprise ambiguë : aucune nouvelle fiche certaine créée.";
    return;
  }
  if (!item.prospectId) {
    const existing = resolvedCompanyMatches(item.input, r);
    if (existing.conflict) {
      item.state = "needs_enrichment";
      item.error = existing.conflict;
      item.receipts.identityConflict = existing.conflict;
      return;
    }
    if (existing.match) {
      item.prospectId = existing.match.id;
      item.receipts.companyReused = true;
      checkpointPipelineItem(item, token);
    }
  }
  if (!item.prospectId) {
    if (
      !registry && (!r.identity.website ||
      !companySiteKey(r.identity.website) ||
      !r.sources.some(
        (s) => companySiteKey(s.url) === companySiteKey(r.identity.website!),
      ))
    )
      throw new Error(
        "Une nouvelle fiche exige un site officiel résolu et sourcé.",
      );
    const warehouseId = registry ? `map:FR:SIREN:${registry.siren}` : item.input.source
      ? sourceCompanyWarehouse(item.input.source)
      : `manual:b2b:${hash([r.identity.companyName.toLowerCase(), r.identity.website]).slice(0, 40)}`;
    const workforce = registry?.workforce;
    const registryRange = workforce?.minimum == null ? null
      : workforce.minimum === workforce.maximum ? String(workforce.minimum)
      : workforce.maximum === null ? `${workforce.minimum} et plus`
      : `${workforce.minimum} à ${workforce.maximum}`;
    const input: Parameters<typeof addProspect>[0] = {
        warehouseId,
        snapshot: {
          dedupeKey: registry ? `FR:SIREN:${registry.siren}` : warehouseId,
          companyName: registry?.companyName ?? r.identity.companyName,
          commercialName: r.identity.companyName,
          country: registry ? "France" : r.identity.country,
          territory: !registry ? r.identity.country : ({"971":"Guadeloupe","972":"Martinique","973":"Guyane"} as const)[registry.territory],
          region: null,
          city: registry?.city ?? null,
          vertical: registry?.activityCode ?? null,
          recordOrigin: "b2b_orchestrator",
          sourceUrls: [registry?.sourceUrl,r.identity.website,item.input.source?.companyUrl]
            .filter(Boolean)
            .join(" ; "),
          leadScore: 0,
          certification: "bronze",
          website: r.identity.website,
          activityDetail: r.businessSummary,
          employeeRange:
            item.input.source?.employeeCount !== undefined
              ? `${item.input.source.employeeCount} (Apollo, non confirmé, ${item.input.source.observedDate})`
              : registryRange,
        },
        enrichment: { website: r.identity.website },
        qualification: {
          status:
            item.input.source && r.verdict === "ready"
              ? "to_contact"
              : "to_qualify",
          priority: "normal",
          notes:
            "Compte résolu par le processus B2B ; analyse sourcée dans Stratégie.",
          fitScore: r.scores.fit,
          painScore: r.scores.pain,
          timingScore: r.scores.timing,
          personaScore: r.scores.persona,
          scoreReason: r.scores.reason,
          confidence: r.verdict === "ready" ? "medium" : "low",
        },
    };
    const result = registry ? addProspectFromMap(registry.siren,registry.siret,input,"b2b_orchestrator",
      {sourceUrl:registry.sourceUrl, referenceDate:registry.referenceDate, establishmentCount:registry.establishmentCount,
        fieldSources:{effectif:registry.sourceUrl,etablissements:registry.establishmentSourceUrl}},
      {sourceLabel:"sourcing Sirene"}) : null;
    const p = result?.prospect ?? getProspectByWarehouseId(warehouseId) ?? addProspect(input);
    item.prospectId = p.id;
    item.receipts.companyCreated = result?.created ?? true;
    checkpointPipelineItem(item, token);
  }
  const cid = item.prospectId,
    refs: Record<string, string> = {};
  const p = getProspect(cid)!;
  const existingWebsite = p.enrichment.website ?? p.snapshot.website;
  if (existingWebsite && r.identity.website) {
    if (companySiteKey(existingWebsite) !== companySiteKey(r.identity.website))
      throw new Error(
        "Le site résolu diffère de la fiche CRM : vérifier l’identité avant l’import.",
      );
  }
  for (const c of p.contacts) refs[`crm:${c.id}`] = c.id;
  const manifest = await providerManifest(item),
    providerPeople: KnownPerson[] = (manifest?.people ?? [])
      .map(
        (
          c: {
            name: string;
            title: string;
            linkedin_url: string | null;
            employment_status: string;
          },
          i: number,
        ) => ({
          ref: `apify:${i}`,
          name: c.name,
          title: c.title,
          linkedin: c.linkedin_url ?? null,
          source: manifest.source_reference,
          employment: c.employment_status,
        }),
      )
      .filter((c: KnownPerson) => Boolean(c.name));
  const incoming: KnownPerson[] = [
    ...apolloPeople(item),
    ...providerPeople,
    ...r.people.map((x) => ({
      ref: x.ref,
      name: x.name,
      title: x.title,
      linkedin: x.linkedin,
      source: x.sourceIds.join(", "),
      employment: x.employment,
    })),
  ];
  const otherAccounts = allPipelineAccounts().filter(
    (account) => account.id !== cid,
  );
  for (const c of incoming) {
    const current = getProspect(cid)!;
    const same = contactByExternalIdentity(current.contacts, c);
    if (same) {
      // Complete a video-truncated name only with the SAME external identity and
      // an independently audited source that explicitly contains the full name.
      const documented = r.people.find((x) => x.ref === c.ref);
      const prefix = same.name.replace(/(?:\.{2,}|…).*/u, "").trim();
      const fold = (value: string) =>
        value.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
      if (
        documented &&
        /\.{2,}|…/u.test(same.name) &&
        fold(c.name).startsWith(fold(prefix)) &&
        c.name.length > prefix.length &&
        documented.sourceIds.some((id) =>
          fold(r.sources.find((s) => s.id === id)!.quote).includes(
            fold(c.name),
          ),
        )
      ) {
        updateProspectContact(cid, same.id, {
          name: c.name,
          ...(same.lastName && /\.{2,}|…/u.test(same.lastName)
            ? {
                lastName:
                  same.firstName && c.name.startsWith(same.firstName + " ")
                    ? c.name.slice(same.firstName.length + 1)
                    : null,
              }
            : {}),
        });
        const changes = Array.isArray(item.receipts.completedNames)
          ? item.receipts.completedNames
          : [];
        item.receipts.completedNames = [
          ...changes,
          {
            contactId: same.id,
            from: same.name,
            to: c.name,
            sourceIds: documented.sourceIds,
          },
        ];
        const contextual = known.find((p) => p.ref === `crm:${same.id}`);
        if (contextual) contextual.name = c.name;
      }
      refs[c.ref] = same.id;
      continue;
    }
    const nameMatches = contactNameCandidates(current.contacts, c.name);
    const elsewhere =
      c.apolloUrl || c.linkedin
        ? otherAccounts.flatMap((p) => {
            const contact = contactByExternalIdentity(p.contacts, c);
            return contact
              ? [
                  {
                    companyId: p.id,
                    companyName: p.snapshot.companyName,
                    contactId: contact.id,
                  },
                ]
              : [];
          })
        : [];
    if (nameMatches.length || elsewhere.length) {
      const fullMatches = nameMatches.filter(
        (person) => companyNameKey(person.name) === companyNameKey(c.name),
      );
      const documented = r.people.find((person) => person.ref === c.ref);
      if (
        fullMatches.length === 1 &&
        documented?.employment === "current" &&
        documented.sourceIds.some(
          (id) => r.sources.find((s) => s.id === id)?.kind === "primary",
        )
      ) {
        refs[c.ref] = fullMatches[0].id;
        continue;
      }
      const skipped = Array.isArray(item.receipts.contactsToReconcile)
        ? item.receipts.contactsToReconcile
        : [];
      item.receipts.contactsToReconcile = [
        ...skipped,
        {
          sourceRef: c.ref,
          name: c.name,
          apolloUrl: c.apolloUrl ?? null,
          contactIds: nameMatches.map((x) => x.id),
          otherAccounts: elsewhere,
        },
      ];
      continue;
    }
    const source =
      r.people
        .find((x) => x.ref === c.ref)
        ?.sourceIds.map((id) => r.sources.find((s) => s.id === id)?.url)
        .filter(Boolean)
        .join(" ; ") ??
      (c.apolloUrl ? c.source : null) ??
      manifest?.source_reference ??
      c.source;
    const cited =
      r.people
        .find((x) => x.ref === c.ref)
        ?.sourceIds.map((id) => r.sources.find((s) => s.id === id)!)
        .filter(Boolean) ?? [];
    const person = createProspectContact(
      cid,
      {
        name: c.name,
        inputTitle: c.title || null,
        linkedin: safeSourceUrl(c.linkedin),
        sourceUrl: c.apolloUrl ?? cited[0]?.url ?? safeSourceUrl(c.linkedin),
        evidenceType: c.apolloUrl
          ? "apollo_input"
          : cited.some((s) => s.kind === "primary")
            ? "official"
            : "to_confirm",
        sourceRowOrRecord:
          `${source}; emploi ${c.employment}; lot ${job.id}`.slice(0, 1000),
        ...(c.email ? { email: c.email } : {}),
        ...(c.phone ? { phone: c.phone } : {}),
      },
      { idempotencyKey: `b2b:${item.id}:person:${hash(c.ref).slice(0, 30)}` },
    );
    refs[c.ref] = person.id;
  }
  if (item.input.source) {
    const source = item.input.source;
    const note = addProspectActivity(cid, {
      type: "note",
      source: "automation",
      actorRole: "b2b_orchestrator",
      eventType: "note_added",
      subject: `Source Apollo · ${source.observedDate} · ${job.id.slice(0, 8)}`,
      body: `Source : ${source.reference}\nEntreprise affichée : ${source.companyUrl}\nDate d’observation : ${source.observedDate}\nEffectif affiché : ${source.employeeCount ?? "non renseigné"} (Apollo, non confirmé).\n\n${source.contacts
        .map(
          (c) =>
            `${c.name} — ${c.title}\n${c.apolloUrl}\n${c.rowReference}${c.nameIncomplete ? "\nNom source incomplet : identité à vérifier." : ""}`,
        )
        .join("\n\n")
        .slice(
          0,
          7200,
        )}\n\nLes noms et postes ci-dessus sont fournis par Apollo. Les rapprochements incertains restent dans le lot et les métadonnées ; aucune fusion sur le seul nom.`,
      idempotencyKey: `b2b:${item.id}:apollo-source`,
      metadata: {
        b2b_job_id: job.id,
        apollo_company_url: source.companyUrl,
        observed_date: source.observedDate,
        source_contacts: source.contacts,
        contacts_to_reconcile: item.receipts.contactsToReconcile ?? [],
      },
      reportingTimezone: "Europe/Paris",
    });
    item.receipts.sourceNoteId = note?.activity.id;
    item.receipts.sourceContactsReceived = source.contacts.length;
    checkpointPipelineItem(item, token);
  }
  const unresolvedTargets = r.targets.filter(
    (target) => !refs[target.contactRef],
  );
  if (unresolvedTargets.length) {
    item.receipts.targetConflicts = unresolvedTargets;
    item.receipts.unlinkedProposal = r.email;
    r.targets = r.targets.filter((target) => Boolean(refs[target.contactRef]));
    r.email = null;
    r.verdict = "needs_enrichment";
    r.limitations +=
      " Rapprochement de contacts requis avant de fixer toutes les cibles ; aucune carte de premier contact créée pour ces identités incertaines.";
  }
  for (const target of r.targets) {
    if (!refs[target.contactRef])
      throw new Error("La cible ne correspond pas à un contact importé.");
    const key = `b2b-${job.id.slice(0, 8)}-${target.role.replaceAll("_", "-")}`;
    const rolePattern =
      target.role === "potential_champion"
        ? /champion/i
        : target.role === "potential_sponsor"
          ? /sponsor|economic|économique/i
          : /entry.point|point.*entr|interlocuteur|champion|^apollo-/i;
    const prior = listAccountPersonas(cid).find(
      (s) =>
        s.key === key ||
        (s.contactId === refs[target.contactRef] &&
          rolePattern.test(`${s.key} ${s.label}`)),
    );
    const labels = {
      entry_point: "Point d’entrée proposé",
      potential_champion: "Champion potentiel",
      potential_sponsor: "Sponsor potentiel",
    };
    if (!prior)
      createAccountPersona(cid, {
        key,
        label: `${labels[target.role]} · ${job.createdAt.slice(0, 10)}`,
        contactId: refs[target.contactRef],
        status: "identified",
        notes: `${target.rationale}\nÀ vérifier : ${target.verificationQuestion}\nLot ${job.id}. Rôle d’achat potentiel.`,
      });
    else
      item.receipts.reusedPersonaIds = [
        ...new Set([
          ...(Array.isArray(item.receipts.reusedPersonaIds)
            ? item.receipts.reusedPersonaIds
            : []),
          prior.id,
        ]),
      ];
  }
  item.receipts.signalIds = recordAuditedCompanySignals(cid,r);
  const targetText = r.targets
    .map(
      (t) =>
        `- **${t.role}** : ${known.find((p) => p.ref === t.contactRef)?.name ?? r.people.find((p) => p.ref === t.contactRef)?.name ?? t.contactRef}. ${t.rationale} Question : ${t.verificationQuestion}`,
    )
    .join("\n");
  const report =
    r.sections
      .slice()
      .sort((a, b) => a.number - b.number)
      .map(
        (s) =>
          `## ${s.number}. ${SECTION_TITLES[s.number - 1]}\n\n${s.body}\n\n${s.sourceIds
            .map((id) => {
              const source = r.sources.find((x) => x.id === id)!;
              return `[${source.title}](${source.url})`;
            })
            .join(" · ")}`,
      )
      .join("\n\n") +
    `\n\n### Cibles proposées\n${targetText}\n\n### Signaux\n${r.signals.map((s) => `- **${s.title}** — [F] ${s.fact}\n  [H/D] ${s.interpretation}`).join("\n")}\n\n### Score proposé\nFit ${r.scores.fit}/30 ; Pain ${r.scores.pain}/30 ; Timing ${r.scores.timing}/20 ; Persona ${r.scores.persona}/20. ${r.scores.reason}\n\n### Contrôle\n${item.audit?.summary}\nVerdict : ${r.verdict}.\nLimites : ${r.limitations}\nProchaine vérification : ${r.nextVerification}` +
    `\n\n### Sources consultées\n${r.sources.map((s) => `- [${s.id} — ${s.title}](${s.url}) ; publié ${s.publishedAt ?? "date inconnue"}, consulté ${new Date().toISOString()}`).join("\n")}` +
    (r.email
      ? `\n\n### Proposition de premier message — ${wordCount(r.email.body)} mots\nObjet : ${r.email.subject}\n\n${r.email.body}\n\nUn brouillon ou une carte déjà présents sont conservés. Cette proposition ne déclenche aucun envoi.`
      : "");
  const chunks: string[] = [];
  let pending = "";
  for (const paragraph of report.split("\n\n")) {
    if (paragraph.length > 9400)
      throw new Error(
        "Un paragraphe de stratégie dépasse la taille CRM ; correction requise.",
      );
    if (pending.length + paragraph.length + 2 > 9400) {
      chunks.push(pending);
      pending = "";
    }
    pending += (pending ? "\n\n" : "") + paragraph;
  }
  if (pending) chunks.push(pending);
  const noteIds: string[] = [];
  for (const [i, body] of chunks.entries()) {
    const note = addProspectActivity(cid, {
      type: "note",
      source: "automation",
      actorRole: "b2b_orchestrator",
      eventType: i === 0 ? "research_completed" : "note_added",
      subject: `Analyse stratégique Caraaios ${job.createdAt.slice(0, 10)} · ${job.id.slice(0, 8)} (${i + 1}/${chunks.length})`,
      body,
      idempotencyKey: `b2b:${item.id}:strategy:${i}`,
      metadata: {
        b2b_job_id: job.id,
        ...(item.input.sourcingRunId ? {sourcing_run_id:item.input.sourcingRunId, registry_siren:item.input.registrySiren} : {}),
        source_urls: r.sources.map((s) => s.url),
        signals: r.signals,
        targets: r.targets,
      },
      reportingTimezone: "Europe/Paris",
    });
    if (!note) throw new Error("L’analyse n’a pas été enregistrée.");
    noteIds.push(note.activity.id);
  }
  item.receipts.strategyNoteIds = noteIds;
  item.receipts.targetContactIds = refs;
  item.receipts.targetDetails = r.targets.map((t) => ({
    ...t,
    name:
      known.find((p) => p.ref === t.contactRef)?.name ??
      r.people.find((p) => p.ref === t.contactRef)?.name ??
      t.contactRef,
    contactId: refs[t.contactRef],
  }));
  checkpointPipelineItem(item, token);
  if (r.email && r.verdict === "ready") {
    const contactId = refs[r.email.contactRef];
    const contact = getProspect(cid)!.contacts.find(
      (person) => person.id === contactId,
    )!;
    const existingCard = listEmailReviewCardsForAccount(cid).find(
      (card) =>
        card.prospectId === cid &&
        (card.contactId === contactId ||
          Boolean(
            contact.email &&
            card.recipientEmail &&
            contact.email.toLowerCase() === card.recipientEmail.toLowerCase(),
          ) ||
          companyNameKey(card.contactName) === companyNameKey(contact.name)),
    );
    // Existing delivery/schedule snapshots and first-contact history are immutable here.
    const db = emailReviewDatabase();
    const submitted = db
      .prepare(
        `SELECT 1 FROM prospect_factory_email_deliveries WHERE prospect_id=? AND (contact_id=? OR contact_id IS NULL) AND state IN ('sent','sending','unknown') UNION ALL SELECT 1 FROM prospect_factory_email_schedules WHERE prospect_id=? AND state<>'cancelled' LIMIT 1`,
      )
      .get(cid, contactId, cid);
    const automatic = job.config.mode === "auto";
    const published = r.email.publishedAddress;
    const addressSource = r.sources.find((source) => source.id === published?.sourceId);
    const messageSignal = r.signals.find((signal) => r.email!.signalIds.includes(signal.id));
    const signalSource = r.sources.find((source) => messageSignal?.sourceIds.includes(source.id));
    const addressChecked = item.receipts.publishedAddressCheckedAt;
    const signing = automatic && !existingCard ? prepareSignature(r.email.body) : null;
    const proofs = published && addressSource && typeof addressChecked === "string" && messageSignal && signalSource ? {
      signal: {fact:messageSignal.fact, url:signalSource.url, publishedAt:signalSource.publishedAt},
      address: {url:addressSource.url, observedAt:addressChecked},
    } : null;
    if (
      submitted ||
      [
        "contacted",
        "in_conversation",
        "opportunity",
        "won",
        "lost",
        "disqualified",
      ].includes(getProspect(cid)!.qualification.status)
    ) {
      item.receipts.matchingSkipped =
        "Un échange ou un envoi existe déjà : le nouveau J0 reste dans le résultat du lot, sans nouvelle carte de premier contact.";
    } else if (existingCard) {
      item.receipts.matchingCardId = existingCard.id;
      item.receipts.matchingReused = true;
      if (existingCard.contactId !== contactId)
        item.receipts.matchingContactLinkToReview = true;
      item.receipts.matchingSkipped =
        existingCard.contactId === contactId
          ? "Une carte pour ce contact existe déjà : elle est conservée. La proposition actualisée est dans la stratégie et le dossier du lot, sans carte en double."
          : "Une carte au même nom ou à la même adresse existe déjà : elle est conservée sans nouvelle carte. Le rattachement au contact est à relire ; la proposition actualisée figure dans la stratégie.";
      const draft = listProspectEmailDrafts(cid).find(
        (d) => d.versions[0]?.contactId === contactId,
      );
      if (draft) item.receipts.draftId = draft.id;
      if (automatic && existingCard.contactId === contactId) {
        const evidence = legacyWaveProofs(existingCard) ?? (
          existingCard.preparation ? {signal:existingCard.preparation.signal,address:existingCard.preparation.address} :
          existingCard.subject === r.email.subject && existingCard.body === r.email.body ? proofs : null);
        if (evidence) {
          const prepared = verifyMatchingPreparation(existingCard,job.id,evidence);
          if (prepared.cardId) item.receipts.matchingPrepared = true;
          else item.receipts.matchingSkipped = prepared.error;
        }
      }
    } else if (automatic && (!proofs || !published || (contact.email && contact.email.toLowerCase() !== published.email.toLowerCase()))) {
      item.receipts.matchingSkipped = "L’adresse professionnelle publiée reste à vérifier ou diffère de l’adresse existante. Proposition conservée dans la stratégie.";
    } else if (automatic && published && firstContactBlocker(cid, contactId, published.email)) {
      item.receipts.matchingSkipped = "Historique de contact ou de programmation à examiner. Proposition conservée dans la stratégie.";
    } else if (signing && !signing.ok) {
      item.receipts.matchingSkipped = signing.error;
    } else {
      if (automatic && published && !contact.email) updateProspectContact(cid,contactId,{email:published.email});
      const draft = createProspectEmailDraft(
        cid,
        { contactId, subject: r.email.subject, body: r.email.body },
        { idempotencyKey: automatic ? `b2b-prep-j0:${contactId}` : `b2b:${item.id}:draft` },
      );
      if (!draft) throw new Error("Brouillon non enregistré.");
      item.receipts.draftId = draft.id;
      const key = `copywriting:${draft.id}`,
        card = getEmailReviewCard(key);
      if (
        ![
          "review",
          "sent",
          "scheduled",
          "sending",
          "scheduling",
          "unknown",
          "schedule_unknown",
        ].includes(card.state)
      )
        updateEmailReview(key, card.revision, "review");
      item.receipts.matchingCardId = key;
      if (automatic && proofs) {
        const prepared = verifyMatchingPreparation(getEmailReviewCard(key),job.id,proofs);
        if (prepared.cardId) item.receipts.matchingPrepared = true;
        else item.receipts.matchingSkipped = prepared.error;
      }
    }
  }
  checkpointPipelineItem(item, token);
  const saved = assembleProspectStrategies(listProspectStrategyActivities(cid));
  if (
    !saved.some(
      (s) =>
        s.title.includes(job.id.slice(0, 8)) && s.missingParts.length === 0,
    )
  )
    throw new Error("Relecture : stratégie incomplète.");
  if (
    item.receipts.draftId &&
    !listProspectEmailDrafts(cid).some((d) => d.id === item.receipts.draftId)
  )
    throw new Error("Relecture : brouillon absent.");
  item.receipts.verifiedAt = new Date().toISOString();
  item.metrics.emailWordCount = r.email ? wordCount(r.email.body) : null;
  const ready = r.verdict === "ready" && (job.config.mode !== "auto" || item.receipts.matchingPrepared);
  item.state = ready ? "completed" : "needs_enrichment";
  if (!ready && typeof item.receipts.matchingSkipped === "string") item.error = item.receipts.matchingSkipped;
}
export type PipelineDependencies = {
  model: typeof runStructuredModel;
  evidence: typeof verifyEvidence;
};
function recordModelCall(item: PipelineItem, kind: string, metrics: unknown) {
  const calls = Array.isArray(item.metrics.modelCalls)
    ? item.metrics.modelCalls
    : [];
  item.metrics.modelCalls = [
    ...calls,
    { kind, attempt: item.attempts, at: new Date().toISOString(), metrics },
  ];
}
export async function advancePipeline(
  deps: PipelineDependencies = {
    model: runStructuredModel,
    evidence: verifyEvidence,
  },
) {
  const claimed = claimPipelineItem();
  if (!claimed) return { worked: false };
  const { item, job, token } = claimed;
  const folder = join(privatePipelineRoot(), job.id, item.id);
  await mkdir(folder, { recursive: true });
  try {
    if (item.stage === "collect") {
      const reusable = job.config.mode === "auto" && item.prospectId
        ? listEmailReviewCardsForAccount(item.prospectId).flatMap((card) => {
          if (card.state !== "review" || !card.contactId) return [];
          const proof = card.preparation
            ? {signal:card.preparation.signal,address:card.preparation.address}
            : legacyWaveProofs(card);
          return proof ? [{card,proof}] : [];
        }) : [];
      if (reusable.length === 1 && getPipelineJob(job.id)?.state === "active") {
        const {card,proof} = reusable[0];
        const result = verifyMatchingPreparation(card,job.id,proof);
        item.receipts.matchingCardId = card.id;
        item.receipts.matchingReused = true;
        item.receipts.matchingPrepared = Boolean(result.cardId);
        item.receipts.preparationSources = proof;
        item.receipts.strategyReused = true;
        item.receipts.verifiedAt = new Date().toISOString();
        item.metrics.emailWordCount = wordCount(card.body);
        item.stage = "done";
        item.state = result.cardId ? "completed" : "needs_enrichment";
        item.error = result.error;
      } else {
        await collect(item, job, token, folder);
        item.stage = "research";
        item.state = "queued";
      }
    } else if (item.stage === "research") {
      const context = await contextFor(item, job);
      await writeFile(
        join(folder, "context.json"),
        JSON.stringify(context, null, 2),
      );
      const output = await deps.model(
        "research",
        context,
        join(folder, `research-${item.attempts}`),
      );
      item.metrics.research = output.metrics;
      recordModelCall(item, "research", output.metrics);
      if (
        output.metrics.provider === "codex_cli" &&
        !output.metrics.webSearches
      )
        throw new Error("Aucune recherche web observée : analyse non validée.");
      try {
        item.research = validateResearch(
          normalizeResearchEvidence(output.value),
          context.people.map((p) => p.ref),
        );
        item.receipts.targetDetails = item.research.targets.map((t) => ({
          ...t,
          name:
            context.people.find((p) => p.ref === t.contactRef)?.name ??
            item.research!.people.find((p) => p.ref === t.contactRef)?.name ??
            t.contactRef,
        }));
        item.stage = "verify";
        item.state = "queued";
      } catch (error) {
        if (item.receipts.repairCount) throw error;
        item.research = researchSchema.parse(output.value);
        item.audit = {
          passed: false,
          checkedSourceIds: [],
          issues: [error instanceof Error ? error.message : "Contrat invalide"],
          summary: "Correction du contrat de sortie requise.",
        };
        item.receipts.repairCount = 1;
        item.state = "queued";
      }
    } else if (item.stage === "verify") {
      const context = await contextFor(item, job);
      item.research = validateResearch(
        normalizeResearchEvidence(item.research),
        context.people.map((p) => p.ref),
      );
      const pages = await deps.evidence(item.research.sources);
      await writeFile(
        join(folder, "evidence.json"),
        JSON.stringify(pages, null, 2),
      );
      const output = await deps.model(
        "audit",
        {
          dossier: item.research,
          knownPeople: context.people,
          company: context.company,
          registry: context.registry,
          registryHints: context.registryHints,
          existingOutreach: context.existingOutreach,
          replies: context.replies,
          sourceInput: context.input.source ?? null,
          pages,
        },
        join(folder, `audit-${item.attempts}`),
      );
      item.metrics.audit = output.metrics;
      recordModelCall(item, "audit", output.metrics);
      item.audit = auditSchema.parse(output.value);
      if (
        output.metrics.provider === "codex_cli" &&
        !output.metrics.webSearches
      )
        item.audit = {
          ...item.audit,
          passed: false,
          issues: [
            ...item.audit.issues,
            "Aucune vérification web indépendante observée.",
          ],
        };
      const required = new Set([
        ...item.research.signals.flatMap((s) => s.sourceIds),
        ...item.research.people.flatMap((p) => p.sourceIds),
        ...item.research.sections.flatMap((s) => s.sourceIds),
      ]);
      const published = item.research.email?.publishedAddress;
      const checkedAddress = published && pages.find((page) => page.id === published.sourceId);
      if (published && checkedAddress && checkedAddress.quoteFound
        && item.audit.checkedSourceIds.includes(published.sourceId)) {
        item.receipts.publishedAddressCheckedAt = checkedAddress.checkedAt;
      } else {
        delete item.receipts.publishedAddressCheckedAt;
      }
      if (
        [...required].some((id) => !item.audit!.checkedSourceIds.includes(id))
      )
        item.audit = {
          ...item.audit,
          passed: false,
          issues: [
            ...item.audit.issues,
            "Des sources utilisées n’ont pas été vérifiées par l’audit.",
          ],
        };
      if (item.audit.passed) {
        item.stage = "apply";
        item.state = "queued";
      } else if (!item.receipts.repairCount) {
        item.receipts.repairCount = 1;
        item.metrics.firstAudit = item.metrics.audit;
        item.stage = "research";
        item.state = "queued";
      } else {
        item.state = "needs_enrichment";
        item.error =
          item.audit.issues.join("\n").slice(0, 6000) ||
          "Audit non concluant ; dossier conservé pour correction.";
      }
    } else if (item.stage === "apply") {
      if (!item.audit?.passed)
        throw new Error("L’audit doit réussir avant l’enregistrement métier.");
      if (getPipelineJob(job.id)?.state !== "active") {
        item.state = "queued";
      } else {
        const context = await contextFor(item, job);
        await applyResearch(item, job, token, context.people);
        item.stage = "done";
      }
    }
    item.error = item.state === "needs_enrichment" ? item.error : null;
  } catch (e) {
    item.state = "failed";
    item.error = e instanceof Error ? e.message : "Étape interrompue.";
  }
  // A cancelled job cannot silently enqueue another stage after a long model call.
  if (getPipelineJob(job.id)?.state === "cancelled" && item.state === "queued")
    item.state = "cancelled";
  savePipelineItem(item, token);
  return {
    worked: true,
    itemId: item.id,
    stage: item.stage,
    state: item.state,
    error: item.error,
  };
}
export function pipelineMarkdown(job: PipelineJob) {
  return (
    `# Lot B2B Caraaios ${job.id}\n\nCréé le ${job.createdAt}. Aucun envoi ni programmation par l’orchestrateur.\n\n` +
    job.items
      .map((i) => {
        const r = i.research,
          details = i.receipts.targetDetails as
            { contactRef: string; name: string }[] | undefined;
        if (i.receipts.strategyReused) {
          const proof = i.receipts.preparationSources as {signal:{fact:string;url:string};address:{url:string}};
          return `## ${i.input.companyName ?? i.input.companyId}\n\n${i.receipts.matchingPrepared ? "Carte signée relue dans le matching." : i.error ?? "Carte à vérifier."}\n\n${proof.signal.fact}\n\n[Signal](${proof.signal.url}) · [Adresse professionnelle](${proof.address.url})\n\n`;
        }
        const roleLabels = {
          entry_point: "Point d’entrée",
          potential_champion: "Champion potentiel",
          potential_sponsor: "Sponsor potentiel",
        };
        const targets =
          r?.targets
            .map(
              (t) =>
                `- **${roleLabels[t.role]} : ${details?.find((x) => x.contactRef === t.contactRef)?.name ?? r.people.find((x) => x.ref === t.contactRef)?.name ?? t.contactRef}**. ${t.rationale}\n  À vérifier : ${t.verificationQuestion}`,
            )
            .join("\n") ?? "";
        const sourceInput = i.input.source
          ? `## Données Apollo conservées\n\nObservation du ${i.input.source.observedDate}. Données fournisseur non confirmées ; localisation individuelle, pas siège. ${i.input.source.reference}\n\n\`\`\`json\n${JSON.stringify(i.input.source, null, 2).replaceAll("```", "\\u0060\\u0060\\u0060")}\n\`\`\`\n\n`
          : "";
        return `# ${i.input.companyName ?? i.input.companyId}\n\nÉtat : ${i.state}. ${i.error ?? ""}\n\n${sourceInput}${
          r
            ? r.sections
                .slice()
                .sort((a, b) => a.number - b.number)
                .map(
                  (s) =>
                    `## ${s.number}. ${SECTION_TITLES[s.number - 1]}\n\n${s.body}`,
                )
                .join("\n\n")
            : "Analyse en attente."
        }\n\n## Interlocuteurs\n\n${targets || "Interlocuteurs à identifier."}\n\n## Signaux\n\n${r?.signals.map((s) => `- **${s.title}** (${s.eventDate ?? "date inconnue"})\n  [F] ${s.fact}\n  [D/H] ${s.interpretation} Sources : ${s.sourceIds.join(", ")}`).join("\n") ?? ""}\n\n${r?.email ? `## Cold email (${wordCount(r.email.body)} mots)\n\nObjet : ${r.email.subject}\n\n${r.email.body}` : "Aucun email défendable produit."}\n\n## Limites et audit\n\n${r?.limitations ?? ""}\n\nProchaine vérification : ${r?.nextVerification ?? "En attente"}\n\n${i.audit?.summary ?? "Audit en attente"}\n\n## Sources\n\n${r?.sources.map((s) => `- [${s.id} — ${s.title}](${s.url}) ; publication : ${s.publishedAt ?? "inconnue"}.`).join("\n") ?? ""}\n\n## Consommation mesurée\n\n\`\`\`json\n${JSON.stringify(i.metrics, null, 2)}\n\`\`\`\n\n## Références CRM et vérification\n\n\`\`\`json\n${JSON.stringify(i.receipts, null, 2)}\n\`\`\`\n\n`;
      })
      .join("\n---\n\n")
  );
}
