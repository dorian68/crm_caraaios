import { SALES_OFFERS, type SalesOfferFamily } from "./sales-offers";
import { VALUATION_OPEN_STATUSES, type ProspectValuation, type ProspectValuationOverride, type ProspectValuationResponse,
  type ValuationAccountInput, type ValuationAffinePnl, type ValuationDistribution, type ValuationOfferEconomics,
  type ValuationParameters, type ValuationQuantiles, type ValuationScenario, type ValuationSettings } from "./prospect-valuation-contract";

const OPEN = new Set<string>(VALUATION_OPEN_STATUSES);
const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function defaultValuationParameters(): ValuationParameters {
  return {
    horizonMonths: 12, internalDayCost: 0, workingDaysPerMonth: 20, signatureDelayMonths: 2,
    presalesDaysPerProspect: 0.25, presalesCashPerProspect: 0, perWinCashCost: 0,
    stagePriors: { to_qualify: 0.03, qualified: 0.08, to_contact: 0.08, contacted: 0.15, in_conversation: 0.3, opportunity: 0.5 },
    stageConcentration: 30,
    offerWeights: { "ro-cadrage": 0.2, "ro-essentiel": 0.3, "ro-fluidite": 0.3, "ro-croissance": 0.15, "ro-maitrise": 0.05,
      "gp-diagnostic": 0.4, "gp-transformation": 0.35, "gp-formation": 0.25 },
    economics: {
      "ro-cadrage": { oneTimeRevenue: 1_400, deliveryDays: 2, recurringEligible: false, source: "document", note: "Reporting_Operations_Offres_Tarifs.pdf, septembre 2026 : 1 400 € HT, 2 jours. Cadrage seul, sans addition au forfait qui le réutilise." },
      "ro-essentiel": { oneTimeRevenue: 2_100, deliveryDays: 3, recurringEligible: true, source: "document", note: "Reporting_Operations_Offres_Tarifs.pdf, septembre 2026 : 2 100 € HT, 3 jours." },
      "ro-fluidite": { oneTimeRevenue: 5_600, deliveryDays: 8, recurringEligible: true, source: "document", note: "Reporting_Operations_Offres_Tarifs.pdf, septembre 2026 : 5 600 € HT, 8 jours." },
      "ro-croissance": { oneTimeRevenue: 10_500, deliveryDays: 15, recurringEligible: true, source: "document", note: "Reporting_Operations_Offres_Tarifs.pdf, septembre 2026 : 10 500 € HT, 15 jours, cadrage réutilisé déduit." },
      "ro-maitrise": { oneTimeRevenue: 17_500, deliveryDays: 25, recurringEligible: true, source: "document", note: "Reporting_Operations_Offres_Tarifs.pdf, septembre 2026 : 17 500 € HT, 25 jours." },
      "gp-diagnostic": { oneTimeRevenue: 1_200, deliveryDays: 2, recurringEligible: false, source: "modelling_proxy", note: "Scénario, pas tarif de l’offre actuelle. Repère historique : caraaios-openai-offre-interne.pdf du 01/10/2026, p.16, diagnostic 1 200 € HT. Charge de 2 jours supposée. La note Guadeloupe du 26/10/2026 ne fixe pas de prix." },
      "gp-transformation": { oneTimeRevenue: 6_450, deliveryDays: 8, recurringEligible: true, source: "modelling_proxy", note: "Scénario, pas devis actuel. Milieu de la fourchette historique de déploiement 4 900–8 000 € HT, caraaios-openai-offre-interne.pdf du 01/10/2026, p.16. Charge de 8 jours supposée ; périmètre actuel à confirmer." },
      "gp-formation": { oneTimeRevenue: 1_800, deliveryDays: 1, recurringEligible: true, source: "modelling_proxy", note: "Scénario fondé sur le repère historique 1 800 € HT la demi-journée, jusqu’à 12 personnes, caraaios-openai-offre-interne.pdf du 01/10/2026, p.16. Charge totale de 1 jour supposée avec préparation. Le prix actuel de 250 €/personne reste une hypothèse à fiscalité indéfinie et n’est pas converti en tarif HT." }
    },
    recurringAttachProbability: 0.2, recurringChurnMonthly: 0.03, recurringForecastMonths: 12,
    recurring: {
      reporting_operations: { monthlyRevenue: 700, monthlyDeliveryDays: 1, note: "Continuité : 700 € HT/mois et 1 jour/mois publiés, Reporting_Operations_Offres_Tarifs.pdf p.14. Option non obligatoire ; durée d’engagement inconnue. Adoption et rétention sont des hypothèses de prévision." },
      guadeloupe: { monthlyRevenue: 1_190, monthlyDeliveryDays: 1, note: "Scénario de suivi : repère historique de vente 1 190 € HT/mois, caraaios-openai-offre-interne.pdf du 01/10/2026 p.16. Charge de 1 jour/mois supposée ; la note actuelle ne formalise ni prix HT ni périmètre contractuel." }
    },
    simulations: 4_096, seed: 20_261_109, sensitivityDayCosts: [0, 250, 350, 500, 700, 1_000]
  };
}

