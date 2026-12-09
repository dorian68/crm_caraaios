"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, BarChart3, CalendarDays, Check, ChevronDown, CircleAlert, Clock3, ExternalLink, History, Info, LayoutGrid, List, LoaderCircle, Plus, RefreshCw, Target, TrendingUp, X } from "lucide-react";
import { SALES_STAGE_LABELS, SALES_STAGES, type CreateSalesDealInput, type SalesDeal, type SalesPipelineEvent, type SalesPipelineResponse, type SalesStage } from "@/lib/sales-pipeline-contract";
import { SALES_OFFERS, SALES_OFFER_FAMILY_LABELS, type SalesOffer } from "@/lib/sales-offers";
import type { ProspectListResult } from "@/lib/prospect-factory-crm-contract";
import { crmViewDate, crmViewParameters, replaceCrmViewParameters } from "@/lib/crm-view-state";
import styles from "./sales-pipeline.module.css";

type Props = { refreshToken?: number; onChanged?: () => void; active?: boolean };
type AccountChoice = { id: string; name: string };
type Period = { from: string; to: string };
const api = "/api/prospect-factory/crm/pipeline";
const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const shortDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
const fullDate = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });
const isOpen = (stage: SalesStage) => stage !== "won" && stage !== "lost";
const money = (value: number | null | undefined) => value == null ? "Non renseigné" : euros.format(value);
const rate = (value: number | null | undefined) => value == null ? "—" : `${decimal.format(value * 100)} %`;
const formattedDate = (value: string | null | undefined, withTime = false) => value ? (withTime ? fullDate : shortDate).format(new Date(value)) : "Non renseignée";

class PipelineRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, cache: "no-store", headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers } });
  const payload = await response.json().catch(() => null) as T & { error?: string } | null;
  if (!response.ok || !payload) throw new PipelineRequestError(payload?.error || "Le pipeline n’a pas pu être chargé. Réessayez dans quelques instants.", response.status);
  return payload;
}

function initialPeriod(): Period {
  const now = new Date();
  const from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const params = crmViewParameters();
  return { from: crmViewDate(params.get("pipelineFrom"), from), to: crmViewDate(params.get("pipelineTo"), `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`) };
}

function periodInstant(value: string, nextDay = false) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (nextDay) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString();
}

function localDateTime(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  const parts = new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(date);
  return parts.replace(" ", "T");
}

function dateTimeValue(value: string) { return value ? new Date(value).toISOString() : null; }

function mapUrl(deal: SalesDeal) {
  const params = new URLSearchParams({ crmMapMode: "decision", crmMapOpportunity: deal.id, returnTo: "/prospects?workspace=tracking&crmView=pipeline&pipelineMode=deals" });
  return `/prospects/cartographie/${encodeURIComponent(deal.accountId)}?${params}`;
}

function Metric({ label, value, detail, icon, tone = "" }: { label: string; value: string; detail: string; icon: ReactNode; tone?: "" | "featured" | "signed" }) {
  return <article className={`${styles.metric} ${tone === "featured" ? styles.metricFeatured : tone === "signed" ? styles.metricSigned : ""}`}>
    <span className={styles.metricLabel}>{label}{icon}</span><strong>{value}</strong><small>{detail}</small>
  </article>;
}

function ErrorNotice({ message, retry }: { message: string; retry?: () => void }) {
  return <div className={styles.error} role="alert"><CircleAlert size={17} /><div><p>{message}</p>{retry ? <button type="button" className={styles.button} onClick={retry}><RefreshCw size={14} /> Réessayer</button> : null}</div></div>;
}

function Trend({ points, methodology }: { points: SalesPipelineResponse["trend"]; methodology: string }) {
  const max = Math.max(1, ...points.map(point => point.pipelineValue));
  const path = (field: "pipelineValue" | "weightedPipelineValue") => points.map((point, index) => `${index === 0 ? "M" : "L"}${12 + index / Math.max(1, points.length - 1) * 576},${110 - point[field] / max * 96}`).join(" ");
  return <details className={styles.details}>
    <summary><ChevronDown size={14} /> Évolution du pipeline observé</summary>
    {points.length > 1 ? <div className={styles.trend}><svg className={styles.trendPlot} viewBox="0 0 600 124" role="img" aria-label="Évolution du pipeline brut et pondéré pendant la période observée"><line x1="12" x2="588" y1="110" y2="110" stroke="#e2e9f5" /><path d={path("pipelineValue")} fill="none" stroke="#4d72ce" strokeWidth="2.5" /><path d={path("weightedPipelineValue")} fill="none" stroke="#8bb6a9" strokeWidth="2" strokeDasharray="5 4" /></svg><div className={styles.trendLegend}><span>{formattedDate(points[0].date)}</span><span>Brut · trait bleu / Pondéré · pointillés verts</span><span>{formattedDate(points[points.length - 1].date)}</span></div></div> : <p className={styles.smallEmpty}>L’évolution apparaîtra lorsque plusieurs dates auront été observées.</p>}
    <p className={styles.smallEmpty}>{methodology}</p>
  </details>;
}

type DealForm = {
  accountId: string; accountName: string; opportunityId: string; name: string; description: string; offerId: string; stage: SalesStage; owner: string;
  amount: string; probability: string; finalSignedAmount: string; oneTimeAmount: string; monthlyAmount: string; durationMonths: string; openedAt: string;
  expectedCloseAt: string; actualClosedAt: string; nextActionAt: string; nextActionLabel: string; lastCommercialActivityAt: string; lostReason: string;
};

