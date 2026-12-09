import { expect, type Page } from "@playwright/test";
import type { TrackedProspect } from "../../src/lib/prospect-factory-crm-contract";
import { defaultValuationParameters, valueProspects } from "../../src/lib/prospect-valuation-engine";

const asOf = "2026-11-10T12:00:00.000Z";

/** Forecast the synthetic accounts already owned by the browser fixture. Never reads the real CRM. */
export function portfolioForecastFixture(prospects: readonly TrackedProspect[] = []) {
  return valueProspects(prospects.map(prospect => ({
    id: prospect.id, companyName: prospect.snapshot.commercialName || prospect.snapshot.companyName,
    status: prospect.qualification.status, territory: prospect.snapshot.territory, country: prospect.snapshot.country,
    owner: prospect.qualification.owner, manualProbability: prospect.qualification.probability,
    manualPotential: prospect.qualification.potentialValue, expectedCloseAt: prospect.qualification.expectedCloseAt,
    employeeRange: prospect.snapshot.employeeRange, employeeCountEstimate: prospect.market.employeeCountEstimate,
    businessSummary: prospect.research.businessSummary, offerHypothesis: prospect.research.offerHypothesis,
    notes: prospect.qualification.notes, activityDetail: prospect.snapshot.activityDetail,
    operationalSignals: prospect.market.operationalSignals, icpName: null
  })), { ...defaultValuationParameters(), simulations: 256, version: 1, updatedAt: asOf }, asOf);
}

export async function mockPortfolioForecast(page: Page, prospects: () => readonly TrackedProspect[] = () => []) {
  // Register after a broad **/api/** fixture so this exact read takes precedence.
  await page.route(/\/api\/prospect-factory\/crm\/valuation(?:\?.*)?$/, async route => {
    expect(route.request().method(), "The forecast fixture is read only").toBe("GET");
    await route.fulfill({ json: portfolioForecastFixture(prospects()) });
  });
}
