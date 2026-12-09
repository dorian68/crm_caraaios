"use client";

import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  BookOpenCheck,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Download,
  Eye,
  Layers3,
  Lightbulb,
  List,
  LoaderCircle,
  Scale,
  X
} from "lucide-react";
import {
  PUBLIC_FINANCE_CATEGORY_LABELS,
  PUBLIC_FINANCE_FIELDS,
  PUBLIC_FINANCE_MEASURES,
  type PublicFinanceDimension,
  type PublicFinanceMeasure,
  type PublicFinanceRawRow,
  type PublicFinanceRowLabels
} from "@/lib/public-finance-definitions";
import type { PublicFinanceCodeExplanation } from "@/lib/public-finance-nomenclature";
import styles from "./public-finance-dashboard.module.css";

export type PublicFinanceFilters = Partial<Record<PublicFinanceDimension | "q" | "commune", string>>;

export type DrillthroughSelection = {
  id: string;
  title: string;
  subtitle: string;
  origin: "indicateur" | "classement" | "matrice";
  filters: PublicFinanceFilters;
  metric: PublicFinanceMeasure;
  total: number;
  rowCount: number;
  budgetCount?: number;
  sirenCount?: number;
  target:
    | { kind: "selection" }
    | { kind: "group"; groupBy: string; value: string }
    | { kind: "matrix"; accountClass: string; functionFamily: string };
  context: Array<{ label: string; value: string }>;
};

type DrillthroughResponse = {
  items: PublicFinanceRawRow[];
  labels: PublicFinanceRowLabels[];
  explanations: Array<{ account: PublicFinanceCodeExplanation; function: PublicFinanceCodeExplanation }>;
  nextCursor: number | null;
  hasMore: boolean;
};

const numberFormat = new Intl.NumberFormat("fr-FR");
const currencyCompact = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", notation: "compact", maximumFractionDigits: 1 });
const currencyExact = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function money(value: number | null | undefined, compact = true) {
  return (compact ? currencyCompact : currencyExact).format(value ?? 0);
}

function queryString(filters: PublicFinanceFilters, selection: DrillthroughSelection, cursor?: number | null, limit = 20) {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value?.trim()) parameters.set(key, value.trim());
  parameters.set("metric", selection.metric);
  parameters.set("groupBy", "categ");
  parameters.set("limit", String(limit));
  if (cursor !== undefined && cursor !== null) parameters.set("cursor", String(cursor));
  if (selection.target.kind === "group") {
    parameters.set("drill", "group");
    parameters.set("drillBy", selection.target.groupBy);
    parameters.set("drillValue", selection.target.value);
  } else if (selection.target.kind === "matrix") {
    parameters.set("drill", "matrix");
    parameters.set("drillAccount", selection.target.accountClass);
    parameters.set("drillFunction", selection.target.functionFamily);
  } else {
    parameters.set("drill", "selection");
  }
  return parameters.toString();
}

function useDialogBehavior(
  open: boolean,
  onClose: () => void,
  dialogRef: RefObject<HTMLElement | null>,
  initialFocusRef: RefObject<HTMLElement | null>
) {
  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const animationFrame = window.requestAnimationFrame(() => initialFocusRef.current?.focus());

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')]
        .filter((element) => !element.hasAttribute("hidden") && element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(animationFrame);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [dialogRef, initialFocusRef, onClose, open]);
}

export function InfoHint({ label, children }: { label: string; children: string }) {
  const tooltipId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number }>({ left: 12, top: 12 });

  function show() {
    if (!buttonRef.current) return;
    const bounds = buttonRef.current.getBoundingClientRect();
    const width = Math.min(290, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, bounds.left + bounds.width / 2 - width / 2));
    if (bounds.bottom + 130 < window.innerHeight) setPosition({ left, top: bounds.bottom + 8 });
    else setPosition({ left, bottom: window.innerHeight - bounds.top + 8 });
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  return <span className={styles.infoHint}>
    <button ref={buttonRef} type="button" aria-label={`Aide : ${label}`} aria-describedby={open ? tooltipId : undefined} onMouseEnter={show} onMouseLeave={() => setOpen(false)} onFocus={show} onBlur={() => setOpen(false)}><Lightbulb aria-hidden="true" /></button>
    {open ? createPortal(<span id={tooltipId} role="tooltip" className={styles.floatingInfoTooltip} style={position}><strong>{label}</strong><span>{children}</span></span>, document.body) : null}
  </span>;
}