export function emptyValuationOverride(): ProspectValuationOverride {
  return { version: 0, probability: null, family: null, offerWeights: null, presalesDays: null, economics: null };
}

export function parseEmployeeBounds(estimate: number | null, range: string | null): ProspectValuation["employeeBounds"] {
  if (estimate !== null && Number.isFinite(estimate) && estimate >= 0) return { min: estimate, max: estimate, source: "Estimation structurée du CRM, à confirmer." };
  if (!range) return null;
  const clean = normalize(range).replace(/(\d)[, .](?=\d{3}(?:\D|$))/g, "$1");
  const match = clean.match(/(?:^|\D)(\d{1,6})\s*(?:a|[-–—]|to)\s*(\d{1,6})(?:\D|$)/);
  if (match) {
    const min = Number(match[1]), max = Number(match[2]);
    if (min <= max && max <= 1_000_000 && !(min >= 1900 && min <= 2100 && max >= 1900 && max <= 2100)) {
      return { min, max, source: "Tranche de la source initiale, non vérifiée ; ne prouve ni effectif actuel ni budget." };
    }
  }
  const more = clean.match(/(?:plus de|over|>)\s*(\d{1,6})|(\d{1,6})\s*\+/);
  if (more) return { min: Number(more[1] ?? more[2]), max: null, source: "Borne basse de la source initiale, non vérifiée." };
  return null;
}

function matchAccount(account: ValuationAccountInput, override: ProspectValuationOverride) {
  const territory = normalize(`${account.territory} ${account.country}`);
  const explicitReportingOffer = /reporting operations|ro-fluidite|ro-croissance|ro-maitrise/.test(normalize(account.offerHypothesis ?? ""));
  const weightedFamilies = new Set(SALES_OFFERS.filter((offer) => (override.offerWeights?.[offer.id] ?? 0) > 0).map((offer) => offer.family));
  const weightedFamily = weightedFamilies.size === 1 ? [...weightedFamilies][0] : null;
  const family: SalesOfferFamily = override.family ?? weightedFamily ?? (explicitReportingOffer ? "reporting_operations" : /guadeloupe|971\b/.test(territory) ? "guadeloupe" : "reporting_operations");
  const employees = parseEmployeeBounds(account.employeeCountEstimate, account.employeeRange);
  const context = normalize([account.businessSummary, account.offerHypothesis, account.notes, account.activityDetail, account.icpName].filter(Boolean).join(" "));
  const observedSignals = account.operationalSignals.filter((signal) => ["multiple_establishments", "multiple_entities", "multiple_territories", "regular_reporting", "consolidation", "manual_tasks", "spreadsheet_heavy", "document_flows", "multiple_tools", "regulated_processes"].includes(signal));
  const textIndicators = [
    { regex: /reporting|tableaux? de bord|rapport.*mensuel/, label: "contexte de reporting dans les textes CRM" },
    { regex: /consolidation|multi.?entit|multi.?sites|filiales/, label: "complexité de consolidation évoquée dans les textes" },
    { regex: /excel|manuell|ressaisie|spreadsheet/, label: "manipulations ou tableurs évoqués dans les textes" },
    { regex: /plusieurs.*sources|multiple.*sources|erp|crm/, label: "plusieurs outils ou sources évoqués dans les textes" }
  ].filter((item) => item.regex.test(context));
  const score = observedSignals.length * 2 + textIndicators.length + Number(Boolean(employees && employees.min >= 50)) + Number(Boolean(employees && employees.min >= 200));
  const matchLevel: ProspectValuation["matchLevel"] = score >= 6 ? "high" : score >= 2 ? "medium" : "low";
  const reasons = [override.family ? "Famille choisie explicitement dans les hypothèses du compte."
    : weightedFamily ? "Famille déterminée par la répartition d’offres choisie explicitement pour ce compte."
    : explicitReportingOffer ? "Une hypothèse d’offre CRM cite explicitement Reporting Operations."
      : family === "guadeloupe" ? "Territoire Guadeloupe : scénario d’accompagnement local."
        : "Famille Reporting Operations retenue par défaut hors périmètre guadeloupéen.",
  ...observedSignals.map((signal) => `Signal structuré CRM : ${signal}.`), ...textIndicators.map((item) => `${item.label} ; indication de ciblage, à vérifier.`)];
  if (employees) reasons.push(`Effectif indicatif : ${employees.min}${employees.max === null ? "+" : employees.max === employees.min ? "" : `–${employees.max}`}. ${employees.source}`);
  if (!observedSignals.length && !textIndicators.length) reasons.push("Peu de contexte métier : répartition prudente entre les offres, sans budget client confirmé.");
  return { family, employees, matchLevel, reasons };
}