function formFor(deal: SalesDeal | null, account?: AccountChoice | null): DealForm {
  return {
    accountId: deal?.accountId ?? account?.id ?? "", accountName: deal?.accountName ?? account?.name ?? "", opportunityId: "", name: deal?.name ?? "", description: deal?.description ?? "",
    offerId: deal?.offerId ?? "", stage: deal?.stage ?? "qualification", owner: deal?.owner ?? "", amount: deal?.amount == null ? "" : String(deal.amount),
    probability: deal?.probability == null ? "" : String(deal.probability), finalSignedAmount: deal?.finalSignedAmount == null ? "" : String(deal.finalSignedAmount),
    oneTimeAmount: deal?.oneTimeAmount == null ? "" : String(deal.oneTimeAmount), monthlyAmount: deal?.monthlyAmount == null ? "" : String(deal.monthlyAmount), durationMonths: deal?.durationMonths == null ? "" : String(deal.durationMonths),
    openedAt: localDateTime(deal?.openedAt), expectedCloseAt: localDateTime(deal?.expectedCloseAt), actualClosedAt: localDateTime(deal?.actualClosedAt), nextActionAt: localDateTime(deal?.nextActionAt), nextActionLabel: deal?.nextActionLabel ?? "",
    lastCommercialActivityAt: localDateTime(deal?.lastCommercialActivityAt), lostReason: deal?.lostReason ?? ""
  };
}

const fieldLabels: Record<string, string> = {
  name: "Intitulé", description: "Description", offerId: "Offre", stage: "Étape", owner: "Responsable", amount: "Montant estimé", probability: "Probabilité", finalSignedAmount: "Montant signé",
  oneTimeAmount: "Part ponctuelle", monthlyAmount: "Part mensuelle", durationMonths: "Durée", expectedCloseAt: "Signature prévue", actualClosedAt: "Clôture réelle", nextActionAt: "Échéance de l’action", nextActionLabel: "Prochaine action", lastCommercialActivityAt: "Dernière activité", lostReason: "Motif de perte"
};

function eventValue(field: string, value: unknown, offers: readonly SalesOffer[]) {
  if (value == null || value === "") return "Non renseigné";
  if (field === "stage" && typeof value === "string" && SALES_STAGES.includes(value as SalesStage)) return SALES_STAGE_LABELS[value as SalesStage];
  if (field === "offerId") return offers.find(offer => offer.id === value)?.name ?? String(value);
  if (["amount", "finalSignedAmount", "oneTimeAmount", "monthlyAmount"].includes(field)) return money(Number(value));
  if (field === "probability") return `${value} %`;
  if (field.endsWith("At") && typeof value === "string") return formattedDate(value, true);
  if (field === "durationMonths") return `${value} mois`;
  return String(value);
}

function DealHistory({ events, offers }: { events: SalesPipelineEvent[]; offers: readonly SalesOffer[] }) {
  return <ol className={styles.history}>{events.map(event => <li key={event.id}>
    <time dateTime={event.occurredAt}>{formattedDate(event.occurredAt, true)}</time>
    <strong>{event.type === "created" ? "Affaire créée" : event.type === "imported" ? "Affaire reprise du suivi commercial" : event.type === "activity" ? "Activité commerciale consignée" : "Affaire mise à jour"}</strong>
    {event.note ? <p>{event.note}</p> : null}
    {event.changedFields.filter(field => fieldLabels[field]).map(field => <p key={field}>{fieldLabels[field]} : {event.before ? `${eventValue(field, event.before[field as keyof SalesDeal], offers)} → ` : ""}{eventValue(field, event.after[field as keyof SalesDeal], offers)}</p>)}
  </li>)}</ol>;
}