export function DataPointButton({
  className,
  ariaLabel,
  pressed,
  disabled,
  onClick,
  children,
  tooltip
}: {
  className?: string;
  ariaLabel: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
  tooltip: { value: string; label: string; detail: string };
}) {
  const tooltipId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number }>({ left: 16, top: 16 });

  function cancelClose() {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }

  function show() {
    if (disabled || !buttonRef.current) return;
    cancelClose();
    const bounds = buttonRef.current.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, bounds.left + bounds.width / 2 - width / 2));
    if (bounds.bottom + 150 < window.innerHeight) setPosition({ left, top: bounds.bottom + 9 });
    else setPosition({ left, bottom: window.innerHeight - bounds.top + 9 });
    setOpen(true);
  }

  function scheduleClose() {
    cancelClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), 160);
  }

  useEffect(() => {
    if (!open) return;
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [open]);

  useEffect(() => () => cancelClose(), []);

  return <>
    <button
      ref={buttonRef}
      type="button"
      className={className}
      aria-label={ariaLabel}
      aria-describedby={open ? tooltipId : undefined}
      aria-haspopup="dialog"
      aria-pressed={pressed}
      disabled={disabled}
      onMouseEnter={show}
      onMouseLeave={scheduleClose}
      onFocus={show}
      onBlur={scheduleClose}
      onClick={onClick}
    >{children}</button>
    {open ? createPortal(<span
      id={tooltipId}
      role="tooltip"
      className={styles.floatingDataTooltip}
      style={position}
      onMouseEnter={cancelClose}
      onMouseLeave={scheduleClose}
    ><strong>{tooltip.value}</strong><span>{tooltip.label}</span><small>{tooltip.detail}</small></span>, document.body) : null}
  </>;
}

export function HelpDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialogBehavior(open, onClose, dialogRef, closeRef);
  if (!open) return null;

  return createPortal(<div className={styles.overlay} role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={dialogRef} className={`${styles.sideDrawer} ${styles.helpDrawer}`} role="dialog" aria-modal="true" aria-labelledby="help-drawer-title">
      <header className={styles.drawerHeader}>
        <div><span className={styles.drawerEyebrow}>Aide à la lecture</span><h2 id="help-drawer-title">Comprendre ce rapport sans être comptable</h2><p>Les notions indispensables, puis les gestes qui permettent de passer du résumé à la preuve.</p></div>
        <button ref={closeRef} type="button" className={styles.drawerClose} aria-label="Fermer l’aide" onClick={onClose}><X /></button>
      </header>

      <div className={styles.drawerBody}>
        <section className={styles.startGuide} aria-labelledby="start-guide-title">
          <div className={styles.drawerSectionTitle}><Lightbulb /><div><h3 id="start-guide-title">Commencez en trois étapes</h3><p>Une lecture utile ne demande pas d’ouvrir les 30 colonnes.</p></div></div>
          <ol>
            <li><span>1</span><div><strong>Choisissez un périmètre</strong><p>Une région, une commune ou un organisme. Sans filtre, vous comparez toute la France.</p></div></li>
            <li><span>2</span><div><strong>Choisissez ce que vous mesurez</strong><p>L’indicateur indique le moment du cycle comptable et la colonne débit ou crédit observée.</p></div></li>
            <li><span>3</span><div><strong>Cliquez sur un résultat</strong><p>Une barre, une cellule ou la tuile d’indicateur ouvre les lignes de balance qui composent ce total.</p></div></li>
          </ol>
        </section>

        <section className={styles.helpCards} aria-label="Notions essentielles">
          <article><Scale /><div><strong>Débit et crédit</strong><p>Ce sont les deux colonnes de la comptabilité en partie double. Elles ne signifient pas automatiquement « dépense » et « recette » : leur sens dépend du compte.</p></div></article>
          <article><Layers3 /><div><strong>Nature et fonction</strong><p>La nature dit quel type de compte est mouvementé. La fonction indique la politique publique concernée lorsqu’elle est renseignée.</p></div></article>
          <article><BookOpenCheck /><div><strong>Une ligne de balance</strong><p>Elle agrège des mouvements pour un budget, un compte et parfois une fonction. Ce n’est ni une facture ni une opération individuelle.</p></div></article>
          <article><List /><div><strong>Budget et organisme</strong><p>Un organisme public peut gérer plusieurs budgets : un budget principal et un ou plusieurs budgets annexes.</p></div></article>
          <article><BookOpenCheck /><div><strong>Les codes sont traduits selon leur référentiel</strong><p>Un même numéro peut changer de sens entre M14, M52 et M57. Le rapport associe donc toujours le code, la nomenclature et le libellé officiel. Une subdivision locale est signalée et rattachée au parent officiel le plus précis.</p></div></article>
          <article><Layers3 /><div><strong>Le préfixe technique 9</strong><p>Quand un budget est voté par fonction, le code publié commence par 9. Ce 9 est retiré pour retrouver la politique publique ; le code source reste affiché pour l’audit.</p></div></article>
        </section>

        <section className={styles.interactionGuide} aria-labelledby="interaction-guide-title">
          <div className={styles.drawerSectionTitle}><Eye /><div><h3 id="interaction-guide-title">Comment interagir</h3><p>Les mêmes gestes fonctionnent au clavier.</p></div></div>
          <dl>
            <div><dt>Survoler ou placer le focus</dt><dd>Affiche le montant exact et le contexte disponible sans quitter la vue.</dd></div>
            <div><dt>Cliquer ou appuyer sur Entrée</dt><dd>Ouvre le panneau de drill-through avec les lignes qui composent le résultat.</dd></div>
            <div><dt>Déplier une ligne</dt><dd>Montre ses informations utiles, puis les 30 champs DGFiP si vous avez besoin d’auditer la source.</dd></div>
            <div><dt>Échap</dt><dd>Ferme ce panneau et replace le focus sur l’élément qui l’a ouvert.</dd></div>
          </dl>
        </section>

        <aside className={styles.cautionNote}><CircleAlert /><p><strong>À ne pas confondre :</strong> ce rapport décrit les balances comptables publiées. Il ne calcule ni la santé financière, ni l’endettement par habitant, ni un excédent budgétaire à partir d’un seul total débit/crédit.</p></aside>
      </div>
    </section>
  </div>, document.body);
}

