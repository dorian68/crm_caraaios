"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, CircleAlert, ExternalLink, LoaderCircle, Phone, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { VALUATION_OPEN_STATUSES, type ProspectValuation as ProspectValuationRow, type ProspectValuationResponse, type ValuationParameters, type ValuationSettings } from "@/lib/prospect-valuation-contract";
import { SALES_OFFERS, SALES_OFFER_FAMILY_LABELS, type SalesOfferFamily } from "@/lib/sales-offers";
import { ACCOUNT_STATUS_LABELS } from "@/lib/crm-presentation";
import { crmViewInteger, crmViewParameters, replaceCrmViewParameters } from "@/lib/crm-view-state";
import styles from "./prospect-valuation.module.css";

type Props = { refreshToken?: number; onChanged?: () => void; active?: boolean };
type SortField = "companyName" | "expectedRevenue" | "expectedPnl";
function valuationViewState() {
  const params = crmViewParameters();
  const family = params.get("valuationFamily");
  const field = params.get("valuationSort");
  const stage = params.get("valuationStage") ?? "";
  const size = crmViewInteger(params.get("valuationSize"), 25, 10, 50);
  return {
    query: (params.get("valuationQuery") ?? "").slice(0, 500),
    family: family === "reporting_operations" || family === "guadeloupe" ? family : "" as SalesOfferFamily | "",
    scope: params.get("valuationScope") === "all" ? "all" as const : "eligible" as const,
    stage: Object.hasOwn(ACCOUNT_STATUS_LABELS, stage) ? stage : "",
    sort: { field: field === "companyName" || field === "expectedPnl" ? field : "expectedRevenue" as SortField, descending: params.get("valuationOrder") !== "asc" },
    page: crmViewInteger(params.get("valuationPage"), 0, 0, 100000),
    pageSize: [10, 25, 50].includes(size) ? size : 25
  };
}
const endpoint = "/api/prospect-factory/crm/valuation";
const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 });
const money = (value: number | null) => value == null ? "—" : currency.format(value);
const pct = (value: number) => percent.format(value);
const days = (value: number) => `${decimal.format(value)} j`;
const normalize = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("fr");
const statusLabels: Record<string, string> = ACCOUNT_STATUS_LABELS;
const sourceLabels = { document: "Documentation", modelling_proxy: "Hypothèse de prix", user_assumption: "Hypothèse saisie" };
const probabilityLabels = { crm_manual: "Probabilité CRM", stage_prior: "Estimation par étape", override: "Estimation individuelle", excluded: "Compte exclu" };

class ValuationRequestError extends Error { constructor(message: string, readonly status: number) { super(message); } }

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers } });
  const body = await response.json().catch(() => null) as T & { error?: string } | null;
  if (!response.ok || !body) throw new ValuationRequestError(body?.error || "La valorisation n’a pas pu être calculée.", response.status);
  return body;
}

function ErrorNotice({ error, retry }: { error: string; retry?: () => void }) {
  return <div className={styles.error} role="alert"><CircleAlert size={16} /><div><p>{error}</p>{retry ? <button type="button" className={styles.button} onClick={retry}><RefreshCw size={13} /> Recharger les hypothèses</button> : null}</div></div>;
}

function TextField({ label, value, onChange, unit, min = 0, max = 100000, step = .01, help }: { label: string; value: number | null; onChange: (value: number | null) => void; unit?: string; min?: number; max?: number; step?: number | "any"; help?: ReactNode }) {
  return <label>{label}{unit ? ` (${unit})` : ""}<input aria-label={label} type="number" min={min} max={max} step={step} value={value ?? ""} onChange={event => onChange(event.target.value === "" ? null : Number(event.target.value))} />{help ? <small>{help}</small> : null}</label>;
}

