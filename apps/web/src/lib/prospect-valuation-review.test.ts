import { describe, expect, it } from "vitest";
import { defaultValuationParameters, emptyValuationOverride, valueProspects } from "./prospect-valuation-engine";
import type { ValuationAccountInput, ValuationOfferEconomics, ValuationParameters, ValuationSettings } from "./prospect-valuation-contract";

const asOf = "2026-11-09T12:00:00.000Z";

function account(patch: Partial<ValuationAccountInput> = {}): ValuationAccountInput {
  return {
    id: "review-account-1", companyName: "SIMULATION Revue quantitative", status: "qualified",
    territory: "France", country: "France", owner: null, manualProbability: 20, manualPotential: null,
    expectedCloseAt: null, employeeRange: null, employeeCountEstimate: null, businessSummary: null,
    offerHypothesis: null, notes: "", activityDetail: null, operationalSignals: [], icpName: null,
    override: emptyValuationOverride(), ...patch
  };
}

function economics(patch: Partial<ValuationOfferEconomics> = {}): ValuationOfferEconomics {
  return {
    oneTimeRevenue: 10_000, deliveryDays: 8, recurringEligible: false,
    source: "user_assumption", note: "Scénario synthétique indépendant des honoraires commerciaux.", ...patch
  };
}

function settings(patch: Partial<ValuationParameters> = {}): ValuationSettings {
  const defaults = defaultValuationParameters();
  return {
    ...defaults, horizonMonths: 12, signatureDelayMonths: 0, internalDayCost: 250,
    presalesDaysPerProspect: 0, presalesCashPerProspect: 0, perWinCashCost: 0,
    offerWeights: { "ro-fluidite": 1 }, economics: { "ro-fluidite": economics() },
    recurringAttachProbability: 0, simulations: 4_096, seed: 91_701,
    ...patch, version: 1, updatedAt: asOf
  };
}

function expectMonteCarloMean(mean: number, exact: number, standardError: number) {
  expect(Math.abs(mean - exact)).toBeLessThanOrEqual(6 * standardError + 1e-8);
}

