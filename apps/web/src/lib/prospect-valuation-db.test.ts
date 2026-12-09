import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addProspect, closeProspectCrmDatabase, getProspect, withAccountMapDatabase } from "./prospect-factory-crm-db";
import { getProspectValuation, updateProspectValuation, updateValuationSettings } from "./prospect-valuation-db";
import type { ProspectQualification } from "./prospect-factory-crm-contract";

const directory = mkdtempSync(join(tmpdir(), "guad-valuation-db-"));
const databasePath = join(directory, "crm.sqlite");
let sequence = 0;
function account(qualification: Partial<ProspectQualification> = {}, territory = "France") {
  const key = `manual:valuation-${++sequence}`;
  return addProspect({ warehouseId: key, snapshot: { dedupeKey: key, companyName: `SIMULATION Valorisation ${sequence}`, commercialName: null,
    country: "France", territory, region: null, city: null, vertical: "Services", recordOrigin: "SIMULATION", sourceUrls: "",
    leadScore: 99, certification: "gold", employeeRange: "51 à 200 salariés" }, qualification });
}
beforeEach(() => {
  vi.stubEnv("PROSPECTS_CRM_DB_PATH", databasePath); closeProspectCrmDatabase();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-09T12:00:00.000Z"));
});
afterEach(() => { closeProspectCrmDatabase(); vi.useRealTimers(); vi.unstubAllEnvs(); });
afterAll(() => { if (!directory.startsWith(join(tmpdir(), "guad-valuation-db-"))) throw new Error("Unexpected fixture directory."); rmSync(directory, { recursive: true, force: true }); });