function sourceValue(row: PublicFinanceRawRow, fieldKey: string) {
  const value = row[fieldKey as keyof PublicFinanceRawRow];
  if (value === null || value === "") return "Non renseigné";
  if (fieldKey === "categ" && typeof value === "string") return PUBLIC_FINANCE_CATEGORY_LABELS[value] ?? value;
  if (PUBLIC_FINANCE_MEASURES.some(({ key }) => key === fieldKey) && typeof value === "number") return money(value, false);
  return String(value);
}

function amountMeaning(row: PublicFinanceRawRow, metric: PublicFinanceMeasure) {
  const accountClass = String(row.compte ?? "").slice(0, 1);
  const side = metric.endsWith("deb") || metric === "sd" ? "débit" : "crédit";
  const timing = metric === "bedeb" || metric === "becre"
    ? "reporté à l’ouverture de l’exercice"
    : metric === "sd" || metric === "sc"
      ? "constaté à la clôture de l’exercice"
      : metric.startsWith("oob")
        ? "enregistré comme écriture d’ordre, sans encaissement ou décaissement direct"
        : metric.startsWith("onb")
          ? "enregistré hors exécution budgétaire"
          : "enregistré pendant l’exécution du budget";
  let interpretation = "Le débit ou le crédit ne suffit pas, à lui seul, à conclure qu’il s’agit d’une dépense ou d’une recette.";
  if (accountClass === "6" && side === "débit") interpretation = "Sur un compte de classe 6, un débit correspond généralement à une charge ou une dépense, sous réserve des régularisations et écritures d’ordre.";
  if (accountClass === "7" && side === "crédit") interpretation = "Sur un compte de classe 7, un crédit correspond généralement à un produit ou une recette, sous réserve des régularisations et écritures d’ordre.";
  if (accountClass === "2" && side === "débit") interpretation = "Sur un compte de classe 2, un débit traduit généralement l’entrée ou l’augmentation d’un investissement ou d’un élément de patrimoine.";
  return `Ce montant est inscrit au ${side} et ${timing}. ${interpretation}`;
}