type Discrete = { value: number; mass: number };
function exactQuantiles(distribution: Discrete[]): ValuationQuantiles {
  const sorted = [...distribution].sort((a, b) => a.value - b.value);
  const quantile = (p: number) => { let cumulative = 0; for (const item of sorted) { cumulative += item.mass; if (cumulative + 1e-12 >= p) return item.value; } return sorted.at(-1)?.value ?? 0; };
  return { p5: quantile(0.05), p50: quantile(0.5), p95: quantile(0.95) };
}
function recurringDistribution(months: number, attach: number, survival: number): Array<{ months: number; mass: number }> {
  if (!months || !attach) return [{ months: 0, mass: 1 }];
  return [{ months: 0, mass: 1 - attach }, ...Array.from({ length: months }, (_, index) => ({
    months: index + 1, mass: attach * Math.pow(survival, index) * (index === months - 1 ? 1 : 1 - survival)
  }))];
}
type ConditionalOutcome = { revenue: number; days: number; mass: number };
type Prepared = { row: ProspectValuation; outcomes: ConditionalOutcome[]; conditionalRevenueSecond: number; conditionalDaysSecond: number; conditionalCross: number };

function weightsFor(account: ValuationAccountInput, family: SalesOfferFamily, level: ProspectValuation["matchLevel"], parameters: ValuationParameters, override: ProspectValuationOverride) {
  const available = SALES_OFFERS.filter((offer) => offer.family === family && parameters.economics[offer.id]);
  const weights = available.map((offer) => {
    const configured = override.offerWeights?.[offer.id] ?? (override.offerWeights ? 0 : parameters.offerWeights[offer.id] ?? 0);
    if (override.offerWeights) return configured;
    const modifier = family === "reporting_operations"
      ? level === "high" ? ({ "ro-cadrage": 0.5, "ro-essentiel": 0.5, "ro-fluidite": 1, "ro-croissance": 2, "ro-maitrise": 3 } as Record<string, number>)[offer.id] ?? 1
        : level === "low" ? ({ "ro-cadrage": 2, "ro-essentiel": 1.5, "ro-fluidite": 0.7, "ro-croissance": 0.4, "ro-maitrise": 0.2 } as Record<string, number>)[offer.id] ?? 1 : 1
      : level === "low" ? ({ "gp-diagnostic": 1.5, "gp-transformation": 0.6, "gp-formation": 1 } as Record<string, number>)[offer.id] ?? 1
        : level === "high" ? ({ "gp-diagnostic": 0.6, "gp-transformation": 1.8, "gp-formation": 1 } as Record<string, number>)[offer.id] ?? 1 : 1;
    return configured * modifier;
  });
  const total = sum(weights);
  if (!(total > 0)) throw new Error(`Aucun poids positif dans la famille de ${account.id}.`);
  return available.map((offer, index) => ({ offer, weight: weights[index] / total })).filter((item) => item.weight > 0);
}