function GlobalAssumptions({ settings, saving, onApply }: { settings: ValuationSettings; saving: boolean; onApply: (settings: Partial<ValuationParameters>) => Promise<void> }) {
  const [draft, setDraft] = useState<ValuationParameters>(() => structuredClone(settings));
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const set = <K extends keyof ValuationParameters>(key: K, value: ValuationParameters[K]) => { setDraft(current => ({ ...current, [key]: value })); setDirty(true); };
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(null);
    try { const { horizonMonths, internalDayCost, signatureDelayMonths, presalesDaysPerProspect, presalesCashPerProspect, perWinCashCost, stagePriors, stageConcentration, recurringAttachProbability, recurringChurnMonthly, recurringForecastMonths, recurring, economics, offerWeights } = draft; await onApply({ horizonMonths, internalDayCost, signatureDelayMonths, presalesDaysPerProspect, presalesCashPerProspect, perWinCashCost, stagePriors, stageConcentration, recurringAttachProbability, recurringChurnMonthly, recurringForecastMonths, recurring, economics, offerWeights }); setDirty(false); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Les hypothèses n’ont pas été appliquées."); }
  }
  function changeEconomic(id: string, field: "oneTimeRevenue" | "deliveryDays", value: number | null) {
    if (value == null || !draft.economics[id]) return;
    set("economics", { ...draft.economics, [id]: { ...draft.economics[id], [field]: value, source: "user_assumption", note: "Hypothèse de modélisation ajustée dans le cockpit." } });
  }
  return <form className={styles.settings} onSubmit={event => void submit(event)} aria-label="Hypothèses du portefeuille">
    <div className={styles.inputPair}><TextField label="Horizon" unit="mois" value={draft.horizonMonths} min={1} max={36} step={1} onChange={value => set("horizonMonths", value ?? 12)} /><TextField label="Coût interne" unit="€/jour" value={draft.internalDayCost} max={100000} onChange={value => set("internalDayCost", value)} /></div>
    <small>{draft.internalDayCost === 0 ? "0 €/jour : le temps interne n’est pas valorisé. Le P&L affiché mesure alors la contribution avant valorisation du temps et frais fixes." : draft.internalDayCost == null ? "Sans coût retenu, le P&L reste une fonction explicite du coût journalier c." : "Le coût journalier s’applique à l’avant-vente et à la réalisation attendue. Les frais fixes restent hors périmètre."}</small>
    <details className={styles.settingsDetails}><summary><ChevronDown size={12} /> Probabilités de conversion à 12 mois</summary><div>{VALUATION_OPEN_STATUSES.map(status => <TextField key={status} label={statusLabels[status]} unit="%" value={draft.stagePriors[status] * 100} max={100} step={.1} onChange={value => set("stagePriors", { ...draft.stagePriors, [status]: (value ?? 0) / 100 })} />)}<TextField label="Concentration du prior κ" value={draft.stageConcentration} min={.1} max={100000} step={.1} onChange={value => set("stageConcentration", value ?? 20)} help="Une concentration faible produit davantage d’incertitude commune entre prospects d’une même étape. κ ne représente pas des ventes observées." /></div></details>
    <details className={styles.settingsDetails}><summary><ChevronDown size={12} /> Avant-vente et dépenses directes</summary><div><TextField label="Avant-vente par prospect" unit="jours" value={draft.presalesDaysPerProspect} max={100} onChange={value => set("presalesDaysPerProspect", value ?? 0)} /><TextField label="Dépenses par prospect" unit="€" value={draft.presalesCashPerProspect} max={1000000} onChange={value => set("presalesCashPerProspect", value ?? 0)} /><TextField label="Dépenses par vente" unit="€" value={draft.perWinCashCost} max={1000000} onChange={value => set("perWinCashCost", value ?? 0)} /><TextField label="Délai de signature" unit="mois" value={draft.signatureDelayMonths} max={36} onChange={value => set("signatureDelayMonths", value ?? 0)} /></div></details>
    <details className={styles.settingsDetails}><summary><ChevronDown size={12} /> Récurrence conditionnelle</summary><div><TextField label="Adoption du suivi après vente" unit="%" value={draft.recurringAttachProbability * 100} max={100} onChange={value => set("recurringAttachProbability", (value ?? 0) / 100)} /><TextField label="Attrition mensuelle" unit="%" value={draft.recurringChurnMonthly * 100} max={100} onChange={value => set("recurringChurnMonthly", (value ?? 0) / 100)} /><TextField label="Durée maximale du suivi" unit="mois" value={draft.recurringForecastMonths} max={36} step={1} onChange={value => set("recurringForecastMonths", value ?? 0)} />{(["reporting_operations", "guadeloupe"] as const).map(family => <fieldset key={family}><legend className={styles.explanation}>{SALES_OFFER_FAMILY_LABELS[family]}</legend><div className={styles.inputPair}><TextField label={`Mensualité ${family === "guadeloupe" ? "Guadeloupe" : "Reporting"}`} unit="€" value={draft.recurring[family].monthlyRevenue} max={1000000} onChange={value => set("recurring", { ...draft.recurring, [family]: { ...draft.recurring[family], monthlyRevenue: value ?? 0 } })} /><TextField label={`Charge mensuelle ${family === "guadeloupe" ? "Guadeloupe" : "Reporting"}`} unit="jours" value={draft.recurring[family].monthlyDeliveryDays} max={100} onChange={value => set("recurring", { ...draft.recurring, [family]: { ...draft.recurring[family], monthlyDeliveryDays: value ?? 0 } })} /></div><small>{draft.recurring[family].note}</small></fieldset>)}</div></details>
    <details className={styles.settingsDetails}><summary><ChevronDown size={12} /> Hypothèses de prix Guadeloupe</summary><div>{Object.entries(draft.economics).filter(([id]) => SALES_OFFERS.find(offer => offer.id === id)?.family === "guadeloupe").map(([id, economics]) => <fieldset key={id}><legend className={styles.explanation}>{SALES_OFFERS.find(offer => offer.id === id)?.name ?? id}</legend><div className={styles.inputPair}><TextField label={`Prix ${id}`} unit="€ HT" value={economics.oneTimeRevenue} max={1000000000} onChange={value => changeEconomic(id, "oneTimeRevenue", value)} /><TextField label={`Réalisation ${id}`} unit="jours" value={economics.deliveryDays} max={1000} onChange={value => changeEconomic(id, "deliveryDays", value)} /></div><small>{sourceLabels[economics.source]} · {economics.note}</small></fieldset>)}</div></details>
    <details className={styles.settingsDetails}><summary><ChevronDown size={12} /> Mix conditionnel des offres</summary><div>{Object.entries(draft.offerWeights).map(([id, weight]) => <TextField key={id} label={SALES_OFFERS.find(offer => offer.id === id)?.name ?? id} unit="poids relatif" value={weight} max={1000000} step="any" onChange={value => set("offerWeights", { ...draft.offerWeights, [id]: value ?? 0 })} />)}<small>Les poids sont normalisés par famille. Une vente sélectionne une offre ponctuelle ; les forfaits ne se cumulent pas pour un même périmètre.</small></div></details>
    {error ? <p className={styles.explanation} role="alert">{error}</p> : null}
    <button type="submit" className={styles.primary} disabled={saving || !dirty}>{saving ? <LoaderCircle className={styles.spin} size={13} /> : <Check size={13} />}{saving ? "Calcul en cours…" : "Appliquer & recalculer"}</button>
    <small>Les changements sont enregistrés dans le modèle du portefeuille. Les fiches commerciales et les montants déjà saisis sont conservés.</small>
  </form>;
}