function DrillLine({ row, labels, explanations, metric }: {
  row: PublicFinanceRawRow;
  labels: PublicFinanceRowLabels;
  explanations: { account: PublicFinanceCodeExplanation; function: PublicFinanceCodeExplanation };
  metric: PublicFinanceMeasure;
}) {
  const location = labels.insee ?? labels.ndept ?? "Territoire non renseigné";
  const metricLabel = PUBLIC_FINANCE_MEASURES.find(({ key }) => key === metric)?.shortLabel ?? metric;
  return <details className={styles.drillLine}>
    <summary>
      <span><strong>{String(row.lbudg ?? "Budget sans libellé")}</strong><small>{location} · {explanations.account.label} · compte {String(row.compte ?? "non renseigné")}</small></span>
      <span><b>{money(typeof row[metric] === "number" ? row[metric] as number : 0, false)}</b><small>{metricLabel}</small></span>
      <ChevronRight aria-hidden="true" />
    </summary>
    <div className={styles.drillLineBody}>
      <div className={styles.drillEssentials}>
        <div><span>Organisme / budget</span><strong>{String(row.lbudg ?? "Non renseigné")}</strong><small>SIREN {String(row.siren ?? "non renseigné")}</small></div>
        <div><span>Territoire</span><strong>{location}</strong><small>{labels.ndept ?? "Département non renseigné"}</small></div>
        <div><span>Nature - ce qui est comptabilisé</span><strong>{explanations.account.label}</strong><small>Compte {String(row.compte ?? "non renseigné")} · {String(row.nomen ?? "référentiel inconnu")}{explanations.account.match === "parent" ? " · subdivision locale" : ""}</small>{explanations.account.path.length > 1 ? <p>{explanations.account.path.join(" › ")}</p> : null}</div>
        <div><span>Fonction - à quoi cela sert</span><strong>{explanations.function.label}</strong><small>{row.fonction ? `Code publié ${String(row.fonction)}` : "Aucun code publié"}{explanations.function.normalizedCode !== explanations.function.code ? ` · code métier ${explanations.function.normalizedCode}` : ""}</small>{explanations.function.note ? <p>{explanations.function.note}</p> : explanations.function.path.length > 1 ? <p>{explanations.function.path.join(" › ")}</p> : null}</div>
      </div>
      <div className={styles.accountingNarrative}><Lightbulb aria-hidden="true" /><p><strong>Comment lire ce montant ?</strong> {amountMeaning(row, metric)}</p></div>
      <details className={styles.sourceRecord}>
        <summary><BookOpenCheck /> Voir les 30 champs de cette ligne</summary>
        <div>{PUBLIC_FINANCE_FIELDS.map((field) => <article key={field.key}><span>{field.label}<code>{field.key.toUpperCase()}</code></span><strong>{sourceValue(row, field.key)}</strong>{labels[field.key as PublicFinanceDimension] ? <small>{labels[field.key as PublicFinanceDimension]}</small> : null}</article>)}</div>
      </details>
    </div>
  </details>;
}