describe("independent quantitative valuation review", () => {
  it("charges all planned presales, including when a prospect does not convert", () => {
    const output = valueProspects([account()], settings({ presalesDaysPerProspect: 0.5, presalesCashPerProspect: 50 }), asOf);
    const row = output.prospects[0];
    expect(row.pWin).toBeCloseTo(0.2, 12);
    expect(row.expectedRevenue).toBeCloseTo(2_000, 10);
    expect(row.expectedDeliveryDays).toBeCloseTo(1.6, 12);
    expect(row.expectedTotalDays).toBeCloseTo(2.1, 12);
    expect(row.expectedPnl).toBeCloseTo(1_425, 10);
    expect(row.pnlVariance).toBeCloseTo(10_240_000, 5);
    expect(row.affinePnl.dayCostSlope).toBeCloseTo(-2.1, 12);
    expect(row.affinePnl.breakEvenDayCost).toBeCloseTo(1_950 / 2.1, 10);
    expect(output.sensitivity.find((item) => item.dayCost === 250)?.expectedPnl).toBeCloseTo(1_425, 10);
    const monteCarlo = output.distribution.pnl!;
    expectMonteCarloMean(monteCarlo.mean, 1_425, monteCarlo.standardError);
  });

  it("matches the second moments of an attached and geometrically retained monthly service", () => {
    const output = valueProspects([account()], settings({
      internalDayCost: 100, presalesDaysPerProspect: 0.3, presalesCashPerProspect: 10,
      economics: { "ro-fluidite": economics({ oneTimeRevenue: 1_000, deliveryDays: 2, recurringEligible: true }) },
      recurringAttachProbability: 0.5, recurringChurnMonthly: 0.5, recurringForecastMonths: 2,
      recurring: {
        reporting_operations: { monthlyRevenue: 100, monthlyDeliveryDays: 0.5, note: "Scénario synthétique." },
        guadeloupe: { monthlyRevenue: 100, monthlyDeliveryDays: 0.5, note: "Scénario synthétique." }
      }
    }), asOf);
    const row = output.prospects[0];
    // Conditional on attachment: E[L]=1.5 and E[L²]=2.5. Attachment probability is 0.5.
    expect(row.scenarios[0].expectedRecurringMonths).toBeCloseTo(0.75, 12);
    expect(row.conditionalRevenue).toBeCloseTo(1_075, 10);
    expect(row.conditionalDeliveryDays).toBeCloseTo(2.375, 12);
    expect(row.expectedRevenue).toBeCloseTo(215, 10);
    expect(row.expectedPnl).toBeCloseTo(127.5, 10);
    expect(row.revenueVariance).toBeCloseTo(186_275, 7);
    expect(row.pnlVariance).toBeCloseTo(112_568.75, 7);
    expect(output.distribution.revenue.exactStandardDeviation ** 2).toBeCloseTo(186_275, 7);
    expect(output.distribution.pnl!.exactStandardDeviation ** 2).toBeCloseTo(112_568.75, 7);
    expectMonteCarloMean(output.distribution.revenue.mean, 215, output.distribution.revenue.standardError);
    expectMonteCarloMean(output.distribution.pnl!.mean, 127.5, output.distribution.pnl!.standardError);
  });

  it("includes shared probability covariance while preserving the portfolio mean", () => {
    const parameters = settings({
      stagePriors: { ...defaultValuationParameters().stagePriors, qualified: 0.2 }, stageConcentration: 4,
      economics: { "ro-fluidite": economics({ oneTimeRevenue: 1_000, deliveryDays: 1 }) }
    });
    const correlated = valueProspects([
      account({ manualProbability: null }), account({ id: "review-account-2", manualProbability: null })
    ], parameters, asOf);
    expect(correlated.totals.expectedRevenue).toBeCloseTo(400, 10);
    expect(correlated.distribution.revenue.exactStandardDeviation ** 2).toBeCloseTo(384_000, 7);
    expectMonteCarloMean(correlated.distribution.revenue.mean, 400, correlated.distribution.revenue.standardError);

    const independent = valueProspects([account(), account({ id: "review-account-2" })], parameters, asOf);
    expect(independent.totals.expectedRevenue).toBeCloseTo(400, 10);
    expect(independent.distribution.revenue.exactStandardDeviation ** 2).toBeCloseTo(320_000, 7);
  });

  it("uses a categorical package alternative rather than summing exclusive packages", () => {
    const output = valueProspects([account({ manualProbability: 100 })], settings({
      internalDayCost: 100,
      offerWeights: { "ro-essentiel": 2, "ro-fluidite": 2 },
      economics: {
        "ro-essentiel": economics({ oneTimeRevenue: 1_000, deliveryDays: 1 }),
        "ro-fluidite": economics({ oneTimeRevenue: 3_000, deliveryDays: 3 })
      }
    }), asOf);
    // Explicit account weights bypass the low-context targeting modifier.
    const explicit = valueProspects([account({
      manualProbability: 100, override: { ...emptyValuationOverride(), offerWeights: { "ro-essentiel": 2, "ro-fluidite": 2 } }
    })], output.settings, asOf);
    const row = explicit.prospects[0];
    expect(row.scenarios.map((item) => item.weight)).toEqual([0.5, 0.5]);
    expect(row.expectedRevenue).toBeCloseTo(2_000, 10);
    expect(row.expectedPnl).toBeCloseTo(1_800, 10);
    expect(row.revenueVariance).toBeCloseTo(1_000_000, 6);
    expect(row.pnlVariance).toBeCloseTo(810_000, 6);
    expect(row.revenueRange).toEqual({ p5: 1_000, p50: 1_000, p95: 3_000 });
  });

  it("converts the annual prior to the horizon and recognizes matching partial delivery", () => {
    const output = valueProspects([account({ manualProbability: 36 })], settings({
      horizonMonths: 6, signatureDelayMonths: 5.9, internalDayCost: 100,
      economics: { "ro-fluidite": economics({ oneTimeRevenue: 1_000, deliveryDays: 4, recurringEligible: true }) },
      recurringAttachProbability: 1, recurringChurnMonthly: 0
    }), asOf);
    const row = output.prospects[0];
    expect(row.pWin).toBeCloseTo(0.2, 12); // 1-sqrt(1-0.36)
    expect(row.scenarios[0].recognizedFraction).toBeCloseTo(0.5, 12);
    expect(row.scenarios[0].recurringMonthsAvailable).toBe(0);
    expect(row.expectedRevenue).toBeCloseTo(100, 10);
    expect(row.expectedDeliveryDays).toBeCloseTo(0.4, 12);
    expect(row.expectedPnl).toBeCloseTo(60, 10);
  });

  it("keeps planned acquisition costs when the signature date is outside the horizon", () => {
    const output = valueProspects([account()], settings({
      horizonMonths: 6, signatureDelayMonths: 6, internalDayCost: 100,
      presalesDaysPerProspect: 0.25, presalesCashPerProspect: 20
    }), asOf);
    expect(output.prospects[0].pWin).toBe(0);
    expect(output.totals.expectedRevenue).toBe(0);
    expect(output.totals.expectedTotalDays).toBe(0.25);
    expect(output.totals.expectedPnl).toBe(-45);
    expect(output.distribution.pnl!.probabilityOfLoss).toBe(1);
    expect(output.distribution.pnl!.p5).toBe(-45);
  });

  it("excludes a dated signature after the displayed calendar horizon even in a short month", () => {
    const output = valueProspects([account({
      manualProbability: 100, expectedCloseAt: "2026-12-09T13:00:00.000Z"
    })], settings({
      horizonMonths: 1, economics: { "ro-fluidite": economics({ oneTimeRevenue: 1_000, deliveryDays: 1 }) }
    }), asOf);
    expect(output.horizonEnd).toBe("2026-12-09T12:00:00.000Z");
    expect(output.prospects[0].pWin).toBe(0);
    expect(output.totals.expectedRevenue).toBe(0);

    const justBeforeEnd = valueProspects([account({
      manualProbability: 100, expectedCloseAt: "2027-02-28T11:59:59.999Z"
    })], settings({
      horizonMonths: 1, economics: { "ro-fluidite": economics({ oneTimeRevenue: 1_000, deliveryDays: 1 }) }
    }), "2027-01-31T12:00:00.000Z");
    expect(justBeforeEnd.horizonEnd).toBe("2027-02-28T12:00:00.000Z");
    expect(justBeforeEnd.prospects[0].pWin).toBe(1);
    expect(justBeforeEnd.totals.expectedRevenue).toBeGreaterThan(0);
    expect(justBeforeEnd.totals.expectedRevenue).toBeLessThan(0.01);
  });

  it("supports first-payment survival boundaries without NaN or extra recurring months", () => {
    const parameters = settings({
      internalDayCost: 0, economics: { "ro-fluidite": economics({ oneTimeRevenue: 0, deliveryDays: 1, recurringEligible: true }) },
      recurringAttachProbability: 1, recurringForecastMonths: 2,
      recurring: {
        reporting_operations: { monthlyRevenue: 100, monthlyDeliveryDays: 1, note: "Scénario synthétique." },
        guadeloupe: { monthlyRevenue: 100, monthlyDeliveryDays: 1, note: "Scénario synthétique." }
      }
    });
    const retained = valueProspects([account({ manualProbability: 100 })], { ...parameters, recurringChurnMonthly: 0 }, asOf);
    const immediateChurn = valueProspects([account({ manualProbability: 100 })], { ...parameters, recurringChurnMonthly: 1 }, asOf);
    expect(retained.totals.expectedRevenue).toBe(200);
    expect(immediateChurn.totals.expectedRevenue).toBe(100);
    expect(retained.distribution.revenue.exactStandardDeviation).toBe(0);
    expect(immediateChurn.distribution.revenue.exactStandardDeviation).toBe(0);
  });

  it("retains monetary cost sensitivity when internal time valuation is explicitly unknown", () => {
    const output = valueProspects([account()], settings({ internalDayCost: null }), asOf);
    expect(output.totals.expectedPnl).toBeNull();
    expect(output.prospects[0].pnlVariance).toBeNull();
    expect(output.distribution.pnl).toBeNull();
    expect(output.totals.affinePnl.intercept).toBeCloseTo(2_000, 10);
    expect(output.sensitivity.find((item) => item.dayCost === 250)?.expectedPnl).toBeCloseTo(1_600, 10);
  });
});