function affine(intercept: number, expectedDays: number): ValuationAffinePnl {
  return { intercept, dayCostSlope: -expectedDays, breakEvenDayCost: expectedDays > 0 ? intercept / expectedDays : null };
}

function prepareAccount(account: ValuationAccountInput, parameters: ValuationParameters, asOf: string): Prepared {
  const override = account.override ?? emptyValuationOverride();
  const { family, employees, matchLevel, reasons } = matchAccount(account, override);
  const eligible = OPEN.has(account.status);
  const probabilitySource: ProspectValuation["probabilitySource"] = !eligible ? "excluded" : override.probability !== null ? "override" : account.manualProbability !== null ? "crm_manual" : "stage_prior";
  const prior = eligible ? parameters.stagePriors[account.status as keyof typeof parameters.stagePriors] : 0;
  const pWin12Months = clamp(!eligible ? 0 : override.probability ?? (account.manualProbability === null ? prior : account.manualProbability / 100), 0, 1);
  let pWin = parameters.horizonMonths === 12 ? pWin12Months : -Math.expm1(Math.log1p(-pWin12Months) * parameters.horizonMonths / 12);
  const explicitClose = account.expectedCloseAt ? Date.parse(account.expectedCloseAt) : NaN;
  const start = Date.parse(asOf), horizonEnd = Date.parse(endOfHorizon(asOf, parameters.horizonMonths));
  // Calendar-dated signatures use their exact position in the displayed window,
  // rather than a fixed 30-day month that can leak revenue past short months.
  const signatureDelayMonths = Number.isFinite(explicitClose) ? Math.max(0, (explicitClose - start) / (horizonEnd - start) * parameters.horizonMonths) : parameters.signatureDelayMonths;
  if (signatureDelayMonths >= parameters.horizonMonths) pWin = 0;
  const probabilityGroup = probabilitySource === "stage_prior" && pWin > 0 && pWin < 1 ? account.status : null;
  const presalesDays = eligible ? override.presalesDays ?? parameters.presalesDaysPerProspect : 0;
  const presalesCash = eligible ? parameters.presalesCashPerProspect : 0;
  const assumptions = [
    probabilitySource === "stage_prior" ? "Probabilité subjective à 12 mois par statut, non calibrée faute d’historique de gains ; indépendante du score de qualification."
      : probabilitySource === "crm_manual" ? "Probabilité manuelle du CRM interprétée comme probabilité de signature à 12 mois ; cette interprétation est à confirmer."
        : probabilitySource === "override" ? "Probabilité de signature à 12 mois fixée explicitement pour ce compte."
          : account.status === "won" ? "Compte déjà gagné, exclu de la prévision de nouvelle acquisition ; ses montants CRM ne prouvent pas du revenu comptabilisé."
            : "Compte perdu ou écarté, exclu des revenus et coûts futurs du modèle.",
    "Un seul forfait de base par compte dans le scénario : offres alternatives, cadrage réutilisé déduit, aucun empilement des forfaits."
  ];
  if (signatureDelayMonths >= parameters.horizonMonths) assumptions.push("Échéance de signature prévue hors horizon : espérance de signature dans cet horizon ramenée à zéro.");
  if (account.manualPotential !== null) assumptions.push("Le montant potentiel saisi au CRM est affiché à titre comparatif, sans être ajouté au chiffrage des offres.");
  const outcomes: ConditionalOutcome[] = [];
  const scenarios: ValuationScenario[] = weightsFor(account, family, matchLevel, parameters, override).map(({ offer, weight }) => {
    const original = parameters.economics[offer.id]; const custom = override.economics?.[offer.id];
    const economics: ValuationOfferEconomics = { ...original, ...custom, ...(custom ? { source: "user_assumption" as const } : {}) };
    const availableMonths = Math.max(0, parameters.horizonMonths - signatureDelayMonths);
    const deliveryMonths = economics.deliveryDays / parameters.workingDaysPerMonth;
    const recognizedFraction = deliveryMonths > 0 ? clamp(availableMonths / deliveryMonths, 0, 1) : Number(availableMonths > 0);
    const recurringMonthsAvailable = economics.recurringEligible ? Math.max(0, Math.min(parameters.recurringForecastMonths, parameters.horizonMonths - Math.ceil(signatureDelayMonths + deliveryMonths))) : 0;
    const recurrence = recurringDistribution(recurringMonthsAvailable, parameters.recurringAttachProbability, 1 - parameters.recurringChurnMonthly);
    const baseRevenue = economics.oneTimeRevenue * recognizedFraction;
    const baseDays = economics.deliveryDays * recognizedFraction;
    const recurring = parameters.recurring[family];
    for (const item of recurrence) outcomes.push({ revenue: baseRevenue + recurring.monthlyRevenue * item.months,
      days: baseDays + recurring.monthlyDeliveryDays * item.months, mass: weight * item.mass });
    const expectedRecurringMonths = sum(recurrence.map((item) => item.months * item.mass));
    return { offerId: offer.id, offerName: offer.name, weight, oneTimeRevenue: economics.oneTimeRevenue, deliveryDays: economics.deliveryDays,
      recognizedFraction, recurringMonthsAvailable, expectedRecurringMonths,
      conditionalRevenue: baseRevenue + recurring.monthlyRevenue * expectedRecurringMonths,
      conditionalDeliveryDays: baseDays + recurring.monthlyDeliveryDays * expectedRecurringMonths,
      economicsSource: economics.source, note: custom ? `Hypothèses économiques modifiées pour ce compte. ${economics.note}` : economics.note };
  });
  if (scenarios.some((scenario) => scenario.economicsSource !== "document")) assumptions.push("Une partie des prix ou charges est une hypothèse de modélisation, non un tarif ou un devis actuel validé.");
  const conditionalRevenue = sum(outcomes.map((outcome) => outcome.revenue * outcome.mass));
  const conditionalDeliveryDays = sum(outcomes.map((outcome) => outcome.days * outcome.mass));
  const conditionalRevenueSecond = sum(outcomes.map((outcome) => outcome.revenue ** 2 * outcome.mass));
  const conditionalDaysSecond = sum(outcomes.map((outcome) => outcome.days ** 2 * outcome.mass));
  const conditionalCross = sum(outcomes.map((outcome) => outcome.revenue * outcome.days * outcome.mass));
  const expectedRevenue = pWin * conditionalRevenue;
  const expectedDeliveryDays = pWin * conditionalDeliveryDays;
  const expectedTotalDays = presalesDays + expectedDeliveryDays;
  const intercept = expectedRevenue - pWin * parameters.perWinCashCost - presalesCash;
  const c = parameters.internalDayCost;
  const expectedPnl = c === null ? null : intercept - c * expectedTotalDays;
  const revenueVariance = Math.max(0, pWin * conditionalRevenueSecond - expectedRevenue ** 2);
  const winCash = parameters.perWinCashCost;
  const conditionalPnlMean = c === null ? null : conditionalRevenue - c * conditionalDeliveryDays - winCash;
  const conditionalPnlSecond = c === null ? null : conditionalRevenueSecond + c * c * conditionalDaysSecond - 2 * c * conditionalCross
    - 2 * winCash * conditionalRevenue + 2 * c * winCash * conditionalDeliveryDays + winCash * winCash;
  const pnlVariance = c === null ? null : Math.max(0, pWin * conditionalPnlSecond! - (pWin * conditionalPnlMean!) ** 2);
  const revenueMass = [{ value: 0, mass: 1 - pWin }, ...outcomes.map((outcome) => ({ value: outcome.revenue, mass: pWin * outcome.mass }))];
  const presalesTotalCost = c === null ? 0 : presalesCash + c * presalesDays;
  const pnlMass = c === null ? null : [{ value: -presalesTotalCost, mass: 1 - pWin },
    ...outcomes.map((outcome) => ({ value: outcome.revenue - c * outcome.days - winCash - presalesTotalCost, mass: pWin * outcome.mass }))];
  return { row: { id: account.id, companyName: account.companyName, status: account.status, owner: account.owner,
    eligible, family, matchLevel, reasons, assumptions, manualPotential: account.manualPotential, employeeBounds: employees,
    pWin, pWin12Months, probabilitySource, probabilityGroup, signatureDelayMonths, scenarios, conditionalRevenue, conditionalDeliveryDays,
    expectedRevenue, expectedDeliveryDays, presalesDays, expectedTotalDays, expectedPnl, affinePnl: affine(intercept, expectedTotalDays),
    revenueVariance, pnlVariance, revenueRange: exactQuantiles(revenueMass), pnlRange: pnlMass ? exactQuantiles(pnlMass) : null, override },
    outcomes, conditionalRevenueSecond, conditionalDaysSecond, conditionalCross };
}

