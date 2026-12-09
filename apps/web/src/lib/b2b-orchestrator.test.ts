import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  auditSchema,
  parseCompanyList,
  normalizeResearchEvidence,
  SECTION_TITLES,
  validateResearch,
  wordCount,
  type Research,
  type ApolloSource,
} from "./b2b-orchestrator-contract";
import { publicAddress } from "./b2b-orchestrator-evidence";
import { structuredSchema } from "./b2b-orchestrator-model";
import {
  companySiteKey,
  professionalIdentity,
} from "./b2b-orchestrator-identity";

mkdirSync(resolve("tmp"), { recursive: true });
const temp = mkdtempSync(resolve("tmp/b2b-orchestrator-test-"));
let crm: typeof import("./prospect-factory-crm-db"),
  store: typeof import("./b2b-orchestrator-db"),
  service: typeof import("./b2b-orchestrator-service");
beforeAll(async () => {
  crm = await import("./prospect-factory-crm-db");
  store = await import("./b2b-orchestrator-db");
  service = await import("./b2b-orchestrator-service");
});
beforeEach(() => {
  crm.closeProspectCrmDatabase();
  process.env.PROSPECTS_CRM_DB_PATH = join(
    temp,
    `${crypto.randomUUID()}.sqlite`,
  );
  process.env.B2B_PIPELINE_DATA_DIR = join(temp, "private");
});
afterAll(() => {
  crm.closeProspectCrmDatabase();
  delete process.env.PROSPECTS_CRM_DB_PATH;
  delete process.env.B2B_PIPELINE_DATA_DIR;
});
function account(status: "to_qualify" | "contacted" = "to_qualify") {
  const p = crm.addProspect({
    warehouseId: `manual:${crypto.randomUUID()}`,
    snapshot: {
      dedupeKey: "test",
      companyName: "Exemple B2B",
      commercialName: "Exemple B2B",
      country: "France",
      territory: "France",
      region: null,
      city: null,
      vertical: "Logiciel",
      recordOrigin: "manual",
      sourceUrls: "https://example.test",
      leadScore: 0,
      certification: "bronze",
      website: "https://example.test",
    },
    qualification: { status },
  });
  const c = crm.createProspectContact(p.id, {
    name: "Camille Martin",
    email: "camille@example.test",
    inputTitle: "Channel Manager",
  });
  return { p, c };
}
function research(ref: string): Research {
  const prose =
    "[F] L’entreprise propose un service B2B et un programme partenaires documenté dans la source citée. [D] Le suivi de plusieurs partenaires peut nécessiter des contributions provenant de plusieurs équipes. [H] L’existence d’une préparation manuelle doit être vérifiée ; les sources publiques ne permettent pas de l’affirmer. La prochaine étape est d’identifier les participants et les validations de la revue, sans présumer de leurs outils ou de leur budget.";
  return {
    identity: {
      resolved: true,
      companyName: "Exemple B2B",
      website: "https://example.test",
      country: "France",
      reason: "Site officiel concordant.",
    },
    verdict: "ready",
    businessSummary: "Services B2B avec un programme partenaires.",
    sections: SECTION_TITLES.map((_, i) => ({
      number: i + 1,
      body: prose,
      sourceIds: ["s1"],
    })),
    sources: [
      {
        id: "s1",
        url: "https://example.test/partners",
        title: "Programme partenaires",
        kind: "primary",
        publishedAt: null,
        quote: "Le programme prévoit une revue trimestrielle des partenaires.",
      },
    ],
    signals: [
      {
        id: "qbr",
        title: "Revues partenaires",
        fact: "Une revue trimestrielle est documentée.",
        interpretation: "La préparation reste à qualifier.",
        sourceIds: ["s1"],
        eventDate: null,
      },
    ],
    people: [],
    targets: [
      {
        role: "entry_point",
        contactRef: ref,
        rationale: "Proche du suivi partenaire.",
        verificationQuestion: "Qui prépare la revue ?",
      },
      {
        role: "potential_champion",
        contactRef: ref,
        rationale: "Responsable opérationnel plausible.",
        verificationQuestion: "Ce cycle relève-t-il de vous ?",
      },
    ],
    scores: {
      fit: 22,
      pain: 9,
      timing: 5,
      persona: 10,
      reason: "Processus documenté, douleur inconnue.",
    },
    email: {
      contactRef: ref,
      subject: "Préparation des revues partenaires",
      body: "Bonjour Camille,\n\nJe suis Dorian, fondateur de Caraaios. Votre programme partenaires prévoit des revues trimestrielles avec les équipes commerciales.\n\nChez l’un de nos clients, une KAM préparait les bilans d’activité de douze partenaires ; cette préparation était devenue trop lourde. Je cherche à comprendre comment ce cycle est organisé dans d’autres équipes.\n\nCes revues partent-elles déjà d’un suivi commun, ou faut-il encore réunir plusieurs contributions avant l’échange ?\n\nDorian",
      signalIds: ["qbr"],
    },
    limitations: "La douleur, le sponsor et le budget restent à confirmer.",
    nextVerification:
      "Qualifier la préparation avec le responsable opérationnel.",
  };
}
function deps(r: Research): Parameters<typeof service.advancePipeline>[0] {
  return {
    model: async (kind) => ({
      value:
        kind === "research"
          ? r
          : {
              passed: true,
              checkedSourceIds: ["s1"],
              issues: [],
              summary: "Sources et mail vérifiés.",
            },
      metrics: {
        provider: "test",
        usage: [],
        costUsd: null,
        costReason: "Test isolé",
        webSearches: 0,
      },
    }),
    evidence: async (sources) =>
      sources.map((s) => ({
        id: s.id,
        url: s.url,
        status: 200,
        quoteFound: true,
        checkedAt: new Date().toISOString(),
        text: s.quote,
        error: null,
      })),
  };
}
const apolloSource = (linkedin?: string): ApolloSource => ({
  type: "apollo_export",
  companyUrl: "https://app.apollo.io/#/organizations/000000000000000000000001",
  observedDate: "2026-10-28",
  reference: "Apollo export test",
  employeeCount: 30,
  contacts: [
    {
      name: "Camille Martin",
      title: "Channel Manager",
      apolloUrl: "https://app.apollo.io/#/people/000000000000000000000002",
      rowReference: "page 1, ligne 1",
      ...(linkedin ? { linkedin } : {}),
    },
  ],
});
function job(id: string, key = crypto.randomUUID()) {
  return store.createPipelineJob({
    idempotencyKey: key,
    companies: [{ companyId: id }],
    config: {
      campaign: "auto",
      discoverEmployees: false,
      maxProfiles: 25,
      maxApifyUsd: 0,
      perCompanyApifyUsd: 0.15,
    },
  });
}
describe("Contrats B2B", () => {
  it("accepte une liste libre et les CSV cités français/anglais", () => {
    expect(parseCompanyList("Acme, Inc.\nAutre société")).toHaveLength(2);
    expect(
      parseCompanyList(
        'company_name;country;website\r\n"Acme; France";France;https://example.test',
      )[0],
    ).toEqual({
      companyName: "Acme; France",
      country: "France",
      website: "https://example.test",
    });
    expect(() =>
      parseCompanyList('company_name,country\n"Acme,France'),
    ).toThrow();
  });
  it("refuse un J0 trop long, une source absente et un faux contact", () => {
    const r = research("crm:test");
    expect(validateResearch(r, ["crm:test"]).verdict).toBe("ready");
    expect(() =>
      validateResearch(
        {
          ...r,
          email: {
            ...r.email!,
            body: "Caraaios Dorian ? " + "mot ".repeat(100),
          },
        },
        ["crm:test"],
      ),
    ).toThrow("100 mots");
    expect(() => validateResearch(r, [])).toThrow("cible");
    expect(() => validateResearch({ ...r, sources: [] }, ["crm:test"])).toThrow(
      "source absente",
    );
    expect(() =>
      validateResearch(
        {
          ...r,
          people: [
            {
              ref: "crm:test",
              name: "Autre identité",
              title: "CFO",
              linkedin: null,
              employment: "current",
              sourceIds: ["s1"],
            },
          ],
        },
        ["crm:test"],
      ),
    ).toThrow("référence CRM");
    expect(() =>
      validateResearch(
        { ...r, sources: [{ ...r.sources[0], publishedAt: "2026-02-30" }] },
        ["crm:test"],
      ),
    ).toThrow("Date");
    expect(() =>
      validateResearch(
        {
          ...r,
          email: {
            ...r.email!,
            body: r.email!.body.replace(
              "Chez l’un de nos clients",
              "Notre guide documente",
            ),
          },
        },
        ["crm:test"],
      ),
    ).toThrow("instructions internes");
  });

  it("normalise les dates partielles et conserve l'adresse citée dans un extrait court", () => {
    const ref = "crm:camille";
    const input = research(ref);
    input.sources[0].publishedAt = "2026-07";
    input.signals[0].eventDate = "2026";
    input.sources[0].quote = `${Array(30).fill("contexte").join(" ")} contact@example.com`;
    input.email!.publishedAddress = {email:"contact@example.com", sourceId:"s1"};
    const normalized = normalizeResearchEvidence(input);
    expect(normalized.sources[0].publishedAt).toBeNull();
    expect(normalized.signals[0].eventDate).toBeNull();
    expect(wordCount(normalized.sources[0].quote)).toBeLessThanOrEqual(25);
    expect(normalized.sources[0].quote).toContain("contact@example.com");
    expect(validateResearch(normalized,[ref]).sources[0].publishedAt).toBeNull();
  });
  it("garde le schéma structuré strict et refuse les IP privées", () => {
    const schema = structuredSchema(auditSchema);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toContain("passed");
    for (const ip of [
      "127.0.0.1",
      "10.0.0.2",
      "172.18.1.1",
      "169.254.169.254",
      "::1",
      "::ffff:127.0.0.1",
      "fd00::1",
    ])
      expect(publicAddress(ip)).toBe(false);
    expect(publicAddress("8.8.8.8")).toBe(true);
  });
});
describe("Orchestration persistante et intégration CRM", () => {
  it("ingère une source Apollo dans la recherche et conserve le contact sans envoi", async () => {
    const { p } = account(),
      source = apolloSource("https://www.linkedin.com/in/camille-source-test");
    source.contacts[0].name = "Camille Source";
    const j = store.createPipelineJob({
      idempotencyKey: crypto.randomUUID(),
      companies: [{ companyId: p.id, source }],
      config: {
        campaign: "B",
        discoverEmployees: false,
        maxProfiles: 25,
        maxApifyUsd: 0,
        perCompanyApifyUsd: 0.15,
      },
    });
    const r = research("apollo:000000000000000000000002"),
      d = deps(r),
      model = d!.model;
    d!.model = async (kind, input, folder) => {
      if (kind === "research")
        expect(
          (input as { people: { ref: string; name: string }[] }).people,
        ).toContainEqual(
          expect.objectContaining({
            ref: "apollo:000000000000000000000002",
            name: "Camille Source",
          }),
        );
      return model(kind, input, folder);
    };
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    const saved = store.getPipelineJob(j.id)!.items[0];
    expect(saved.state).toBe("completed");
    expect(saved.receipts.sourceNoteId).toBeTruthy();
    const imported = crm
      .getProspect(p.id)!
      .contacts.find((c) => c.name === "Camille Source")!;
    expect(imported.evidenceType).toBe("apollo_input");
    expect(imported.sourceUrl).toBe(source.contacts[0].apolloUrl);
    expect(crm.getProspect(p.id)!.qualification.status).toBe("to_qualify");
  });
  it("réutilise un contact par son URL sans créer une seconde carte lors d’un nouveau lot", async () => {
    const { p, c } = account();
    const persona = crm.createAccountPersona(p.id, {
      key: "existing-potential-champion",
      label: "Champion opérationnel potentiel",
      contactId: c.id,
      status: "identified",
      notes: "Choix utilisateur conservé",
    });
    crm.updateProspectContact(p.id, c.id, {
      linkedin: "https://www.linkedin.com/in/camille-source-test",
    });
    const draft = crm.createProspectEmailDraft(p.id, {
      contactId: c.id,
      subject: "Version utilisateur",
      body: "Texte existant à conserver",
    })!;
    const source = apolloSource(
      "https://www.linkedin.com/in/camille-source-test",
    );
    const j = store.createPipelineJob({
      idempotencyKey: crypto.randomUUID(),
      companies: [{ companyId: p.id, source }],
      config: {
        campaign: "B",
        discoverEmployees: false,
        maxProfiles: 25,
        maxApifyUsd: 0,
        perCompanyApifyUsd: 0.15,
      },
    });
    const d = deps(research(`crm:${c.id}`));
    const originalModel = d!.model;
    d!.model = async (kind, input, folder) => {
      if (kind === "audit") {
        const context = input as {
          existingOutreach: { body: string; contactRef: string }[];
          company: { status: string };
        };
        expect(
          context.existingOutreach.some(
            (message) =>
              message.body === "Texte existant à conserver" &&
              message.contactRef === `crm:${c.id}`,
          ),
        ).toBe(true);
        expect(context.company.status).toBe("to_qualify");
      }
      return originalModel(kind, input, folder);
    };
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    expect(store.getPipelineJob(j.id)!.items[0].state).toBe("completed");
    expect(store.getPipelineJob(j.id)!.items[0].receipts.matchingReused).toBe(
      true,
    );
    expect(crm.getProspect(p.id)!.contacts).toHaveLength(1);
    expect(crm.listProspectEmailDrafts(p.id)).toHaveLength(1);
    expect(crm.listProspectEmailDrafts(p.id)[0].versions[0].body).toBe(
      "Texte existant à conserver",
    );
    expect(store.getPipelineJob(j.id)!.items[0].receipts.draftId).toBe(
      draft.id,
    );
    expect(crm.listAccountPersonas(p.id)).toHaveLength(1);
    expect(crm.listAccountPersonas(p.id)[0]).toEqual(persona);
    expect(
      store.getPipelineJob(j.id)!.items[0].receipts.reusedPersonaIds,
    ).toEqual([persona.id]);
  });
  it("conserve aussi une ancienne carte au même nom qui n’est pas encore liée au contact", async () => {
    const { p, c } = account();
    crm.updateProspect(p.id, { enrichment: { contactName: c.name } });
    const prior = crm.createProspectEmailDraft(p.id, {
      contactId: null,
      subject: "Ancien premier message",
      body: "Version utilisateur sans contact lié",
    })!;
    const j = job(p.id),
      d = deps(research(`crm:${c.id}`));
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    const item = store.getPipelineJob(j.id)!.items[0];
    expect(item.state).toBe("completed");
    expect(item.receipts.matchingCardId).toBe(`copywriting:${prior.id}`);
    expect(item.receipts.matchingContactLinkToReview).toBe(true);
    expect(crm.listProspectEmailDrafts(p.id)).toHaveLength(1);
    expect(crm.listProspectEmailDrafts(p.id)[0].versions[0].body).toBe(
      "Version utilisateur sans contact lié",
    );
  });
  it("ne crée pas un homonyme supplémentaire quand seule une ressemblance de nom existe", async () => {
    const { p, c } = account(),
      source = apolloSource();
    const j = store.createPipelineJob({
      idempotencyKey: crypto.randomUUID(),
      companies: [{ companyId: p.id, source }],
      config: {
        campaign: "B",
        discoverEmployees: false,
        maxProfiles: 25,
        maxApifyUsd: 0,
        perCompanyApifyUsd: 0.15,
      },
    });
    const d = deps(research(`crm:${c.id}`));
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    expect(
      store.getPipelineJob(j.id)!.items[0].receipts.contactsToReconcile,
    ).toHaveLength(1);
    expect(crm.getProspect(p.id)!.contacts).toHaveLength(1);
  });
  it("contrôle encore le site et le nom avant la création d’une nouvelle entreprise", async () => {
    const { p, c } = account();
    const j = store.createPipelineJob({
      idempotencyKey: crypto.randomUUID(),
      companies: [
        { companyName: "Marque commerciale nouvelle", source: apolloSource() },
      ],
      config: {
        campaign: "B",
        discoverEmployees: false,
        maxProfiles: 25,
        maxApifyUsd: 0,
        perCompanyApifyUsd: 0.15,
      },
    });
    const r = research("apollo:000000000000000000000002");
    r.identity.companyName = "Marque commerciale nouvelle";
    const d = deps(r);
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    expect(store.getPipelineJob(j.id)!.items[0].state).toBe("needs_enrichment");
    expect(store.getPipelineJob(j.id)!.items[0].error).toContain(
      "site officiel",
    );
    expect(crm.listProspects({ limit: 200 }).total).toBe(1);
    expect(
      crm.getProspect(p.id)!.contacts.find((x) => x.id === c.id),
    ).toBeTruthy();
  });
  it("conserve la casse des identifiants LinkedIn opaques lors du rapprochement", () => {
    expect(
      professionalIdentity("http://es.linkedin.com/in/test-person/?trk=x"),
    ).toBe(professionalIdentity("https://www.linkedin.com/in/test-person"));
    expect(
      professionalIdentity("https://www.linkedin.com/in/ACwAAbc"),
    ).not.toBe(professionalIdentity("https://www.linkedin.com/in/ACwAABC"));
  });
  it("distingue les présences officielles d’entreprises sur le même hébergeur LinkedIn", async () => {
    expect(companySiteKey("https://in.linkedin.com/company/new-company/")).toBe(
      companySiteKey("https://www.linkedin.com/company/new-company"),
    );
    expect(companySiteKey("https://www.linkedin.com/in/person")).toBe("");
    const { p } = account();
    crm.updateProspect(p.id, {
      enrichment: {
        website: "https://www.linkedin.com/company/existing-company",
      },
    });
    const source = apolloSource("https://www.linkedin.com/in/new-contact");
    const j = store.createPipelineJob({
      idempotencyKey: crypto.randomUUID(),
      companies: [{ companyName: "Autre entreprise", source }],
      config: {
        campaign: "B",
        discoverEmployees: false,
        maxProfiles: 25,
        maxApifyUsd: 0,
        perCompanyApifyUsd: 0.15,
      },
    });
    const r = research("apollo:000000000000000000000002");
    r.identity.companyName = "Autre entreprise";
    r.identity.website = "https://www.linkedin.com/company/new-company";
    r.sources[0].url = r.identity.website;
    const d = deps(r);
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    const saved = store.getPipelineJob(j.id)!.items[0];
    expect(saved.state).toBe("completed");
    expect(saved.prospectId).not.toBe(p.id);
    expect(crm.listProspects({ limit: 10, offset: 0 }).total).toBe(2);
  });
  it("déduplique le lot, conserve l’idempotence et rejette une clé réutilisée", () => {
    const { p } = account(),
      key = crypto.randomUUID();
    const a = store.createPipelineJob({
      idempotencyKey: key,
      companies: [{ companyId: p.id }, { companyName: p.snapshot.companyName }],
      config: {
        campaign: "B",
        discoverEmployees: false,
        maxProfiles: 25,
        maxApifyUsd: 0,
        perCompanyApifyUsd: 0.15,
      },
    });
    expect(a.items).toHaveLength(1);
    expect(job(p.id).items).toHaveLength(1);
    expect(() =>
      store.createPipelineJob({
        idempotencyKey: key,
        companies: [{ companyId: p.id }],
        config: a.config,
      }),
    ).toThrow("Clé");
  });
  it("traverse collecte, recherche, audit et import sans aucun envoi ni approche", async () => {
    const { p, c } = account(),
      j = job(p.id),
      r = research(`crm:${c.id}`),
      d = deps(r);
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    const saved = store.getPipelineJob(j.id)!;
    expect(saved.items[0].state).toBe("completed");
    expect(saved.items[0].receipts.verifiedAt).toBeTruthy();
    const current = crm.getProspect(p.id)!;
    expect(current.qualification.status).toBe("to_qualify");
    expect(current.qualification.lastContactedAt).toBeNull();
    expect(
      crm
        .listAccountPersonas(p.id)
        .map((t) => t.label)
        .join(" "),
    ).toContain("Champion potentiel");
    const drafts = crm.listProspectEmailDrafts(p.id);
    expect(drafts).toHaveLength(1);
    expect(wordCount(drafts[0].versions[0].body)).toBeLessThan(100);
    const review = await import("./prospect-email-review-db");
    const card = review.getEmailReviewCard(`copywriting:${drafts[0].id}`);
    expect(card.state).toBe("review");
    expect(card.recipientEmail).toBe(c.email);
    const db = crm.getProspectCrmDatabase();
    expect(
      db
        .prepare("SELECT count(*) AS n FROM prospect_factory_email_deliveries")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      db
        .prepare("SELECT count(*) AS n FROM prospect_factory_email_schedules")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      crm.listProspectActivities(p.id).some((a) => a.actionKind === "approach"),
    ).toBe(false);
    const beforeNotes = crm.listProspectStrategyActivities(p.id).length;
    db.prepare(
      "UPDATE b2b_pipeline_items SET state='queued',stage='apply' WHERE job_id=?",
    ).run(j.id);
    db.prepare("UPDATE b2b_pipeline_jobs SET state='active' WHERE id=?").run(
      j.id,
    );
    await service.advancePipeline(d);
    expect(crm.listProspectEmailDrafts(p.id)).toHaveLength(1);
    expect(crm.listProspectStrategyActivities(p.id)).toHaveLength(beforeNotes);
  });

  it("prépare un dossier neuf et son matching signé après contrôle de l’adresse publiée", async () => {
    const review = await import("./prospect-email-review-db");
    const gmail = await import("./prospect-gmail");
    const signature = {html:"<p>Dorian Exemple</p>",text:"Dorian Exemple"};
    const {vi} = await import("vitest");
    vi.stubEnv("GMAIL_CLIENT_ID","fixture-client");
    vi.stubEnv("GMAIL_CLIENT_SECRET","fixture-secret");
    vi.stubEnv("GMAIL_TOKEN_ENCRYPTION_KEY","fixture-key");
    try {
      review.emailReviewDatabase().prepare(`INSERT INTO prospect_factory_gmail_connection
        (id,email,refresh_token_encrypted,signature_html,signature_text,connected_at)
        VALUES(1,?,?,?,?,?)`).run("prospection@example.com",gmail.encryptGmailToken("fixture"),signature.html,signature.text,new Date().toISOString());
      const {p,c} = account();
      const r = research(`crm:${c.id}`);
      r.email!.body = "Bonjour Camille,\n\nJe suis Dorian, fondateur de Caraaios. Nous conseillons les entreprises sur leur transformation numérique. Votre programme partenaires prévoit une revue trimestrielle.\n\nComment la dernière version de la revue est-elle transmise aux participants ?\n\nDorian";
      r.email!.publishedAddress = {email:c.email!,sourceId:"s1"};
      r.sources[0].quote = `Camille Martin · ${c.email}`;
      const config = {mode:"auto",campaign:"B",discoverEmployees:false,maxProfiles:10,maxApifyUsd:0,perCompanyApifyUsd:.15} as const;
      const input = {idempotencyKey:"signed-new-account",companies:[{companyId:p.id}],config};
      const job = store.createPipelineJob(input);
      for (let i=0;i<4;i++) await service.advancePipeline(deps(r));
      const finished = store.getPipelineJob(job.id)!;
      expect(finished.items[0].state).toBe("completed");
      const key = finished.items[0].receipts.matchingCardId as string;
      const card = review.getEmailReviewCard(key);
      expect(card).toMatchObject({
        state:"review",signatureHtml:signature.html,deliveryId:null,schedule:null,
        preparation:{batchId:job.id,senderEmail:"prospection@example.com",address:{url:r.sources[0].url}},
      });
      expect(store.createPipelineJob(input).id).toBe(job.id);
      const reused = store.createPipelineJob({...input,idempotencyKey:"signed-reused-account"});
      await service.advancePipeline(deps(r));
      expect(store.getPipelineJob(reused.id)!.items[0].receipts.matchingCardId).toBe(key);
      expect(review.getEmailReviewCard(key).preparationBatchIds).toEqual(expect.arrayContaining([job.id,reused.id]));
      expect(review.listEmailReviewCardsForAccount(p.id)).toHaveLength(1);
      expect(crm.listProspectActivities(p.id,100).some((item)=>item.type==="email")).toBe(false);
    } finally { vi.unstubAllEnvs(); }
  });
  it("conserve les cartes existantes et n’ajoute pas de nouveau J0 pour un compte contacté", async () => {
    const { p, c } = account("contacted");
    const draft = crm.createProspectEmailDraft(p.id, {
      contactId: c.id,
      subject: "Version utilisateur",
      body: "Message utilisateur",
    })!;
    const j = job(p.id),
      d = deps(research(`crm:${c.id}`));
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    expect(crm.listProspectEmailDrafts(p.id)).toHaveLength(1);
    expect(crm.listProspectEmailDrafts(p.id)[0].id).toBe(draft.id);
    expect(crm.listProspectEmailDrafts(p.id)[0].versions[0].body).toBe(
      "Message utilisateur",
    );
    expect(
      store.getPipelineJob(j.id)!.items[0].receipts.matchingSkipped,
    ).toBeTruthy();
  });
  it("complète un nom tronqué prouvé sans remplacer ses coordonnées", async () => {
    const { p, c } = account();
    crm.updateProspectContact(p.id, c.id, {
      name: "Camille Mart...",
      linkedin: "https://www.linkedin.com/in/camille-fixture",
    });
    const j = job(p.id),
      r = research(`crm:${c.id}`);
    r.sources[0].quote = "Camille Martin est Channel Manager.";
    r.people = [
      {
        ref: "public:camille",
        name: "Camille Martin",
        title: "Channel Manager",
        linkedin: "https://www.linkedin.com/in/camille-fixture",
        employment: "current",
        sourceIds: ["s1"],
      },
    ];
    const d = deps(r);
    for (let i = 0; i < 4; i++) await service.advancePipeline(d);
    expect(store.getPipelineJob(j.id)!.items[0].state).toBe("completed");
    const current = crm.getProspect(p.id)!;
    expect(current.contacts).toHaveLength(1);
    expect(current.contacts[0].name).toBe("Camille Martin");
    expect(current.contacts[0].email).toBe(c.email);
    expect(
      store.getPipelineJob(j.id)!.items[0].receipts.completedNames,
    ).toHaveLength(1);
  });
  it("conserve aussi les profils au-delà de la limite du contexte IA", async () => {
    const { p, c } = account(),
      j = job(p.id),
      manifestPath = join(temp, "manifest-many.json");
    writeFileSync(
      manifestPath,
      JSON.stringify({
        actor: "fixture",
        source_reference: "Replay local sans coût",
        people: Array.from({ length: 401 }, (_, i) => ({
          name: `Personne ${i}`,
          title: "Finance Manager",
          linkedin_url: `https://www.linkedin.com/in/fixture-${i}`,
          employment_status: "uncertain",
        })),
      }),
    );
    crm
      .getProspectCrmDatabase()
      .prepare(
        "UPDATE b2b_pipeline_items SET stage='research',receipts_json=? WHERE job_id=?",
      )
      .run(JSON.stringify({ manifestPath }), j.id);
    const d = deps(research(`crm:${c.id}`)),
      model = d!.model;
    d!.model = async (kind, input, folder) => {
      if (kind === "research") {
        const context = input as { people: unknown[]; rosterCount: number };
        expect(context.people).toHaveLength(400);
        expect(context.rosterCount).toBe(402);
      }
      return model(kind, input, folder);
    };
    for (let i = 0; i < 3; i++) await service.advancePipeline(d);
    expect(store.getPipelineJob(j.id)!.items[0].state).toBe("completed");
    expect(crm.getProspect(p.id)!.contacts).toHaveLength(402);
    expect(
      crm.getProspect(p.id)!.contacts.find((x) => x.name === "Personne 400")!
        .sourceRowOrRecord,
    ).toContain("uncertain");
  }, 20_000);
  it("corrige une sortie invalide une seule fois et compte les deux appels", async () => {
    const { p, c } = account(),
      j = job(p.id),
      r = research(`crm:${c.id}`),
      d = deps(r),
      model = d!.model;
    let n = 0;
    d!.model = async (kind, input, folder) => {
      const result = await model(kind, input, folder);
      if (kind === "research" && n++ === 0)
        return {
          ...result,
          value: {
            ...r,
            email: {
              ...r.email!,
              body: r.email!.body + " Une seconde question ?",
            },
          },
        };
      if (kind === "research")
        expect(
          (input as { repairFeedback: unknown }).repairFeedback,
        ).toBeTruthy();
      return result;
    };
    for (let i = 0; i < 5; i++) await service.advancePipeline(d);
    const item = store.getPipelineJob(j.id)!.items[0];
    expect(item.state).toBe("completed");
    expect(item.receipts.repairCount).toBe(1);
    expect(item.metrics.modelCalls).toHaveLength(3);
  });
  it("bloque un audit négatif avant les écritures métier", async () => {
    const { p, c } = account(),
      j = job(p.id),
      d = deps(research(`crm:${c.id}`));
    d!.model = async (kind) => ({
      value:
        kind === "research"
          ? research(`crm:${c.id}`)
          : {
              passed: false,
              checkedSourceIds: [],
              issues: ["Signal non confirmé"],
              summary: "Vérification insuffisante",
            },
      metrics: {
        provider: "test",
        usage: [],
        costUsd: null,
        costReason: "Test",
        webSearches: 0,
      },
    });
    for (let i = 0; i < 5; i++) await service.advancePipeline(d);
    expect(store.getPipelineJob(j.id)!.items[0].state).toBe("needs_enrichment");
    expect(crm.listProspectEmailDrafts(p.id)).toHaveLength(0);
    expect(crm.listProspectStrategyActivities(p.id)).toHaveLength(0);
  });
  it("respecte pause, annulation et la lease de reprise", () => {
    const { p } = account(),
      j = job(p.id);
    store.controlPipelineJob(j.id, "pause");
    expect(store.claimPipelineItem()).toBeNull();
    store.controlPipelineJob(j.id, "resume");
    const first = store.claimPipelineItem()!;
    expect(store.claimPipelineItem()).toBeNull();
    crm
      .getProspectCrmDatabase()
      .prepare(
        "UPDATE b2b_pipeline_items SET lease_until='2000-01-01T00:00:00Z' WHERE id=?",
      )
      .run(first.item.id);
    const second = store.claimPipelineItem()!;
    expect(second.token).not.toBe(first.token);
    expect(() => store.savePipelineItem(first.item, first.token)).toThrow(
      "repris",
    );
    store.controlPipelineJob(j.id, "cancel");
  });
  it("rend contacts et brouillons idempotents jusque dans leurs transactions", () => {
    const { p, c } = account();
    const payload = { name: "Contact source", inputTitle: "Finance Manager" };
    const a = crm.createProspectContact(p.id, payload, {
        idempotencyKey: "person-import",
      }),
      b = crm.createProspectContact(p.id, payload, {
        idempotencyKey: "person-import",
      });
    expect(a.id).toBe(b.id);
    const mail = { contactId: c.id, subject: "Objet", body: "Corps" };
    const x = crm.createProspectEmailDraft(p.id, mail, {
        idempotencyKey: "draft-import",
      }),
      y = crm.createProspectEmailDraft(p.id, mail, {
        idempotencyKey: "draft-import",
      });
    expect(x!.id).toBe(y!.id);
    expect(() =>
      crm.createProspectEmailDraft(
        p.id,
        { ...mail, body: "Autre" },
        { idempotencyKey: "draft-import" },
      ),
    ).toThrow("clé");
  });
});