export function DrillthroughDrawer({
  selection,
  onClose,
  onOpenDetails
}: {
  selection: DrillthroughSelection | null;
  onClose: () => void;
  onOpenDetails: (filters: PublicFinanceFilters) => void;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [items, setItems] = useState<PublicFinanceRawRow[]>([]);
  const [labels, setLabels] = useState<PublicFinanceRowLabels[]>([]);
  const [explanations, setExplanations] = useState<Array<{ account: PublicFinanceCodeExplanation; function: PublicFinanceCodeExplanation }>>([]);
  const [cursor, setCursor] = useState<number | null | undefined>(undefined);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [state, setState] = useState<{ query: string; error: string } | null>(null);
  const pageSize = 20;
  const requestQuery = useMemo(() => selection ? queryString(selection.filters, selection, cursor, pageSize) : "", [cursor, selection]);
  const loading = Boolean(selection) && state?.query !== requestQuery;
  const error = state?.query === requestQuery ? state.error : "";
  useDialogBehavior(Boolean(selection), onClose, dialogRef, closeRef);

  useEffect(() => {
    if (!selection || !requestQuery) return;
    const controller = new AbortController();
    fetch(`/api/finances-publiques/drillthrough?${requestQuery}`, { signal: controller.signal })
      .then(async (result) => {
        const body = await result.json() as DrillthroughResponse & { error?: string };
        if (!result.ok) throw new Error(body.error ?? "Détail indisponible.");
        return body;
      })
      .then((body) => {
        setItems((current) => cursor === undefined ? body.items : [...current, ...body.items]);
        setLabels((current) => cursor === undefined ? body.labels : [...current, ...body.labels]);
        setExplanations((current) => cursor === undefined ? body.explanations : [...current, ...body.explanations]);
        setNextCursor(body.nextCursor);
        setHasMore(body.hasMore);
        setState({ query: requestQuery, error: "" });
      })
      .catch((caught) => {
        if (caught instanceof Error && caught.name !== "AbortError") setState({ query: requestQuery, error: caught.message });
      });
    return () => controller.abort();
  }, [cursor, requestQuery, selection]);

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase("fr") === "e" && selection) {
      event.preventDefault();
      window.location.href = `/api/finances-publiques/drillthrough/export?${queryString(selection.filters, selection, undefined, pageSize)}`;
    }
  }

  if (!selection) return null;
  const measure = PUBLIC_FINANCE_MEASURES.find(({ key }) => key === selection.metric);
  const exportUrl = `/api/finances-publiques/drillthrough/export?${queryString(selection.filters, selection, undefined, pageSize)}`;

  return createPortal(<div className={styles.overlay} role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={dialogRef} className={styles.sideDrawer} role="dialog" aria-modal="true" aria-labelledby="drillthrough-title" onKeyDown={handleDialogKeyDown}>
      <header className={styles.drawerHeader}>
        <div><span className={styles.drawerEyebrow}>Détail du résultat · {selection.origin}</span><h2 id="drillthrough-title">{selection.title}</h2><p>{selection.subtitle}</p></div>
        <button ref={closeRef} type="button" className={styles.drawerClose} aria-label="Fermer le détail" onClick={onClose}><X /></button>
      </header>

      <div className={styles.drawerBody}>
        <div className={styles.drillContext} aria-label="Contexte du détail">
          {selection.context.map((item) => <span key={`${item.label}-${item.value}`}><small>{item.label}</small><strong>{item.value}</strong></span>)}
        </div>

        {loading && !items.length ? <div className={styles.drillLoading} role="status" aria-live="polite"><LoaderCircle className={styles.spin} /><strong>Recherche des lignes sous-jacentes…</strong><span>Le panneau utilise une requête dédiée pour ne pas recalculer le rapport entier.</span></div> : null}
        {error ? <div className={styles.error} role="alert"><CircleAlert /><div><strong>Impossible d’ouvrir le détail</strong><p>{error}</p></div></div> : null}

        {items.length || (!loading && !error) ? <>
          <section className={styles.drillSummary} aria-label="Résumé du détail">
            <article><span>{measure?.shortLabel ?? selection.metric}</span><strong>{money(selection.total, false)}</strong><small>Total exact du visuel sélectionné</small></article>
            <article><span>Lignes de balance</span><strong>{numberFormat.format(selection.rowCount)}</strong><small>Ce ne sont pas nécessairement des factures individuelles</small></article>
            <article><span>Budgets concernés</span><strong>{selection.budgetCount === undefined ? "—" : numberFormat.format(selection.budgetCount)}</strong><small>{selection.sirenCount !== undefined ? `${numberFormat.format(selection.sirenCount)} organismes identifiés` : selection.budgetCount === undefined ? "Disponible après isolation dans le rapport" : "Budgets distincts dans l’agrégat"}</small></article>
          </section>

          <div className={styles.drillExplainer}><CheckCircle2 /><p><strong>Aperçu des lignes sources.</strong> Chaque bloc ci-dessous entre dans l’agrégat. Dépliez-le pour comprendre son compte, son territoire et ses 30 champs officiels ; l’export reprend le périmètre complet.</p></div>

          <section className={styles.drillRows} aria-labelledby="drill-rows-title">
            <div className={styles.drillRowsHeading}><div><span className={styles.drawerEyebrow}>Lignes sous-jacentes</span><h3 id="drill-rows-title">{numberFormat.format(selection.rowCount)} lignes composent ce résultat</h3></div><span>{numberFormat.format(items.length)} affichées</span></div>
            {items.map((row, index) => <DrillLine key={`${index}-${row.ident ?? "row"}-${row.compte ?? "null"}`} row={row} labels={labels[index] ?? {}} explanations={explanations[index] ?? { account: { code: String(row.compte ?? ""), normalizedCode: String(row.compte ?? ""), label: `Compte ${String(row.compte ?? "non renseigné")}`, path: [], match: "unmapped" }, function: { code: String(row.fonction ?? ""), normalizedCode: String(row.fonction ?? ""), label: row.fonction ? `Fonction ${String(row.fonction)}` : "Non ventilée", path: [], match: "unmapped" } }} metric={selection.metric} />)}
            <div className={styles.drawerPagination}>
              <span>{numberFormat.format(items.length)} sur {numberFormat.format(selection.rowCount)} lignes chargées</span>
              {hasMore ? <button type="button" disabled={loading || nextCursor === null} onClick={() => setCursor(nextCursor)}>{loading ? <LoaderCircle className={styles.spin} /> : null} Charger 20 lignes supplémentaires</button> : <strong>Toutes les lignes sont chargées</strong>}
            </div>
          </section>
        </> : null}
      </div>

      <footer className={styles.drawerFooter}>
        <a href={exportUrl}><Download /> Exporter toutes ces lignes</a>
        <button type="button" onClick={() => onOpenDetails(selection.filters)}><List /> Ouvrir dans « Données détaillées »</button>
      </footer>
    </section>
  </div>, document.body);
}