/** Mulberry32: deterministic seeded draws, never Math.random(). */
function generator(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4_294_967_296; };
}
function gamma(shape: number, rng: () => number): number {
  if (shape < 1) return gamma(shape + 1, rng) * Math.pow(Math.max(Number.MIN_VALUE, rng()), 1 / shape);
  const d = shape - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = Math.sqrt(-2 * Math.log(Math.max(Number.MIN_VALUE, rng()))) * Math.cos(2 * Math.PI * rng());
    const v0 = 1 + c * x; if (v0 <= 0) continue;
    const v = v0 * v0 * v0, u = rng();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(Math.max(Number.MIN_VALUE, u)) < x * x / 2 + d * (1 - v + Math.log(v))) return d * v;
  }
}
function beta(mean: number, concentration: number, rng: () => number): number {
  if (mean <= 0 || mean >= 1) return mean;
  const a = gamma(mean * concentration, rng), b = gamma((1 - mean) * concentration, rng);
  return a + b > 0 ? a / (a + b) : mean;
}
function sampleOutcome(outcomes: ConditionalOutcome[], rng: () => number) {
  const target = rng(); let cumulative = 0;
  for (const outcome of outcomes) { cumulative += outcome.mass; if (target < cumulative) return outcome; }
  return outcomes[outcomes.length - 1];
}
function sampleQuantiles(samples: number[]): ValuationQuantiles {
  const ordered = [...samples].sort((a, b) => a - b);
  const at = (p: number) => ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)] ?? 0;
  return { p5: at(0.05), p50: at(0.5), p95: at(0.95) };
}
function summary(samples: number[]) {
  const mean = sum(samples) / samples.length;
  const variance = samples.length > 1 ? sum(samples.map((value) => (value - mean) ** 2)) / (samples.length - 1) : 0;
  return { ...sampleQuantiles(samples), mean, standardError: Math.sqrt(variance / samples.length) };
}
function histogram(samples: number[]): Array<{ lower: number; upper: number; count: number }> {
  const min = Math.min(...samples), max = Math.max(...samples);
  if (min === max) return [{ lower: min, upper: max, count: samples.length }];
  const width = (max - min) / 20;
  const bins = Array.from({ length: 20 }, (_, index) => ({ lower: min + index * width, upper: min + (index + 1) * width, count: 0 }));
  for (const value of samples) bins[Math.min(19, Math.floor((value - min) / width))].count++;
  return bins;
}