function sourceKind(row: ProspectValuationRow) { return row.scenarios.some(scenario => scenario.economicsSource === "modelling_proxy") ? "hypothesis" : row.scenarios.some(scenario => scenario.economicsSource === "user_assumption") ? "user" : "document"; }
function sourceName(row: ProspectValuationRow) { const kind = sourceKind(row); return kind === "hypothesis" ? "Prix modélisés" : kind === "user" ? "Prix ajustés" : "Prix documentés"; }
function affine(row: ProspectValuationRow["affinePnl"]) { return `${money(row.intercept)} ${row.dayCostSlope < 0 ? "−" : "+"} ${decimal.format(Math.abs(row.dayCostSlope))} × c`; }

function ProspectDrawer({ row, settings, onClose, onSave, onReload }: { row: ProspectValuationRow; settings: ValuationSettings; onClose: () => void; onSave: (id: string, version: number, override: Record<string, unknown>) => Promise<void>; onReload: () => void }) {
  const headingId = useId();
  const formId = useId();
  const dialogRef = useRef<HTMLElement | null>(null);
  const [probability, setProbability] = useState<number | null>(row.override.probability == null ? null : row.override.probability * 100);
  const [family, setFamily] = useState<SalesOfferFamily | "">(row.override.family ?? "");
  const [presales, setPresales] = useState<number | null>(row.override.presalesDays);
  const [customWeights, setCustomWeights] = useState(Boolean(row.override.offerWeights));
  const [weights, setWeights] = useState<Record<string, number>>(() => row.override.offerWeights ? { ...row.override.offerWeights } : Object.fromEntries(row.scenarios.map(scenario => [scenario.offerId, scenario.weight])));
  const [economics, setEconomics] = useState<NonNullable<ProspectValuationRow["override"]["economics"]>>(() => structuredClone(row.override.economics ?? {}));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const effectiveFamily = family || row.family;
  const available = SALES_OFFERS.filter(offer => offer.family === effectiveFamily && settings.economics[offer.id]);

  useEffect(() => {
    const oldFocus = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.querySelector<HTMLElement>("button")?.focus();
    return () => { document.body.style.overflow = oldOverflow; oldFocus?.focus({ preventScroll: true }); };
  }, []);
  function trapFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape" && !saving) { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab") return;
    const elements = [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary') ?? [])].filter(element => element.getClientRects().length > 0);
    if (event.shiftKey && document.activeElement === elements[0]) { event.preventDefault(); elements.at(-1)?.focus(); }
    else if (!event.shiftKey && document.activeElement === elements.at(-1)) { event.preventDefault(); elements[0]?.focus(); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setError(null); setConflict(false); setSaving(true);
    try {
      if (customWeights && available.reduce((total, offer) => total + (weights[offer.id] ?? 0), 0) <= 0) throw new Error("Au moins une offre doit avoir un poids positif.");
      await onSave(row.id, row.override.version, { probability: probability == null ? null : probability / 100, family: family || null, presalesDays: presales, offerWeights: customWeights ? Object.fromEntries(available.map(offer => [offer.id, weights[offer.id] ?? 0])) : null, economics: Object.keys(economics).length ? economics : null });
    } catch (caught) { setConflict(caught instanceof ValuationRequestError && caught.status === 409); setError(caught instanceof Error ? caught.message : "Les hypothèses n’ont pas pu être enregistrées."); }
    finally { setSaving(false); }
  }
  function changeEconomics(id: string, field: "oneTimeRevenue" | "deliveryDays", value: number | null) {
    setEconomics(current => { const next = { ...current, [id]: { ...current[id] } }; if (value == null) delete next[id][field]; else next[id][field] = value; if (!Object.keys(next[id]).length) delete next[id]; return next; });
  }
  const cash = row.expectedRevenue - row.affinePnl.intercept;
  return <div className={styles.overlay} onClick={event => { if (event.target === event.currentTarget && !saving) onClose(); }}><section className={styles.drawer} ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={headingId} onKeyDown={trapFocus}>
    <header className={styles.drawerHeader}><div><span className={styles.kicker}>Prévision commerciale / {statusLabels[row.status]}</span><h3 id={headingId}>{row.companyName}</h3><p>{SALES_OFFER_FAMILY_LABELS[row.family]}</p></div><button type="button" className={styles.iconButton} aria-label="Fermer la valorisation du prospect" disabled={saving} onClick={onClose}><X size={18} /></button></header>
    <div className={styles.drawerBody}>
      <section className={styles.drawerSection}><h4>Prévision pour ce prospect</h4><dl className={styles.facts}><div><dt>CA espéré</dt><dd>{money(row.expectedRevenue)}</dd></div><div><dt>Marge estimée</dt><dd>{money(row.expectedPnl)}</dd></div><div><dt>Charge estimée</dt><dd>{days(row.expectedTotalDays)}</dd></div></dl><p>Prévision sur {settings.horizonMonths} mois · {money(row.conditionalRevenue)} de CA si signature.</p><p>{settings.internalDayCost === 0 ? "Temps interne non valorisé. " : settings.internalDayCost == null ? "Coût interne à renseigner. " : `Coût interne retenu : ${money(settings.internalDayCost)}/jour. `}La marge estimée est une contribution avant frais fixes.</p></section>
      <details className={styles.calculationDetails}><summary><ChevronDown size={13} /> Comprendre le calcul</summary><section className={styles.drawerSection}><h4>Détail du calcul</h4><p>Chance de signature retenue : {pct(row.pWin)} · {probabilityLabels[row.probabilitySource]}.</p><div className={styles.equation}>E[CA] = p × Σ wₖ Rₖ = {pct(row.pWin)} × {money(row.conditionalRevenue)} = {money(row.expectedRevenue)}<br />E[J] = J_av + p × Σ wₖ Jₖ = {decimal.format(row.presalesDays)} + {pct(row.pWin)} × {decimal.format(row.conditionalDeliveryDays)} = {days(row.expectedTotalDays)}<br />E[P&amp;L](c) = {affine(row.affinePnl)}<br />{settings.internalDayCost == null ? "c : coût interne journalier à choisir" : `c = ${money(settings.internalDayCost)}/j → E[P&L] = ${money(row.expectedPnl)}`}</div><p>Les jours d’avant-vente sont engagés pour le prospect. La réalisation et le chiffre d’affaires dépendent de la vente. Dépenses directes attendues : {money(cash)}. Contribution avant frais fixes ; aucune comptabilisation de revenu facturé ou encaissé.</p>{row.employeeBounds ? <p>Taille utilisée : {row.employeeBounds.min}{row.employeeBounds.max == null ? " et plus" : ` à ${row.employeeBounds.max}`} salariés · {row.employeeBounds.source}.</p> : null}</section>
      <section className={styles.drawerSection}><h4>Scénarios d’offre, conditionnellement à une vente</h4><div className={styles.tableScroll}><table className={styles.scenarioTable}><thead><tr><th scope="col">Offre & source</th><th scope="col" className={styles.number}>wₖ</th><th scope="col" className={styles.number}>Prix ponctuel</th><th scope="col" className={styles.number}>CA / vente</th><th scope="col" className={styles.number}>Charge / vente</th></tr></thead><tbody>{row.scenarios.map(scenario => <tr key={scenario.offerId}><td>{scenario.offerName}<small>{sourceLabels[scenario.economicsSource]}</small></td><td className={styles.number}>{pct(scenario.weight)}</td><td className={styles.number}>{money(scenario.oneTimeRevenue)}</td><td className={styles.number}>{money(scenario.conditionalRevenue)}</td><td className={styles.number}>{days(scenario.conditionalDeliveryDays)}</td></tr>)}</tbody></table></div>{row.scenarios.map(scenario => <p key={scenario.offerId} className={styles.sourceNote}><strong>{scenario.offerName}.</strong> {scenario.note} Part ponctuelle reconnue sur l’horizon : {pct(scenario.recognizedFraction)}. Mois récurrents attendus : {decimal.format(scenario.expectedRecurringMonths)}.</p>)}<p>Σwₖ = {decimal.format(row.scenarios.reduce((sum, scenario) => sum + scenario.weight, 0))}. Le mix représente des alternatives d’offre sur un même périmètre.</p></section>
      <section className={styles.drawerSection}><h4>Contexte et hypothèses du modèle</h4>{row.reasons.map((reason, index) => <p key={`reason:${index}`}>{reason}</p>)}{row.assumptions.map((assumption, index) => <p key={`assumption:${index}`}>{assumption}</p>)}{row.manualPotential != null ? <p>Valeur potentielle saisie dans le suivi existant : {money(row.manualPotential)}. Elle reste conservée dans la fiche commerciale.</p> : null}</section>
</details>
      <section className={styles.drawerSection}><h4>Ajuster ce prospect</h4><form id={formId} className={styles.assumptionForm} onSubmit={event => void submit(event)}><div className={styles.inputPair}><TextField label="Probabilité individuelle à 12 mois" unit="%" value={probability} max={100} step={.1} onChange={setProbability} help={`Laisser vide pour reprendre le prior annuel (${pct(row.pWin12Months)} ; ${pct(row.pWin)} sur cet horizon).`} /><TextField label="Avant-vente individuelle" unit="jours" value={presales} max={100} onChange={setPresales} help={`Vide : hypothèse du portefeuille (${days(settings.presalesDaysPerProspect)}).`} /></div><label>Famille d’offre<select aria-label="Famille d’offre du prospect" value={family} onChange={event => { setFamily(event.target.value as SalesOfferFamily | ""); setCustomWeights(false); setWeights({}); }}><option value="">Contexte du compte · {SALES_OFFER_FAMILY_LABELS[row.family]}</option><option value="reporting_operations">Reporting Operations</option><option value="guadeloupe">Accompagnement PME Guadeloupe</option></select></label><label>Mix d’offres<select aria-label="Mix d’offres du prospect" value={customWeights ? "custom" : "default"} onChange={event => { setCustomWeights(event.target.value === "custom"); if (!Object.keys(weights).length) setWeights(Object.fromEntries(available.map(offer => [offer.id, settings.offerWeights[offer.id] ?? 0]))); }}><option value="default">Mix du modèle</option><option value="custom">Mix individuel</option></select></label><fieldset><legend>Scénarios individuels facultatifs</legend>{available.map(offer => <div key={offer.id} className={styles.scenarioInputs}><div><span className={styles.explanation}>{offer.name}</span><small>{offer.pricing.kind === "quote" ? "Offre sur devis" : "Grille de référence"} · {sourceLabels[settings.economics[offer.id].source]}</small></div>{customWeights ? <TextField label={`Poids ${offer.name}`} value={weights[offer.id] ?? 0} max={1000000} step={.01} onChange={value => setWeights(current => ({ ...current, [offer.id]: value ?? 0 }))} /> : <span className={styles.estimated}>Mix modèle</span>}<TextField label={`Prix individuel ${offer.name}`} unit="€ HT" value={economics[offer.id]?.oneTimeRevenue ?? null} max={1000000000} onChange={value => changeEconomics(offer.id, "oneTimeRevenue", value)} help={`Réf. ${money(settings.economics[offer.id].oneTimeRevenue)}`} /><TextField label={`Jours individuels ${offer.name}`} value={economics[offer.id]?.deliveryDays ?? null} max={1000} onChange={value => changeEconomics(offer.id, "deliveryDays", value)} help={`Réf. ${days(settings.economics[offer.id].deliveryDays)}`} /></div>)}</fieldset><small>Une probabilité, un prix ou une charge saisis ici constituent une hypothèse individuelle. Les montants opérationnels existants restent conservés.</small>{error ? <ErrorNotice error={error} retry={conflict ? onReload : undefined} /> : null}</form></section>
    </div><footer className={styles.drawerFooter}><div><a className={styles.button} href={`/prospects?workspace=tracking&crmView=rows&crmDrawer=${row.id}&crmDrawerTab=tracking`}>Fiche commerciale <ExternalLink size={12} /></a><a className={styles.button} href={`/prospects/appels?prospectId=${row.id}`}>Préparer un appel <ExternalLink size={12} /></a></div><button type="submit" form={formId} className={styles.primary} disabled={saving}>{saving ? <LoaderCircle size={13} className={styles.spin} /> : <Check size={13} />}{saving ? "Calcul…" : "Enregistrer les hypothèses"}</button></footer>
  </section></div>;
}