function DealEditor({ initialDeal, account, offers, opportunities, onClose, onSaved }: { initialDeal: SalesDeal | null; account: AccountChoice | null; offers: readonly SalesOffer[]; opportunities: SalesPipelineResponse["filterOptions"]["opportunities"]; onClose: () => void; onSaved: () => void }) {
  const [deal, setDeal] = useState(initialDeal);
  const [form, setForm] = useState(() => formFor(initialDeal, account));
  const [query, setQuery] = useState("");
  const [accounts, setAccounts] = useState<AccountChoice[]>([]);
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [events, setEvents] = useState<SalesPipelineEvent[]>([]);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(Boolean(initialDeal));
  const [activityNote, setActivityNote] = useState("");
  const [activityMessage, setActivityMessage] = useState<string | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const formId = useId();
  const idempotencyKey = useRef(crypto.randomUUID());
  const selectedOffer = offers.find(offer => offer.id === form.offerId);
  const hasComponents = form.oneTimeAmount !== "" || form.monthlyAmount !== "";
  const componentTotal = form.monthlyAmount !== "" && !form.durationMonths ? null : Number(form.oneTimeAmount || 0) + Number(form.monthlyAmount || 0) * Number(form.durationMonths || 0);
  const inputTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const field = <K extends keyof DealForm>(key: K, value: DealForm[K]) => setForm(current => ({ ...current, [key]: value }));

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.querySelector<HTMLElement>("input:not([disabled]), button")?.focus();
    return () => { document.body.style.overflow = previousOverflow; previousFocus?.focus({ preventScroll: true }); };
  }, []);

  useEffect(() => {
    if (form.accountId || deal) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setAccountLoading(true);
      setAccountError(null);
      request<ProspectListResult>(`/api/prospect-factory/crm/prospects?${new URLSearchParams({ query, limit: "20" })}`, { signal: controller.signal })
        .then(result => { setAccounts(result.prospects.map(prospect => ({ id: prospect.id, name: prospect.snapshot.commercialName || prospect.snapshot.companyName }))); })
        .catch((caught: unknown) => { if (!controller.signal.aborted) setAccountError(caught instanceof Error ? caught.message : "Les entreprises n’ont pas pu être chargées."); })
        .finally(() => { if (!controller.signal.aborted) setAccountLoading(false); });
    }, 250);
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [query, form.accountId, deal]);

  const loadHistory = useCallback(async (signal?: AbortSignal) => {
    if (!initialDeal) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try { const result = await request<{ deal: SalesDeal; events: SalesPipelineEvent[] }>(`${api}/${initialDeal.id}`, { signal }); setEvents(result.events); }
    catch (caught: unknown) { if (!signal?.aborted) setHistoryError(caught instanceof Error ? caught.message : "L’historique est indisponible."); }
    finally { if (!signal?.aborted) setHistoryLoading(false); }
  }, [initialDeal]);

  useEffect(() => { const controller = new AbortController(); queueMicrotask(() => { if (!controller.signal.aborted) void loadHistory(controller.signal); }); return () => controller.abort(); }, [loadHistory]);

  function trapFocus(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape" && !saving) { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key !== "Tab") return;
    const items = dialogRef.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex="0"]');
    if (!items?.length) return;
    const visible = [...items].filter(element => element.getClientRects().length > 0);
    const first = visible[0], last = visible[visible.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }

  async function reloadConflict() {
    if (!deal) return;
    setSaving(true);
    try { const result = await request<{ deal: SalesDeal; events: SalesPipelineEvent[] }>(`${api}/${deal.id}`); setDeal(result.deal); setForm(formFor(result.deal)); setEvents(result.events); setError(null); setConflict(false); }
    catch (caught: unknown) { setError(caught instanceof Error ? caught.message : "L’affaire n’a pas pu être rechargée."); }
    finally { setSaving(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null); setConflict(false); setSaving(true);
    try {
      if (!form.accountId) throw new Error("Choisissez l’entreprise à laquelle rattacher cette affaire.");
      if (form.monthlyAmount !== "" && !form.durationMonths) throw new Error("Renseignez une durée contractuelle pour calculer le montant de l’abonnement.");
      const nullableNumber = (value: string) => value === "" ? null : Number(value);
      const payload = {
        name: form.name.trim(), ...(!deal && form.opportunityId && !form.description.trim() ? {} : { description: form.description.trim() }), offerId: form.offerId || null, stage: form.stage, owner: form.owner.trim() || null,
        amount: hasComponents ? null : nullableNumber(form.amount), probability: nullableNumber(form.probability), finalSignedAmount: nullableNumber(form.finalSignedAmount),
        oneTimeAmount: nullableNumber(form.oneTimeAmount), monthlyAmount: nullableNumber(form.monthlyAmount), durationMonths: nullableNumber(form.durationMonths),
        expectedCloseAt: dateTimeValue(form.expectedCloseAt), actualClosedAt: dateTimeValue(form.actualClosedAt), nextActionAt: dateTimeValue(form.nextActionAt), nextActionLabel: form.nextActionLabel.trim() || null,
        lastCommercialActivityAt: dateTimeValue(form.lastCommercialActivityAt), lostReason: form.lostReason.trim() || null
      };
      if (deal) await request(`${api}/${deal.id}`, { method: "PATCH", body: JSON.stringify({ ...payload, expectedVersion: deal.version }) });
      else { const input: CreateSalesDealInput = { ...payload, accountId: form.accountId, idempotencyKey: idempotencyKey.current, ...(form.opportunityId ? { opportunityId: form.opportunityId } : {}), ...(form.openedAt ? { openedAt: dateTimeValue(form.openedAt)! } : {}) }; await request(api, { method: "POST", body: JSON.stringify(input) }); }
      onSaved();
    } catch (caught: unknown) {
      const stale = caught instanceof PipelineRequestError && caught.status === 409;
      setConflict(stale);
      setError(stale ? "Cette affaire a été modifiée depuis son ouverture. Rechargez la dernière version avant d’enregistrer vos modifications." : caught instanceof Error ? caught.message : "L’affaire n’a pas pu être enregistrée.");
    } finally { setSaving(false); }
  }

  async function logActivity() {
    if (!deal || !activityNote.trim()) return;
    setSaving(true); setError(null); setActivityMessage(null);
    try {
      const result = await request<{ deal: SalesDeal }>(`${api}/${deal.id}/activities`, { method: "POST", body: JSON.stringify({ expectedVersion: deal.version, note: activityNote.trim(), nextActionAt: dateTimeValue(form.nextActionAt), nextActionLabel: form.nextActionLabel.trim() || null }) });
      setDeal(result.deal); setForm(current => ({ ...current, lastCommercialActivityAt: localDateTime(result.deal.lastCommercialActivityAt) })); setActivityNote(""); setActivityMessage("Activité consignée. La dernière activité commerciale a été actualisée."); await loadHistory();
    } catch (caught: unknown) { setError(caught instanceof Error ? caught.message : "L’activité n’a pas pu être enregistrée."); setConflict(caught instanceof PipelineRequestError && caught.status === 409); }
    finally { setSaving(false); }
  }

  return <div className={styles.overlay} onClick={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <section ref={dialogRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby={headingId} onKeyDown={trapFocus}>
      <header className={styles.dialogHeader}><div><span className={styles.eyebrow}><Target size={14} /> Opportunité commerciale</span><h3 id={headingId}>{deal ? deal.name : "Créer une affaire"}</h3><p>{deal ? `${deal.accountName} · Historique depuis le ${formattedDate(deal.historyStartAt)}` : "Une affaire, une offre et une prochaine action."}</p></div><button type="button" className={styles.iconButton} aria-label="Fermer la fiche affaire" onClick={onClose} disabled={saving}><X size={18} /></button></header>
      <div className={styles.dialogBody}>
        <form id={formId} className={styles.form} onSubmit={event => void save(event)}>
          {error ? <><ErrorNotice message={error} />{conflict ? <button type="button" className={styles.button} onClick={() => void reloadConflict()} disabled={saving}><RefreshCw size={14} /> Recharger la dernière version</button> : null}</> : null}
          <div className={styles.formGrid}>
            <div className={styles.fullWidth}>
              {form.accountId ? <div className={styles.selectedAccount}><span><strong>Entreprise</strong><br /><span>{form.accountName}</span></span>{!deal ? <button type="button" aria-label="Choisir une autre entreprise" onClick={() => setForm(current => ({ ...current, accountId: "", accountName: "", opportunityId: "" }))}><X size={16} /></button> : null}</div> : <><label>Entreprise suivie<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Rechercher une entreprise du CRM…" maxLength={120} autoComplete="off" /></label>{accountLoading ? <p className={styles.smallEmpty}>Recherche des entreprises…</p> : accountError ? <p className={styles.smallEmpty} role="alert">{accountError}</p> : <div className={styles.accountResults} aria-label="Entreprises disponibles">{accounts.map(item => <button type="button" key={item.id} className={styles.accountResult} onClick={() => setForm(current => ({ ...current, accountId: item.id, accountName: item.name, opportunityId: "" }))}><strong>{item.name}</strong></button>)}{!accounts.length ? <p className={styles.smallEmpty}>Aucune entreprise trouvée. Ajoutez d’abord la société au Suivi commercial.</p> : null}</div>}</>}
            </div>
            {!deal && form.accountId && opportunities.some(item => item.accountId === form.accountId) ? <label className={styles.fullWidth}>Opportunité de la cartographie<select aria-label="Opportunité de la cartographie" value={form.opportunityId} onChange={event => { const opportunity = opportunities.find(item => item.id === event.target.value); setForm(current => ({ ...current, opportunityId: event.target.value, ...(opportunity ? { name: opportunity.name } : {}) })); }}><option value="">Créer une nouvelle opportunité</option>{opportunities.filter(item => item.accountId === form.accountId).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select><small>Reprendre une opportunité existante conserve ses liens avec le champion et les décideurs.</small></label> : null}
            <label className={styles.fullWidth}>Intitulé de l’affaire<input value={form.name} onChange={event => field("name", event.target.value)} placeholder="Ex. Automatiser le reporting mensuel" required maxLength={240} /></label>
            <label className={styles.fullWidth}>Offre<select aria-label="Offre" value={form.offerId} onChange={event => field("offerId", event.target.value)}><option value="">Offre à préciser</option>{(["reporting_operations", "guadeloupe"] as const).map(family => <optgroup key={family} label={SALES_OFFER_FAMILY_LABELS[family]}>{offers.filter(offer => offer.family === family).map(offer => <option key={offer.id} value={offer.id}>{offer.name}</option>)}</optgroup>)}</select></label>
            {selectedOffer ? <div className={`${styles.offerNote} ${styles.fullWidth}`}><strong>{SALES_OFFER_FAMILY_LABELS[selectedOffer.family]} · {selectedOffer.name}</strong><p>{selectedOffer.description}</p><p>{selectedOffer.pricing.kind === "reference" ? "Budget de référence : " : selectedOffer.pricing.kind === "from" ? "À partir de : " : selectedOffer.pricing.kind === "fixed" ? "Tarif catalogue : " : "Sur devis. "}{selectedOffer.pricing.oneTime != null ? `${money(selectedOffer.pricing.oneTime)} HT ponctuels. ` : ""}{selectedOffer.pricing.monthly != null ? `${money(selectedOffer.pricing.monthly)} HT/mois. ` : ""}{selectedOffer.pricing.note}</p><small>Source : {selectedOffer.source.document} · {selectedOffer.source.version} · {formattedDate(selectedOffer.source.date)}. Le montant de l’affaire reste à renseigner selon son périmètre.</small></div> : null}
            <label>Étape<select aria-label="Étape" value={form.stage} onChange={event => { const nextStage = event.target.value as SalesStage; setForm(current => ({ ...current, stage: nextStage, ...(isOpen(nextStage) ? { actualClosedAt: "", finalSignedAmount: "", lostReason: "", ...(!isOpen(current.stage) ? { probability: "" } : {}) } : {}) })); }}>{SALES_STAGES.map(stage => <option key={stage} value={stage}>{SALES_STAGE_LABELS[stage]}</option>)}</select></label>
            <label>Responsable<input value={form.owner} onChange={event => field("owner", event.target.value)} maxLength={240} placeholder="Nom du responsable" /></label>
            <label>Montant contractuel estimé (€ HT)<input type="number" value={hasComponents ? componentTotal ?? "" : form.amount} onChange={event => field("amount", event.target.value)} disabled={hasComponents} min="0" max="1000000000" step="0.01" placeholder={hasComponents ? "Durée nécessaire pour calculer le total" : "Non renseigné"} /><small>{hasComponents ? componentTotal == null ? "La durée contractuelle est nécessaire pour calculer le total." : `Total calculé : ${money(componentTotal)} HT = part ponctuelle + mensualité × durée.` : "Valeur totale de cette affaire sur la durée convenue."}</small></label>
            <label>Signature prévue<input type="datetime-local" step="1" value={form.expectedCloseAt} onChange={event => field("expectedCloseAt", event.target.value)} /></label>
            <label>Prochaine action<input value={form.nextActionLabel} onChange={event => field("nextActionLabel", event.target.value)} maxLength={2000} placeholder="Ex. Valider le périmètre avec le sponsor" /></label>
            <label>Échéance de la prochaine action<input type="datetime-local" step="1" value={form.nextActionAt} onChange={event => field("nextActionAt", event.target.value)} /><small>Saisie des horaires : {inputTimezone}.</small></label>
            {form.stage === "won" ? <label>Montant final signé (€ HT)<input type="number" value={form.finalSignedAmount} onChange={event => field("finalSignedAmount", event.target.value)} min="0" max="1000000000" step="0.01" placeholder="Montant du contrat confirmé" required /><small>Montant contractuel confirmé lors de la signature.</small></label> : null}
            {!isOpen(form.stage) ? <label>Date de clôture réelle<input type="datetime-local" step="1" value={form.actualClosedAt} onChange={event => field("actualClosedAt", event.target.value)} required /><small>Date de l’accord confirmé ou de la perte de l’affaire.</small></label> : null}
            {!deal && !isOpen(form.stage) ? <label>Date réelle d’ouverture<input type="datetime-local" step="1" value={form.openedAt} onChange={event => field("openedAt", event.target.value)} required /><small>Pour reprendre une affaire déjà clôturée, renseignez sa date d’ouverture connue, antérieure ou égale à sa clôture.</small></label> : null}
            {form.stage === "lost" ? <label className={styles.fullWidth}>Motif de perte<textarea value={form.lostReason} onChange={event => field("lostReason", event.target.value)} required maxLength={2000} placeholder="Budget, calendrier, concurrence, absence de besoin…" /></label> : null}
          </div>
          <details className={styles.details}><summary><ChevronDown size={14} /> Prévision de signature</summary><label>Probabilité de signature (%)<input type="number" value={form.probability} onChange={event => field("probability", event.target.value)} min="0" max="100" step="1" placeholder="À estimer" /><small>Facultatif. Cette estimation sert au pipeline pondéré ; elle est distincte du score de qualification.</small></label></details>
          <details className={styles.details} open={hasComponents || undefined}><summary><ChevronDown size={14} /> Décomposer le montant : ponctuel et abonnement</summary><div className={styles.formGrid}><label>Part ponctuelle (€ HT)<input type="number" min="0" max="1000000000" step="0.01" value={form.oneTimeAmount} onChange={event => field("oneTimeAmount", event.target.value)} placeholder="Non renseignée" /></label><label>Mensualité (€ HT/mois)<input type="number" min="0" max="1000000000" step="0.01" value={form.monthlyAmount} onChange={event => field("monthlyAmount", event.target.value)} placeholder="Non renseignée" /></label><label>Durée contractuelle (mois)<input type="number" min="1" max="120" step="1" value={form.durationMonths} onChange={event => field("durationMonths", event.target.value)} required={form.monthlyAmount !== ""} placeholder="Durée convenue" /></label><p className={styles.smallEmpty}>Renseignez les montants convenus pour cette affaire et sa durée. Le budget de référence de l’offre reste un repère.</p></div></details>
          <details className={styles.details}><summary><ChevronDown size={14} /> Contexte et description</summary><label>Description<textarea value={form.description} onChange={event => field("description", event.target.value)} maxLength={20000} placeholder="Besoin, périmètre, critères de décision…" /></label>{!deal && isOpen(form.stage) ? <label>Date réelle d’ouverture, pour une reprise historique<input type="datetime-local" step="1" value={form.openedAt} onChange={event => field("openedAt", event.target.value)} /><small>Facultatif. Renseignez une date connue pour reprendre une affaire déjà engagée.</small></label> : null}<label>Dernière activité commerciale connue<input type="datetime-local" step="1" value={form.lastCommercialActivityAt} onChange={event => field("lastCommercialActivityAt", event.target.value)} /></label></details>
        </form>
        {deal ? <>
          <details className={styles.details}><summary><Plus size={14} /> Consigner une activité réalisée</summary><div className={styles.form}><label>Compte rendu de l’échange<textarea value={activityNote} onChange={event => setActivityNote(event.target.value)} maxLength={2000} placeholder="Ex. Appel avec le sponsor : proposition relue, retour attendu vendredi." /></label><small>L’activité est enregistrée à l’instant présent avec la prochaine action et son échéance saisies ci-dessus.</small><button type="button" className={styles.button} disabled={saving || !activityNote.trim()} onClick={() => void logActivity()}><Check size={14} /> Consigner l’activité</button>{activityMessage ? <p className={styles.smallEmpty} role="status">{activityMessage}</p> : null}</div></details>
          <details className={styles.details}><summary><History size={14} /> Historique de l’affaire{events.length ? ` · ${events.length}` : ""}</summary>{historyLoading ? <p className={styles.smallEmpty}>Chargement de l’historique…</p> : historyError ? <ErrorNotice message={historyError} retry={() => void loadHistory()} /> : events.length ? <DealHistory events={events} offers={offers} /> : <p className={styles.smallEmpty}>Aucun événement disponible.</p>}</details>
        </> : null}
      </div>
      <footer className={styles.dialogFooter}>{deal ? <a className={styles.button} href={mapUrl(deal)}><ExternalLink size={14} /> Cartographie & décideurs</a> : null}<div><button type="button" className={styles.button} disabled={saving} onClick={onClose}>Annuler</button><button type="submit" form={formId} className={styles.primary} disabled={saving || !form.accountId}>{saving ? <LoaderCircle size={15} className={styles.spin} /> : <Check size={15} />}{saving ? "Enregistrement…" : deal ? "Enregistrer" : "Créer l’affaire"}</button></div></footer>
    </section>
  </div>;
}

const riskLabels: Record<SalesPipelineResponse["risks"][number]["reasons"][number], string> = {
  no_next_action: "Prochaine action à planifier", overdue_action: "Action en retard", overdue_close: "Signature prévue dépassée", stale_activity: "Aucun échange récent", stalled_stage: "Étape sans progression"
};

export function SalesPipeline({ refreshToken = 0, onChanged, active = true }: Props) {
  const [period, setPeriod] = useState<Period>(initialPeriod);
  const [owner, setOwner] = useState(() => crmViewParameters().get("pipelineOwner")?.slice(0, 180) ?? "");
  const [offerId, setOfferId] = useState(() => crmViewParameters().get("pipelineOffer")?.slice(0, 180) ?? "");
  const [accountId, setAccountId] = useState(() => crmViewParameters().get("pipelineAccount")?.slice(0, 180) ?? "");
  const [stage, setStage] = useState<SalesStage | "">(() => { const value = crmViewParameters().get("pipelineStage"); return SALES_STAGES.includes(value as SalesStage) ? value as SalesStage : ""; });
  const [view, setView] = useState<"list" | "board">(() => crmViewParameters().get("pipelineView") === "board" ? "board" : "list");
  const [data, setData] = useState<SalesPipelineResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [editor, setEditor] = useState<{ deal: SalesDeal | null; account: AccountChoice | null } | null>(null);
  const [legacyBusy, setLegacyBusy] = useState<string | null>(null);
  const [legacyError, setLegacyError] = useState<string | null>(null);
  const offerOptions = data?.offers ?? SALES_OFFERS;

  useEffect(() => {
    const restore = () => {
      const params = crmViewParameters();
      setPeriod(initialPeriod()); setOwner(params.get("pipelineOwner")?.slice(0, 180) ?? "");
      setOfferId(params.get("pipelineOffer")?.slice(0, 180) ?? ""); setAccountId(params.get("pipelineAccount")?.slice(0, 180) ?? "");
      const nextStage = params.get("pipelineStage");
      setStage(SALES_STAGES.includes(nextStage as SalesStage) ? nextStage as SalesStage : "");
      setView(params.get("pipelineView") === "board" ? "board" : "list");
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (active) replaceCrmViewParameters({ pipelineFrom: period.from, pipelineTo: period.to, pipelineOwner: owner, pipelineOffer: offerId, pipelineAccount: accountId, pipelineStage: stage, pipelineView: view === "board" ? view : null });
  }, [active, period, owner, offerId, accountId, stage, view]);

  const load = useCallback(async (signal: AbortSignal) => {
    if (!period.from || !period.to || period.from > period.to) { setError("Choisissez une date de fin postérieure ou égale à la date de début."); setLoading(false); return; }
    setLoading(true); setError(null);
    const parameters = new URLSearchParams({ from: periodInstant(period.from), to: periodInstant(period.to, true) });
    if (owner) parameters.set("owner", owner);
    if (offerId) parameters.set("offerId", offerId);
    if (accountId) parameters.set("accountId", accountId);
    try { const result = await request<SalesPipelineResponse>(`${api}?${parameters}`, { signal }); if (!signal.aborted) setData(result); }
    catch (caught: unknown) { if (!signal.aborted) setError(caught instanceof Error ? caught.message : "Le pipeline est indisponible."); }
    finally { if (!signal.aborted) setLoading(false); }
  }, [period, owner, offerId, accountId]);

  useEffect(() => { if (!active) return; const controller = new AbortController(); queueMicrotask(() => { if (!controller.signal.aborted) void load(controller.signal); }); return () => controller.abort(); }, [active, load, refresh, refreshToken]);

  useEffect(() => {
    const parameters = new URLSearchParams(window.location.search);
    const target = parameters.get("pipelineAccount");
    if (!target || parameters.get("pipelineCreate") !== "1") return;
    const controller = new AbortController();
    request<{ prospect: ProspectListResult["prospects"][number] }>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(target)}`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setEditor({ deal: null, account: { id: result.prospect.id, name: result.prospect.snapshot.commercialName || result.prospect.snapshot.companyName } });
        const nextParameters = new URLSearchParams(window.location.search);
        nextParameters.delete("pipelineCreate");
        window.history.replaceState(null, "", `${window.location.pathname}?${nextParameters}`);
      })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "L’entreprise n’a pas pu être ouverte."); });
    return () => controller.abort();
  }, []);

  const dealMap = useMemo(() => new Map((data?.deals ?? []).map(deal => [deal.id, deal])), [data?.deals]);
  const visibleDeals = (data?.deals ?? []).filter(deal => !stage || deal.stage === stage);

  function changed() { setEditor(null); setRefresh(value => value + 1); onChanged?.(); }

  async function importLegacy(account: SalesPipelineResponse["legacy"]["accounts"][number]) {
    setLegacyBusy(account.accountId); setLegacyError(null);
    try {
      await request(`${api}/import-legacy`, { method: "POST", body: JSON.stringify({ accountId: account.accountId, expectedVersion: account.version, idempotencyKey: `pipeline-legacy:${account.accountId}` }) });
      changed();
    } catch (caught: unknown) { setLegacyError(caught instanceof Error ? caught.message : "Cette affaire doit être reprise manuellement."); }
    finally { setLegacyBusy(null); }
  }

  return <section className={styles.workspace} aria-label="Pipeline et performance commerciale" aria-busy={loading}>
    <header className={styles.header}><div><span className={styles.eyebrow}><TrendingUp size={15} /> Pilotage commercial</span><h2>Pipeline & performance</h2><p>Suivez la valeur de vos affaires, leur progression et la prochaine action pour les faire avancer.</p></div><div className={styles.headerActions}><button type="button" className={styles.iconButton} onClick={() => setRefresh(value => value + 1)} disabled={loading} aria-label="Actualiser le pipeline"><RefreshCw size={16} className={loading ? styles.spin : ""} /></button><button type="button" className={styles.primary} onClick={() => setEditor({ deal: null, account: null })}><Plus size={16} /> Nouvelle affaire</button></div></header>
    <div className={styles.filters}><label>Résultats à partir du<input type="date" value={period.from} max={period.to} onChange={event => setPeriod(current => ({ ...current, from: event.target.value }))} /></label><label>Jusqu’au<input type="date" value={period.to} min={period.from} onChange={event => setPeriod(current => ({ ...current, to: event.target.value }))} /></label><label>Responsable<select value={owner} onChange={event => setOwner(event.target.value)}><option value="">Tous les responsables</option>{data?.filterOptions.owners.map(item => <option key={item} value={item}>{item}</option>)}</select></label><label>Offre<select value={offerId} onChange={event => setOfferId(event.target.value)}><option value="">Toutes les offres</option>{(["reporting_operations", "guadeloupe"] as const).map(family => <optgroup key={family} label={SALES_OFFER_FAMILY_LABELS[family]}>{offerOptions.filter(offer => offer.family === family).map(offer => <option key={offer.id} value={offer.id}>{offer.name}</option>)}</optgroup>)}</select></label><label>Entreprise<select value={accountId} onChange={event => setAccountId(event.target.value)}><option value="">Toutes les entreprises</option>{data?.filterOptions.accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label><p className={styles.periodNote}>Pipeline : affaires ouvertes aujourd’hui. Résultats signés et clôturés : période sélectionnée, en jours UTC. Conversions : affaires entrées dans chaque étape pendant cette période.</p></div>
    {error ? <ErrorNotice message={error} retry={() => setRefresh(value => value + 1)} /> : null}
    {loading && !data ? <div className={styles.loading} role="status"><LoaderCircle size={20} className={styles.spin} /> Chargement du pipeline…</div> : null}
    {data && !error ? <>
      <dl className={styles.commercialSummary} aria-label="Synthèse des affaires">
        <div><dt>Pipeline ouvert</dt><dd>{data.metrics.openCount === 0 ? "Aucune affaire" : data.metrics.amountKnownCount === 0 ? "À renseigner" : money(data.metrics.pipelineValue)}<small>{data.metrics.openCount} affaire{data.metrics.openCount > 1 ? "s" : ""} ouverte{data.metrics.openCount > 1 ? "s" : ""} · {data.metrics.amountKnownCount} montant{data.metrics.amountKnownCount > 1 ? "s" : ""} renseigné{data.metrics.amountKnownCount > 1 ? "s" : ""}</small></dd></div>
        <div><dt>Montant signé</dt><dd>{money(data.metrics.wonValue)}<small>{data.metrics.wonCount} affaire{data.metrics.wonCount > 1 ? "s" : ""} gagnée{data.metrics.wonCount > 1 ? "s" : ""} sur la période</small></dd></div>
      </dl>
      <section className={styles.priorities} aria-label="Prochaines priorités commerciales">
        {data.risks.length ? <article className={styles.panel}><header className={styles.panelHeader}><h3><CircleAlert size={17} /> Prochaines priorités</h3><span>{data.metrics.atRiskCount} à examiner</span></header><p className={styles.panelIntro}>Des actions proposées à partir des échéances et activités enregistrées.</p>{data.risks.length ? <ul className={styles.riskList}>{data.risks.slice(0, 5).map(risk => <li key={risk.dealId}><span className={styles.riskIcon}><Clock3 size={15} /></span><div className={styles.riskText}><strong>{risk.name}</strong><span>{risk.accountName} · {risk.reasons.map(reason => riskLabels[reason]).join(" · ")}</span><span>{risk.nextAction}</span></div><button type="button" className={styles.riskAction} onClick={() => { const deal = dealMap.get(risk.dealId); if (deal) setEditor({ deal, account: null }); }}>Planifier <ArrowRight size={12} /></button></li>)}</ul> : <p className={styles.smallEmpty}>Aucune alerte détectée sur les affaires de ce périmètre.</p>}<p className={styles.riskFooter}>Repères : {data.methodology.staleDays} jours sans activité commerciale, {data.methodology.stalledDays} jours dans la même étape. Chaque affaire conserve ses faits et son historique.</p></article> : <p className={styles.emptyPriorities}><Check size={15} aria-hidden="true" /><span>Aucune alerte détectée sur les affaires de ce périmètre.</span></p>}
      </section>
      <div className={styles.sectionHeader}><h3>Vos affaires <span>{visibleDeals.length}</span></h3><div className={styles.sectionTools}><label className={styles.srOnly} htmlFor="pipeline-stage-filter">Filtrer les affaires par étape</label><select id="pipeline-stage-filter" className={styles.stageFilter} value={stage} onChange={event => setStage(event.target.value as SalesStage | "")}><option value="">Toutes les étapes</option>{SALES_STAGES.map(item => <option key={item} value={item}>{SALES_STAGE_LABELS[item]}</option>)}</select><div className={styles.viewSwitch} aria-label="Présentation des affaires"><button type="button" className={view === "list" ? styles.viewActive : ""} onClick={() => setView("list")} aria-pressed={view === "list"}><List size={14} /> Liste</button><button type="button" className={view === "board" ? styles.viewActive : ""} onClick={() => setView("board")} aria-pressed={view === "board"}><LayoutGrid size={14} /> Kanban</button></div></div></div>
      {!visibleDeals.length ? <div className={styles.empty}><Target size={31} /><h3>{owner || offerId || accountId || stage ? "Aucune affaire dans ce périmètre" : "Votre pipeline commence avec une première affaire"}</h3><p>Rattachez une offre à une entreprise suivie, précisez son avancement et planifiez la prochaine action.</p><button type="button" className={styles.primary} onClick={() => setEditor({ deal: null, account: null })}><Plus size={15} /> Créer une affaire</button></div> : view === "list" ? <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th scope="col">Affaire / entreprise</th><th scope="col">Étape</th><th scope="col">Montant HT</th><th scope="col">Signature prévue</th><th scope="col">Prochaine action</th><th scope="col">Responsable</th></tr></thead><tbody>{visibleDeals.map(deal => <tr key={deal.id}><td><button type="button" className={styles.dealTitle} onClick={() => setEditor({ deal, account: null })}>{deal.name}</button><small>{deal.accountName}</small><small>{offerOptions.find(offer => offer.id === deal.offerId)?.name ?? "Offre à préciser"}</small></td><td><span className={styles.badge} data-stage={deal.stage}>{SALES_STAGE_LABELS[deal.stage]}</span></td><td><span className={styles.amount}>{money(deal.stage === "won" ? deal.finalSignedAmount : deal.amount)}</span></td><td>{formattedDate(deal.expectedCloseAt)}{deal.actualClosedAt ? <small>Clôturée le {formattedDate(deal.actualClosedAt)}</small> : null}</td><td>{deal.nextActionLabel || "À planifier"}<small>{deal.nextActionAt ? formattedDate(deal.nextActionAt, true) : "Échéance à préciser"}</small></td><td>{deal.owner || "À attribuer"}</td></tr>)}</tbody></table></div> : <div className={styles.boardWrap} role="region" aria-label="Tableau des affaires par étape" tabIndex={0}><div className={styles.board} style={{ gridTemplateColumns: stage ? "minmax(210px, 1fr)" : undefined }}>{SALES_STAGES.filter(item => !stage || item === stage).map(item => { const deals = visibleDeals.filter(deal => deal.stage === item); const summary = data.stages.find(entry => entry.stage === item); return <section key={item} className={styles.column}><header className={styles.columnHeader}><h4>{SALES_STAGE_LABELS[item]}</h4><span>{deals.length}</span></header><p>{money(summary?.amount ?? 0)} HT connus</p><div className={styles.dealCards}>{deals.map(deal => <article key={deal.id} className={styles.dealCard}><button type="button" className={styles.dealTitle} onClick={() => setEditor({ deal, account: null })}>{deal.name}</button><small>{deal.accountName}</small><div><span className={styles.amount}>{money(deal.stage === "won" ? deal.finalSignedAmount : deal.amount)}</span></div><p><CalendarDays size={13} /><span>{deal.nextActionLabel || "Prochaine action à planifier"}{deal.nextActionAt ? ` · ${formattedDate(deal.nextActionAt)}` : ""}</span></p></article>)}</div>{!deals.length ? <div className={styles.columnEmpty}>Aucune affaire</div> : null}</section>; })}</div></div>}
      {data.legacy.accountCount > 0 ? <details className={styles.panel}><summary className={styles.dealTitle}><Info size={16} /> {data.legacy.accountCount} compte{data.legacy.accountCount > 1 ? "s" : ""} avec un ancien montant à reprendre</summary><p className={styles.smallEmpty}>Ces montants du suivi entreprise ({money(data.legacy.knownValue)} connus) sont présentés séparément. La reprise rattache le montant à une affaire et conserve sa provenance.</p>{legacyError ? <ErrorNotice message={legacyError} /> : null}<ul className={styles.riskList}>{data.legacy.accounts.map(account => <li key={account.accountId}><div className={styles.riskText}><strong>{account.accountName} · {money(account.amount)}</strong><span>{account.reason}</span></div><button type="button" className={styles.button} disabled={Boolean(legacyBusy) || !account.canImport} title={account.canImport ? "Reprendre ce montant dans une affaire" : account.reason} onClick={() => void importLegacy(account)}>{legacyBusy === account.accountId ? <LoaderCircle size={14} className={styles.spin} /> : <Plus size={14} />} Reprendre</button><button type="button" className={styles.button} onClick={() => setEditor({ deal: null, account: { id: account.accountId, name: account.accountName } })}>Créer une affaire</button></li>)}</ul></details> : null}
      <details className={styles.performance} aria-label="Performance commerciale"><summary><BarChart3 size={16} /> Performance commerciale <ChevronDown size={14} /></summary><div className={styles.performanceBody}>
        <div className={styles.metrics}>
        <Metric label="Pipeline pondéré" value={data.metrics.openCount === 0 ? "À calculer" : data.metrics.weightedKnownCount === 0 ? "À renseigner" : money(data.metrics.weightedPipelineValue)} detail="Montant × probabilité de signature" icon={<TrendingUp size={16} />} />
        <Metric label="Taux de gain" value={rate(data.metrics.winRate)} detail={`${data.metrics.wonCount} gagnée${data.metrics.wonCount > 1 ? "s" : ""} / ${data.metrics.wonCount + data.metrics.lostCount} clôturée${data.metrics.wonCount + data.metrics.lostCount > 1 ? "s" : ""}`} icon={<Target size={16} />} />
        <Metric label="Cycle moyen" value={data.metrics.averageCycleDays == null ? "—" : `${decimal.format(data.metrics.averageCycleDays)} jours`} detail={`Création → signature · ${data.metrics.cycleSampleCount} affaire${data.metrics.cycleSampleCount > 1 ? "s" : ""} documentée${data.metrics.cycleSampleCount > 1 ? "s" : ""}`} icon={<Clock3 size={16} />} />
        <Metric label="Panier moyen signé" value={data.metrics.averageWonValue == null ? "—" : money(data.metrics.averageWonValue)} detail={`${data.metrics.wonAmountKnownCount} montant${data.metrics.wonAmountKnownCount > 1 ? "s" : ""} confirmé${data.metrics.wonAmountKnownCount > 1 ? "s" : ""} sur la période`} icon={<BarChart3 size={16} />} />
        </div>
      <p className={styles.coverage}><strong>Couverture des calculs :</strong> montants connus pour {data.metrics.amountKnownCount}/{data.metrics.openCount} affaires ouvertes ; montant et probabilité connus pour {data.metrics.weightedKnownCount}/{data.metrics.openCount}. {data.methodology.amounts}</p>
        <article className={styles.panel}><header className={styles.panelHeader}><h3><BarChart3 size={17} /> Progression des affaires</h3><span>Stock actuel</span></header><p className={styles.panelIntro}>Nombre d’affaires et montant connu à chaque étape ouverte.</p><div className={styles.stageRows}>{data.stages.filter(item => isOpen(item.stage)).map(item => <div className={styles.stageRow} key={item.stage}><span className={styles.stageLabel}>{item.label}</span><span className={styles.stageCount}>{item.count} affaire{item.count > 1 ? "s" : ""}</span><span className={styles.stageValue}>{money(item.amount)}</span></div>)}</div><div className={styles.conversions}><p>Conversions observées sur la période</p>{data.conversions.map(item => <div className={styles.conversionRow} key={`${item.fromStage}:${item.toStage}`}><span>{SALES_STAGE_LABELS[item.fromStage]} → {SALES_STAGE_LABELS[item.toStage]}{item.pending ? ` · ${item.pending} encore en cours` : ""}</span><strong>{rate(item.rate)} <span>({item.converted}/{item.entered})</span></strong></div>)}<p className={styles.smallEmpty}>{data.methodology.conversion}</p></div><Trend points={data.trend} methodology={data.methodology.trend} /></article>
      </div></details>
    </> : null}
    {editor ? <DealEditor key={editor.deal?.id ?? `new:${editor.account?.id ?? ""}`} initialDeal={editor.deal} account={editor.account} offers={offerOptions} opportunities={data?.filterOptions.opportunities ?? []} onClose={() => { setEditor(null); setRefresh(value => value + 1); }} onSaved={changed} /> : null}
  </section>;
}