function portfolioVariance(prepared: Prepared[], parameters: ValuationParameters, dayCost: number | null): number {
  let marginal = 0;
  const groups = new Map<string, { mean: number; conditionalSum: number; conditionalSquares: number }>();
  for (const item of prepared) {
    const { row } = item;
    const c = dayCost ?? 0;
    const cash = dayCost === null ? 0 : parameters.perWinCashCost;
    const conditionalMean = row.conditionalRevenue - c * row.conditionalDeliveryDays - cash;
    const second = item.conditionalRevenueSecond + c * c * item.conditionalDaysSecond - 2 * c * item.conditionalCross
      - 2 * cash * row.conditionalRevenue + 2 * c * cash * row.conditionalDeliveryDays + cash * cash;
    marginal += row.pWin * second - (row.pWin * conditionalMean) ** 2;
    if (row.probabilityGroup) {
      const group = groups.get(row.probabilityGroup) ?? { mean: row.pWin, conditionalSum: 0, conditionalSquares: 0 };
      group.conditionalSum += conditionalMean; group.conditionalSquares += conditionalMean ** 2;
      groups.set(row.probabilityGroup, group);
    }
  }
  for (const group of groups.values()) marginal += group.mean * (1 - group.mean) / (parameters.stageConcentration + 1)
    * (group.conditionalSum ** 2 - group.conditionalSquares);
  return Math.max(0, marginal);
}