describe("prospect valuation sidecar without commercial data mutation", () => {
  it("values all existing accounts without deal creation, separates legacy manual amounts, and uses subjective priors rather than quality scores", () => {
    const source = account({ status: "to_contact", potentialValue: 10_000, fitScore: 25, painScore: 25, timingScore: 20, personaScore: 20 });
    account({ status: "disqualified" });
    const report = getProspectValuation();
    expect(report.totals).toMatchObject({ accountCount: 2, eligibleCount: 1, excludedCount: 1, manualPotentialKnownCount: 1, manualPotentialTotal: 10_000 });
    const row = report.prospects.find((item) => item.id === source.id)!;
    expect(row).toMatchObject({ probabilitySource: "stage_prior", pWin: 0.08, pWin12Months: 0.08 });
    expect(row.expectedRevenue).toBeGreaterThan(0);
    expect(row.expectedRevenue).not.toBe(10_000);
    expect(row.expectedPnl).toBe(row.expectedRevenue);
    expect(row.employeeBounds).toMatchObject({ min: 51, max: 200 });
    expect(getProspect(source.id)?.qualification).toEqual(source.qualification);
    expect(withAccountMapDatabase((db) => Number((db.prepare("SELECT COUNT(*) AS n FROM prospect_factory_map_opportunities").get() as { n: number }).n))).toBe(0);
  });

  it("persists versioned global economics and recalculates exact affine contribution without editing leads or catalogue", () => {
    const source = account({ status: "contacted", potentialValue: 10_000 });
    const before = getProspectValuation();
    const after = updateValuationSettings({ expectedVersion: before.settings.version, settings: { internalDayCost: 350 } }, { actorId: "actor-1", actorRole: "DATA_ADMIN" });
    expect(after.settings.version).toBe(before.settings.version + 1);
    expect(after.totals.expectedRevenue).toBe(before.totals.expectedRevenue);
    expect(after.totals.expectedPnl).toBeCloseTo(before.totals.affinePnl.intercept - 350 * before.totals.expectedTotalDays, 8);
    expect(() => updateValuationSettings({ expectedVersion: before.settings.version, settings: { internalDayCost: 500 } })).toThrow(/changé/i);
    expect(getProspect(source.id)).toEqual(source);
    expect(withAccountMapDatabase((db) => db.prepare("SELECT COUNT(*) AS n FROM prospect_valuation_settings_history").get())).toMatchObject({ n: 1 });
    expect(() => withAccountMapDatabase((db) => db.exec("UPDATE prospect_valuation_settings_history SET actor_role='changed'"))).toThrow(/immutable/i);
  });

  it("allows per-prospect probability and exclusive offer economics overrides with independent versions", () => {
    const source = account({ status: "to_contact" }, "Guadeloupe");
    const response = updateProspectValuation(source.id, { expectedVersion: 0, override: {
      probability: 0.2, family: "reporting_operations", offerWeights: { "ro-fluidite": 10 }, presalesDays: 0.5,
      economics: { "ro-fluidite": { oneTimeRevenue: 10_000, deliveryDays: 8 } }
    } });
    const row = response.prospects[0];
    expect(row).toMatchObject({ probabilitySource: "override", pWin: 0.2, family: "reporting_operations", presalesDays: 0.5 });
    expect(row.scenarios).toHaveLength(1);
    expect(row.scenarios[0]).toMatchObject({ offerId: "ro-fluidite", weight: 1, oneTimeRevenue: 10_000, deliveryDays: 8, economicsSource: "user_assumption" });
    expect(row.override.version).toBe(1);
    expect(() => updateProspectValuation(source.id, { expectedVersion: 0, override: { probability: 0.5 } })).toThrow(/changé/i);
    expect(getProspect(source.id)?.qualification.probability).toBeNull();
  });

  it("rejects invalid alternative mixes and leaves both model and source untouched on failure", () => {
    const source = account(); const before = getProspectValuation();
    expect(() => updateProspectValuation(source.id, { expectedVersion: 0, override: { offerWeights: { "invented-offer": 1 } } })).toThrow(/offre inconnue/i);
    expect(() => updateProspectValuation(source.id, { expectedVersion: 0, override: { offerWeights: { "ro-fluidite": 0 } } })).toThrow(/poids positif/i);
    expect(() => updateValuationSettings({ expectedVersion: before.settings.version, settings: { internalDayCost: -1 } })).toThrow();
    const after = getProspectValuation();
    expect(after.settings.version).toBe(before.settings.version);
    expect(after.prospects[0].override.version).toBe(0);
    expect(getProspect(source.id)).toEqual(source);
  });

  it("marks changed document economics as a user assumption instead of mislabelling them as published prices", () => {
    account(); const before = getProspectValuation();
    const changed = { ...before.settings.economics, "ro-fluidite": { ...before.settings.economics["ro-fluidite"], oneTimeRevenue: 9_999 } };
    const report = updateValuationSettings({ expectedVersion: before.settings.version, settings: { economics: changed } });
    expect(report.settings.economics["ro-fluidite"]).toMatchObject({ source: "user_assumption", oneTimeRevenue: 9_999 });
    expect(report.settings.economics["ro-fluidite"].note).toMatch(/Hypothèse utilisateur/);
  });

  it("keeps numeric cash contribution at the zero-time default, offers an unknown-cost mode, and transforms 12-month priors to a chosen horizon", () => {
    const source = account({ status: "in_conversation" });
    let report = getProspectValuation();
    expect(report.totals.expectedPnl).toBe(report.totals.expectedRevenue);
    report = updateValuationSettings({ expectedVersion: report.settings.version, settings: { horizonMonths: 6, internalDayCost: null } });
    const row = report.prospects.find((item) => item.id === source.id)!;
    expect(row.pWin).toBeCloseTo(1 - Math.sqrt(1 - 0.3), 12);
    expect(row.pWin12Months).toBe(0.3);
    expect(report.totals.expectedPnl).toBeNull();
    expect(report.distribution.pnl).toBeNull();
    expect(report.totals.affinePnl.intercept).toBeGreaterThan(0);
    expect(report.sensitivity).toHaveLength(6);
    expect(report.distribution.histogram.revenue.reduce((total, bin) => total + bin.count, 0)).toBe(report.settings.simulations);
  });
});