export function ProspectValuation({ refreshToken = 0, onChanged, active = true }: Props) {
  const [data, setData] = useState<ProspectValuationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [query, setQuery] = useState(() => valuationViewState().query);
  const [family, setFamily] = useState<SalesOfferFamily | "">(() => valuationViewState().family);
  const [scope, setScope] = useState<"eligible" | "all">(() => valuationViewState().scope);
  const [stage, setStage] = useState(() => valuationViewState().stage);
  const [sort, setSort] = useState<{ field: SortField; descending: boolean }>(() => valuationViewState().sort);
  const [page, setPage] = useState(() => valuationViewState().page);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const settingsRef = useRef<HTMLDetailsElement | null>(null);
  const ledgerRef = useRef<HTMLDivElement | null>(null);
  const [pageSize, setPageSize] = useState(() => valuationViewState().pageSize);

  useEffect(() => {
    const restore = () => {
      const next = valuationViewState();
      setQuery(next.query); setFamily(next.family); setScope(next.scope); setStage(next.stage);
      setSort(next.sort); setPage(next.page); setPageSize(next.pageSize);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true); setError(null);
    try { const result = await request<ProspectValuationResponse>(endpoint, { signal }); if (!signal.aborted) setData(result); }
    catch (caught) { if (!signal.aborted) setError(caught instanceof Error ? caught.message : "Le modèle est indisponible."); }
    finally { if (!signal.aborted) setLoading(false); }
  }, []);
  useEffect(() => { if (!active) return; const controller = new AbortController(); queueMicrotask(() => { if (!controller.signal.aborted) void load(controller.signal); }); return () => controller.abort(); }, [active, load, refresh, refreshToken]);
  useEffect(() => { const id = new URLSearchParams(window.location.search).get("valuationProspect"); if (id) queueMicrotask(() => setSelectedId(id)); }, []);

  const selected = data?.prospects.find(row => row.id === selectedId) ?? null;
  const rows = useMemo(() => {
    const search = normalize(query.trim());
    return (data?.prospects ?? []).filter(row => (scope === "all" || row.eligible) && (!family || row.family === family) && (!stage || row.status === stage) && (!search || normalize([row.companyName, row.owner ?? "", ...row.scenarios.map(scenario => scenario.offerName)].join(" ")).includes(search))).sort((a, b) => {
      const first = a[sort.field], second = b[sort.field];
      if (first == null) return second == null ? 0 : 1;
      if (second == null) return -1;
      const comparison = typeof first === "string" && typeof second === "string" ? first.localeCompare(second, "fr") : Number(first) - Number(second);
      return comparison * (sort.descending ? -1 : 1);
    });
  }, [data?.prospects, query, family, scope, stage, sort]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const shown = rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  useEffect(() => {
    if (active && data) replaceCrmViewParameters({ valuationQuery: query, valuationFamily: family, valuationScope: scope === "all" ? scope : null, valuationStage: stage, valuationSort: sort.field === "expectedRevenue" ? null : sort.field, valuationOrder: sort.descending ? null : "asc", valuationPage: currentPage || null, valuationSize: pageSize === 25 ? null : pageSize });
  }, [active, data, query, family, scope, stage, sort, currentPage, pageSize]);
  useEffect(() => { ledgerRef.current?.scrollTo({ top: 0 }); }, [currentPage, pageSize, sort, family, scope, stage, query]);

  function open(row: ProspectValuationRow) { setSelectedId(row.id); const params = new URLSearchParams(window.location.search); params.set("valuationProspect", row.id); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`); }
  function close() { setSelectedId(null); const params = new URLSearchParams(window.location.search); params.delete("valuationProspect"); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`); }
  async function applySettings(settings: Partial<ValuationParameters>) {
    if (!data) return;
    setSaving(true);
    try { const result = await request<ProspectValuationResponse>(endpoint, { method: "PATCH", body: JSON.stringify({ expectedVersion: data.settings.version, settings }) }); setData(result); onChanged?.(); }
    finally { setSaving(false); }
  }
  async function applyProspect(id: string, expectedVersion: number, override: Record<string, unknown>) {
    const result = await request<ProspectValuationResponse>(`${endpoint}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ expectedVersion, override }) }); setData(result); onChanged?.();
  }
  function sortBy(field: SortField) { setSort(current => ({ field, descending: current.field === field ? !current.descending : field !== "companyName" })); setPage(0); }
  function sortHeader(field: SortField, label: string, detail?: string) { return <th scope="col" className={field === "companyName" ? undefined : styles.number} aria-sort={sort.field === field ? sort.descending ? "descending" : "ascending" : "none"}><button type="button" onClick={() => sortBy(field)}>{label}{sort.field === field ? sort.descending ? <ArrowDown size={10} /> : <ArrowUp size={10} /> : null}</button>{detail ? <small>{detail}</small> : null}</th>; }
  function showSettings() {
    if (!settingsRef.current) return;
    settingsRef.current.open = true;
    settingsRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
    settingsRef.current.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true });
  }

  return <section className={styles.workspace} aria-label="Prévisions commerciales des prospects" aria-busy={loading || saving}>
    <header className={styles.heading}>
      <div><span className={styles.kicker}>Pipeline commercial</span><h2>Prévisions commerciales</h2><p>Estimez le chiffre d’affaires et la contribution de votre portefeuille{data ? ` sur ${data.settings.horizonMonths} mois` : ""}, à partir de vos offres et de l’avancement commercial.</p></div>
      <div className={styles.headingActions}><button type="button" className={styles.iconButton} aria-label="Actualiser la valorisation" disabled={loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14} className={loading ? styles.spin : ""} /></button><button type="button" className={styles.button} onClick={showSettings}><SlidersHorizontal size={13} /> Hypothèses</button></div>
    </header>
    {error ? <ErrorNotice error={error} retry={() => setRefresh(value => value + 1)} /> : null}
    {loading && !data ? <div className={styles.loading} role="status"><LoaderCircle size={18} className={styles.spin} /> Mise à jour des prévisions commerciales…</div> : null}
    {data && !error ? <>
      <details className={styles.valuation} role="group" aria-label="Espérance du portefeuille">
        <summary className={styles.valuationSummary} aria-label={`Détails du chiffre d’affaires espéré : ${money(data.totals.expectedRevenue)}`} title="Afficher ou masquer le détail du chiffre d’affaires espéré"><strong className={styles.headlineNumber}>{money(data.totals.expectedRevenue)}</strong><ChevronDown size={17} aria-hidden="true" /></summary>
        <div className={styles.valuationDetails}>
          <div><span className={styles.headlineLabel}>CA espéré · {data.settings.horizonMonths} mois · portefeuille complet</span><dl className={styles.marginSummary}><div><dt>Marge estimée</dt><dd><strong>{money(data.totals.expectedPnl)}</strong>{data.settings.internalDayCost === 0 ? " · temps interne non valorisé, avant frais fixes." : data.settings.internalDayCost == null ? " · coût interne à renseigner." : ` · coût interne ${money(data.settings.internalDayCost)}/jour, avant frais fixes.`}</dd></div></dl><p className={styles.headlineContext}>Les montants sont pondérés par les chances de signature. Ils constituent une prévision et ne correspondent pas à du chiffre d’affaires signé.</p></div>
          <dl className={styles.inlineStats}><div><dt>Prospects ouverts / comptes</dt><dd>{data.totals.eligibleCount.toLocaleString("fr-FR")} / {data.totals.accountCount.toLocaleString("fr-FR")}</dd></div><div><dt>Ventes estimées</dt><dd>{decimal.format(data.totals.expectedWins)}</dd></div><div><dt>Charge de travail estimée</dt><dd>{days(data.totals.expectedTotalDays)}<small>Avant-vente et réalisation incluses</small></dd></div></dl>
        </div>
      </details>
      <div className={styles.body}>
        <div className={styles.ledger}>
          <div className={styles.toolbar}>
            <label className={styles.search}><Search size={15} /><span className={styles.srOnly}>Rechercher un prospect valorisé</span><input type="search" value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} placeholder="Rechercher une entreprise, une offre…" /></label>
            <label className={styles.filter}><span className={styles.srOnly}>Famille du registre</span><select aria-label="Famille du registre" value={family} onChange={event => { setFamily(event.target.value as SalesOfferFamily | ""); setPage(0); }}><option value="">Toutes les offres</option><option value="reporting_operations">Reporting Operations</option><option value="guadeloupe">Guadeloupe</option></select></label>
            <label className={styles.filter}><span className={styles.srOnly}>Étape commerciale</span><select aria-label="Étape commerciale" value={stage} onChange={event => { setStage(event.target.value); setPage(0); }}><option value="">Toutes les étapes</option>{Object.entries(statusLabels).filter(([status]) => scope === "all" || (VALUATION_OPEN_STATUSES as readonly string[]).includes(status)).map(([status, label]) => <option key={status} value={status}>{label}</option>)}</select></label>
            <label className={styles.filter}><span className={styles.srOnly}>Périmètre du registre</span><select aria-label="Périmètre du registre" value={scope} onChange={event => { const next = event.target.value as "eligible" | "all"; setScope(next); if (next === "eligible" && !(VALUATION_OPEN_STATUSES as readonly string[]).includes(stage)) setStage(""); setPage(0); }}><option value="eligible">Prospects ouverts</option><option value="all">Tous les comptes</option></select></label>
          </div>
          <div className={styles.listContext}><span>{rows.length.toLocaleString("fr-FR")} prospect{rows.length > 1 ? "s" : ""} dans cette vue</span><span>Prévisions sur {data.settings.horizonMonths} mois · montants HT</span></div>
          <div ref={ledgerRef} className={styles.tableScroll} role="region" aria-label="Liste commerciale des prospects" tabIndex={0}>
            <table className={styles.table}>
              <thead><tr>{sortHeader("companyName", "Prospect")}<th scope="col">Offre envisagée</th>{sortHeader("expectedRevenue", "CA espéré")}{sortHeader("expectedPnl", "Marge estimée", data.settings.internalDayCost === 0 ? "Temps interne non valorisé" : data.settings.internalDayCost == null ? "Coût interne à renseigner" : "Avant frais fixes")}<th scope="col">Actions</th></tr></thead>
              <tbody>{shown.map(row => <tr key={row.id} onClick={() => open(row)}>
                <td><button type="button" className={styles.company} onClick={event => { event.stopPropagation(); open(row); }} aria-label={`Ouvrir la valorisation de ${row.companyName}`}>{row.companyName}</button><div className={styles.accountContext}><span className={styles.stageBadge} data-stage={row.status}>{statusLabels[row.status]}</span>{row.owner ? <span>{row.owner}</span> : null}</div><small className={styles.mobileSummary}>{row.family === "guadeloupe" ? "Guadeloupe" : "Reporting Operations"}</small><div className={styles.mobileActions}><a href={`/prospects?workspace=tracking&crmView=rows&crmDrawer=${row.id}&crmDrawerTab=tracking`} aria-label={`Fiche commerciale de ${row.companyName}`} onClick={event => event.stopPropagation()}>Fiche <ArrowRight size={11} /></a><a href={`/prospects/appels?prospectId=${row.id}`} aria-label={`Préparer un appel pour ${row.companyName}`} onClick={event => event.stopPropagation()}>Appeler <Phone size={11} /></a></div></td>
                <td className={styles.offerCell}>{row.scenarios.length === 1 ? row.scenarios[0].offerName : SALES_OFFER_FAMILY_LABELS[row.family]}<small>{row.scenarios.length > 1 ? `${row.scenarios.length} offres possibles · ` : ""}<span className={styles.confidence} data-kind={sourceKind(row)}>{sourceName(row)}</span></small></td>
                <td className={`${styles.number} ${styles.revenue}`}>{money(row.expectedRevenue)}<small>Si signature : {money(row.conditionalRevenue)}</small></td>
                <td className={`${styles.number} ${row.expectedPnl != null ? row.expectedPnl < 0 ? styles.negative : styles.positive : ""}`}>{row.expectedPnl == null ? <span className={styles.estimated}>À renseigner</span> : money(row.expectedPnl)}<small>{data.settings.internalDayCost === 0 ? "Temps non valorisé" : "Avant frais fixes"}</small></td>
                <td><div className={styles.rowActions}><a className={styles.button} href={`/prospects?workspace=tracking&crmView=rows&crmDrawer=${row.id}&crmDrawerTab=tracking`} aria-label={`Fiche commerciale de ${row.companyName}`} onClick={event => event.stopPropagation()}>Fiche <ArrowRight size={12} /></a><a className={styles.iconButton} href={`/prospects/appels?prospectId=${row.id}`} aria-label={`Préparer un appel pour ${row.companyName}`} title="Préparer un appel" onClick={event => event.stopPropagation()}><Phone size={14} /></a></div></td>
              </tr>)}</tbody>
            </table>
            {!shown.length ? <div className={styles.empty}><h3>Aucun prospect dans ce filtre</h3><p>Modifiez la recherche, l’offre ou l’étape commerciale pour retrouver vos prospects.</p></div> : null}
          </div>
          <footer className={styles.ledgerFooter}><span>{rows.length ? currentPage * pageSize + 1 : 0}–{Math.min(rows.length, (currentPage + 1) * pageSize)} / {rows.length.toLocaleString("fr-FR")} prospects</span><div><label className={styles.pageSize}>Lignes<select aria-label="Prospects par page" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(0); }}><option value="10">10</option><option value="25">25</option><option value="50">50</option></select></label><button type="button" className={styles.iconButton} aria-label="Prospects précédents" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}><ArrowLeft size={12} /></button><span>{currentPage + 1} / {Math.max(1, Math.ceil(rows.length / pageSize))}</span><button type="button" className={styles.iconButton} aria-label="Prospects suivants" disabled={(currentPage + 1) * pageSize >= rows.length} onClick={() => setPage(currentPage + 1)}><ArrowRight size={12} /></button></div></footer>
        </div>
      </div>
      <details ref={settingsRef} className={styles.parameters} aria-label="Paramètres des prévisions"><summary><SlidersHorizontal size={14} /> Hypothèses de calcul <ChevronDown size={13} /></summary><div className={styles.parametersBody}><p className={styles.explanation}>Ajustez les offres, les chances de signature et les coûts utilisés dans les prévisions. Les probabilités par étape restent des estimations tant qu’elles ne sont pas calibrées sur votre historique de ventes.</p><GlobalAssumptions key={data.settings.version} settings={data.settings} saving={saving} onApply={applySettings} /></div></details>
      <details className={styles.methodology}><summary><ChevronDown size={12} /> Méthode et sources</summary><p>{data.coverage.stagePriorCount} probabilités proviennent d’un prior d’étape non calibré ; {data.coverage.manualProbabilityCount} sont renseignées individuellement. Les grades de qualification servent au contexte commercial et ne constituent pas des probabilités statistiques.</p><p>{data.coverage.proxyEconomicsCount} comptes utilisent des hypothèses de prix ; {data.coverage.employeeBoundsCount} disposent d’une borne d’effectif et {data.coverage.textContextCount} d’un contexte textuel exploitable. Les prix documentés, les proxys et les hypothèses saisies sont distingués dans chaque prospect.</p><p>E[P&amp;L](c) = {affine(data.totals.affinePnl)}. Charge attendue : {days(data.totals.expectedTotalDays)} ; seuil de coût interne : {data.totals.affinePnl.breakEvenDayCost == null ? "indisponible" : `${money(data.totals.affinePnl.breakEvenDayCost)}/jour`}. Contribution avant frais fixes.</p><ul>{data.assumptions.map((assumption, index) => <li key={index}>{assumption}</li>)}</ul><p>Les filtres portent sur la liste. Le montant en tête décrit le portefeuille complet. {data.distribution.method} Simulation reproductible, graine {data.distribution.seed}. E[CA] exact : {money(data.distribution.revenue.exactMean)} ; moyenne simulée : {money(data.distribution.revenue.mean)} ; erreur type Monte-Carlo : {money(data.distribution.revenue.standardError)}.</p></details>
    </> : null}
    {selected && data ? <ProspectDrawer key={`${selected.id}:${selected.override.version}`} row={selected} settings={data.settings} onClose={close} onSave={applyProspect} onReload={() => { close(); setRefresh(value => value + 1); }} /> : null}
  </section>;
}