function simulate(prepared: Prepared[], parameters: ValuationParameters, exactRevenue: number, exactPnl: number | null) {
  const rng = generator(parameters.seed);
  const revenues: number[] = [], intercepts: number[] = [], totalDays: number[] = [], wins: number[] = [];
  const active = prepared.filter((item) => item.row.eligible);
  const presalesCash = active.length * parameters.presalesCashPerProspect;
  const presalesDays = sum(active.map((item) => item.row.presalesDays));
  for (let simulation = 0; simulation < parameters.simulations; simulation++) {
    const stageRates = new Map<string, number>();
    let revenue = 0, days = presalesDays, won = 0;
    for (const item of active) {
      const { row } = item;
      let probability = row.pWin;
      if (row.probabilityGroup) {
        if (!stageRates.has(row.probabilityGroup)) stageRates.set(row.probabilityGroup, beta(row.pWin, parameters.stageConcentration, rng));
        probability = stageRates.get(row.probabilityGroup)!;
      }
      if (rng() >= probability) continue;
      const outcome = sampleOutcome(item.outcomes, rng);
      revenue += outcome.revenue; days += outcome.days; won++;
    }
    revenues.push(revenue); totalDays.push(days); wins.push(won);
    intercepts.push(revenue - won * parameters.perWinCashCost - presalesCash);
  }
  const cost = parameters.internalDayCost;
  const pnls = cost === null ? null : intercepts.map((value, index) => value - cost * totalDays[index]);
  const distribution: ValuationDistribution = {
    simulations: parameters.simulations, seed: parameters.seed,
    method: "Simulation prédictive semée : taux de gain Beta partagé par statut non calibré, puis gains conditionnellement indépendants ; forfait exclusif et durée de suivi géométrique. Les probabilités manuelles restent indépendantes. Les quantiles du portefeuille proviennent des sommes simulées, jamais de la somme des quantiles individuels.",
    revenue: { ...summary(revenues), exactMean: exactRevenue, exactStandardDeviation: Math.sqrt(portfolioVariance(prepared, parameters, null)) },
    pnl: pnls ? { ...summary(pnls), exactMean: exactPnl!, exactStandardDeviation: Math.sqrt(portfolioVariance(prepared, parameters, cost)), probabilityOfLoss: pnls.filter((value) => value < 0).length / pnls.length } : null,
    expectedWins: sum(prepared.map((item) => item.row.pWin)), empiricalMeanWins: sum(wins) / wins.length,
    histogram: { revenue: histogram(revenues), pnl: pnls ? histogram(pnls) : null }
  };
  const sensitivity = parameters.sensitivityDayCosts.map((dayCost) => {
    const samples = intercepts.map((value, index) => value - dayCost * totalDays[index]);
    return { dayCost, expectedPnl: sum(prepared.map((item) => item.row.affinePnl.intercept - dayCost * item.row.expectedTotalDays)),
      ...sampleQuantiles(samples), probabilityOfLoss: samples.filter((value) => value < 0).length / samples.length };
  });
  return { distribution, sensitivity };
}

function endOfHorizon(asOf: string, months: number): string {
  const date = new Date(asOf), day = date.getUTCDate();
  date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + months);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last)); return date.toISOString();
}

