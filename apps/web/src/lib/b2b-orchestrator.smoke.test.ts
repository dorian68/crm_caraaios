import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// Opt-in only: public web research, an isolated CRM, no Apify and no mail service.
it.skipIf(process.env.RUN_B2B_REAL_SMOKE !== "1")(
  "researches a public account and rereads its isolated CRM outputs",
  async () => {
    mkdirSync(resolve("tmp"), { recursive: true });
    const dir = mkdtempSync(resolve("tmp/b2b-real-smoke-"));
    process.env.PROSPECTS_CRM_DB_PATH = join(dir, "crm.sqlite");
    process.env.B2B_PIPELINE_DATA_DIR = join(dir, "private");
    const crm = await import("./prospect-factory-crm-db");
    crm.closeProspectCrmDatabase();
    const store = await import("./b2b-orchestrator-db");
    const { advancePipeline, pipelineMarkdown } =
      await import("./b2b-orchestrator-service");
    try {
      let companyId: string | undefined;
      if (process.env.B2B_SMOKE_WITH_ROSTER === "1") {
        const prospect = crm.addProspect({
          warehouseId: "manual:smoke:gatewatcher",
          snapshot: {
            dedupeKey: "smoke:gatewatcher",
            companyName: "Gatewatcher",
            commercialName: "Gatewatcher",
            country: "France",
            territory: "France",
            region: null,
            city: null,
            vertical: "Cybersecurity",
            recordOrigin: "isolated_test",
            sourceUrls: "https://www.gatewatcher.com",
            website: "https://www.gatewatcher.com",
            leadScore: 0,
            certification: "bronze",
          },
          qualification: { status: "to_qualify" },
        });
        crm.createProspectContact(prospect.id, {
          name: "Guilhem Peelman",
          inputTitle: "Channel Manager",
          evidenceType: "to_confirm",
          sourceRowOrRecord:
            "Fonction observée dans la réponse Gmail communiquée par l’utilisateur le 8 octobre 2026. Aucun rôle d’achat confirmé.",
        });
        companyId = prospect.id;
      }
      const job = store.createPipelineJob({
        idempotencyKey: crypto.randomUUID(),
        companies: [
          companyId
            ? { companyId }
            : {
                companyName: "Gatewatcher",
                website: "https://www.gatewatcher.com",
                country: "France",
              },
        ],
        config: {
          campaign: "B",
          discoverEmployees: false,
          maxProfiles: 25,
          maxApifyUsd: 0,
          perCompanyApifyUsd: 0.15,
        },
      });
      for (let i = 0; i < 8; i++) {
        const result = await advancePipeline();
        console.log(
          JSON.stringify({
            stage: result.stage,
            state: result.state,
            error: result.error,
          }),
        );
        if (
          !result.worked ||
          ["completed", "failed", "needs_enrichment"].includes(
            result.state ?? "",
          )
        )
          break;
      }
      const saved = store.getPipelineJob(job.id)!;
      writeFileSync(join(dir, "report.md"), pipelineMarkdown(saved));
      writeFileSync(join(dir, "result.json"), JSON.stringify(saved, null, 2));
      console.log(`Isolated smoke artifacts: ${dir}`);
      const item = saved.items[0];
      expect(["completed", "needs_enrichment"], item.error ?? "").toContain(
        item.state,
      );
      expect(item.research?.sections).toHaveLength(12);
      expect(
        (item.metrics.research as { webSearches: number }).webSearches,
      ).toBeGreaterThan(0);
      if (item.state === "completed")
        expect(item.receipts.verifiedAt).toBeTruthy();
      else {
        expect(item.error || item.research?.limitations).toBeTruthy();
        expect(item.receipts.draftId).toBeUndefined();
        if (item.audit?.passed === false)
          expect(item.receipts.strategyNoteIds).toBeUndefined();
      }
      const db = crm.getProspectCrmDatabase();
      expect(
        db
          .prepare(
            "SELECT count(*) AS n FROM prospect_factory_email_deliveries",
          )
          .get(),
      ).toEqual({ n: 0 });
      expect(
        db
          .prepare("SELECT count(*) AS n FROM prospect_factory_email_schedules")
          .get(),
      ).toEqual({ n: 0 });
    } finally {
      crm.closeProspectCrmDatabase();
      delete process.env.PROSPECTS_CRM_DB_PATH;
      delete process.env.B2B_PIPELINE_DATA_DIR;
    }
  },
  1_500_000,
);