export function valueProspects(accounts: ValuationAccountInput[], settings: ValuationSettings, asOf = new Date().toISOString()): ProspectValuationResponse {
  const prepared = accounts.map((account) => prepareAccount(account, settings, asOf));
  const prospects = prepared.map((item) => item.row);
  const eligible = prospects.filter((row) => row.eligible);
  const expectedRevenue = sum(prospects.map((row) => row.expectedRevenue));
  const expectedDeliveryDays = sum(prospects.map((row) => row.expectedDeliveryDays));
  const presalesDays = sum(prospects.map((row) => row.presalesDays));
  const expectedTotalDays = expectedDeliveryDays + presalesDays;
  const intercept = sum(prospects.map((row) => row.affinePnl.intercept));
  const expectedPnl = settings.internalDayCost === null ? null : intercept - settings.internalDayCost * expectedTotalDays;
  const { distribution, sensitivity } = simulate(prepared, settings, expectedRevenue, expectedPnl);
  return { asOf, horizonEnd: endOfHorizon(asOf, settings.horizonMonths), settings, prospects,
    totals: { accountCount: accounts.length, eligibleCount: eligible.length, excludedCount: accounts.length - eligible.length,
      wonAccountCount: accounts.filter((account) => account.status === "won").length,
      expectedWins: sum(prospects.map((row) => row.pWin)), expectedRevenue, expectedDeliveryDays, presalesDays, expectedTotalDays,
      expectedPnl, affinePnl: affine(intercept, expectedTotalDays),
      manualPotentialKnownCount: accounts.filter((account) => account.manualPotential !== null).length,
      manualPotentialTotal: sum(accounts.map((account) => account.manualPotential ?? 0)) },
    distribution, sensitivity,
    coverage: { manualProbabilityCount: eligible.filter((row) => row.probabilitySource === "crm_manual").length,
      stagePriorCount: eligible.filter((row) => row.probabilitySource === "stage_prior").length,
      proxyEconomicsCount: eligible.filter((row) => row.scenarios.some((scenario) => scenario.economicsSource !== "document")).length,
      structuredSignalsCount: accounts.filter((account) => account.operationalSignals.length > 0).length,
      employeeBoundsCount: prospects.filter((row) => row.employeeBounds !== null).length,
      textContextCount: accounts.filter((account) => Boolean(account.businessSummary || account.offerHypothesis || account.notes.trim() || account.activityDetail)).length },
    assumptions: [
      "Prévision de nouvelle acquisition, un projet de base par compte CRM ouvert ; comptes gagnés, perdus et écartés exclus des flux futurs. Les montants manuels et les affaires du pipeline ne sont jamais additionnés à cette prévision.",
      "E[CA] = P(signature dans l’horizon) × E[CA reconnu | signature]. E[contribution](c) = E[CA] − E[frais directs] − c × (jours avant-vente + E[jours de livraison]). L’avant-vente est dépensée même sans gain.",
      settings.internalDayCost === 0 ? "Coût du jour interne = 0 € par hypothèse explicite : contribution avant valorisation du temps et frais fixes, pas bénéfice comptable. Le tarif de vente implicite de 700 €/jour n’est jamais assimilé à un coût interne."
        : settings.internalDayCost === null ? "Coût du jour interne non renseigné : contribution numérique inconnue ; relation affine et seuil de rentabilité disponibles."
          : `Coût du jour interne supposé : ${settings.internalDayCost} €. Charges fixes, impôts et financement non modélisés.`,
      "Probabilités de départ à 12 mois, répartition des forfaits, adoption du suivi, attrition et calendrier sont des hypothèses éditables, non calibrées. Pour H mois, p_H = 1 − (1 − p_12)^(H/12), sous hypothèse de risque constant ; l’incertitude Beta est placée autour de ce taux d’horizon. Les signaux métier servent au choix d’offre, jamais à transformer le score de qualification en probabilité.",
      "Le CA ponctuel est reconnu linéairement pendant la livraison dans l’horizon. La signature est placée à l’échéance CRM, ou au délai supposé ; une échéance dépassée est ramenée au début du modèle. Charge répartie sur les jours ouvrés mensuels supposés.",
      "Le suivi optionnel commence au premier mois entier après la livraison, avec probabilité d’adoption conditionnelle et rétention géométrique. Le nombre de mois est un horizon prévisionnel, pas une durée ferme d’engagement. Aucun forfait de cadrage n’est ajouté à un projet qui le réutilise.",
      "Les hypothèses Guadeloupe utilisent des repères de vente historiques du 01/10/2026 et des charges supposées. L’offre locale du 26/10/2026 reste sur devis ; le modèle ne change aucun tarif commercial.",
      "Risque prédictif : incertitude Beta partagée entre comptes de même statut, puis gains, forfaits et suivi conditionnellement indépendants. Prix et charges de chaque scénario sont fixes dans une simulation ; dépendances sectorielles, capacité disponible, impayés et dépassements non modélisés."
    ] };
}
