"use client";

import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { Activity, BriefcaseBusiness, CircleAlert, Clock3, LoaderCircle, Mail, Maximize2, MessageSquareText, Phone, Plus, RefreshCw, Users, X } from "lucide-react";
import type {
  ProspectActivity,
  ProspectActivityDetailType,
  ProspectActivityDirection,
  ProspectActivityPage,
  ProspectActivityType,
  TrackedProspect
} from "@/lib/prospect-factory-crm-contract";
import { ACCOUNT_STATUS_LABELS, ACTIVITY_OUTCOME_LABELS } from "@/lib/crm-presentation";
import styles from "./prospect-activity-panel.module.css";

type Props = {
  prospect: TrackedProspect;
  width: number;
  onResize: (width: number) => void;
  modalOpen: boolean;
  onClose: () => void;
  onOpenRecord: () => void;
  onAddActivity: () => void;
};

function widthBounds(panel: HTMLElement) {
  const compact = window.matchMedia("(max-width: 900px)").matches;
  const maximum = Math.min(720, compact ? window.innerWidth - 48 : (panel.parentElement?.clientWidth ?? window.innerWidth) - 378);
  return { minimum: Math.min(compact ? 280 : 320, maximum), maximum };
}

const typeLabels: Record<ProspectActivityType, string> = {
  note: "Note", call: "Appel", email: "E-mail", meeting: "Rendez-vous",
  status_change: "Changement d’étape", enrichment: "Enrichissement"
};
const detailLabels: Record<ProspectActivityDetailType | "strategy" | "strategy_target", string> = {
  email: "E-mail", call: "Appel", linkedin_connection: "Ajout LinkedIn",
  linkedin_message: "Message LinkedIn", meeting: "Rendez-vous", follow_up: "Relance",
  note: "Note", proposal: "Proposition", other: "Autre", strategy: "Stratégie", strategy_target: "Ciblage stratégique"
};
const directionLabels: Record<ProspectActivityDirection, string> = {
  inbound: "Entrant", outbound: "Sortant", internal: "Interne"
};
const outcomeLabels = ACTIVITY_OUTCOME_LABELS;
const statusLabels = ACCOUNT_STATUS_LABELS;
const dateTime = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris"
});

function formattedDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Date non renseignée" : dateTime.format(date);
}

function ActivityIcon({ activity }: { activity: ProspectActivity }) {
  if (activity.detailType === "linkedin_connection" || activity.detailType === "linkedin_message") return <Users size={16} />;
  if (activity.type === "email") return <Mail size={16} />;
  if (activity.type === "call") return <Phone size={16} />;
  if (activity.type === "meeting") return <Clock3 size={16} />;
  if (activity.type === "status_change") return <BriefcaseBusiness size={16} />;
  return <MessageSquareText size={16} />;
}

async function readActivities(prospectId: string, cursor: string | null, signal: AbortSignal): Promise<ProspectActivityPage> {
  const parameters = new URLSearchParams({ limit: "50" });
  if (cursor) parameters.set("cursor", cursor);
  const response = await fetch(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/activities?${parameters}`, {
    signal, cache: "no-store"
  });
  const payload = await response.json().catch(() => null) as (ProspectActivityPage & { error?: string }) | null;
  if (!response.ok || !Array.isArray(payload?.activities)) {
    throw new Error(payload?.error || "L’historique n’a pas pu être chargé.");
  }
  return { activities: payload.activities, nextCursor: payload.nextCursor ?? null };
}

export function ProspectActivityPanel({ prospect, width, onResize, modalOpen, onClose, onOpenRecord, onAddActivity }: Props) {
  const [activities, setActivities] = useState<ProspectActivity[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const resizeSessionRef = useRef<{ pointerId: number; startX: number; startWidth: number; restore: () => void } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [dimensions, setDimensions] = useState({ minimum: 320, maximum: 720, current: width });
  const name = prospect.snapshot.commercialName || prospect.snapshot.companyName;

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const measure = () => {
      const bounds = widthBounds(panel);
      const current = Math.round(panel.getBoundingClientRect().width);
      setDimensions((previous) => previous.minimum === bounds.minimum && previous.maximum === bounds.maximum && previous.current === current
        ? previous : { ...bounds, current });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    if (panel.parentElement) observer.observe(panel.parentElement);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      resizeSessionRef.current?.restore();
    };
  }, []);

  function changeWidth(next: number) {
    if (!panelRef.current) return;
    const { minimum, maximum } = widthBounds(panelRef.current);
    onResize(Math.round(Math.max(minimum, Math.min(maximum, next))));
  }

  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !panelRef.current) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const { cursor, userSelect } = document.body.style;
    resizeSessionRef.current = {
      pointerId: event.pointerId, startX: event.clientX, startWidth: panelRef.current.getBoundingClientRect().width,
      restore: () => { document.body.style.cursor = cursor; document.body.style.userSelect = userSelect; }
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    setResizing(true);
  }

  function finishResize(event: ReactPointerEvent<HTMLDivElement>) {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    session.restore();
    resizeSessionRef.current = null;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function resizeWithKeyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    changeWidth(event.key === "Home" ? dimensions.minimum : event.key === "End" ? dimensions.maximum
      : dimensions.current + (event.key === "ArrowLeft" ? 20 : -20));
  }

  useEffect(() => {
    const controller = new AbortController();
    requestRef.current = controller;
    void readActivities(prospect.id, null, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setActivities(page.activities);
        setNextCursor(page.nextCursor);
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Chargement de l’historique impossible.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => requestRef.current?.abort();
  }, [prospect.id]);

  useEffect(() => {
    if (modalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [modalOpen, onClose]);

  async function loadPage(cursor: string | null, replace: boolean) {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const page = await readActivities(prospect.id, cursor, controller.signal);
      if (controller.signal.aborted) return;
      setActivities((current) => {
        if (replace) return page.activities;
        const existing = new Set(current.map((item) => item.id));
        return [...current, ...page.activities.filter((item) => !existing.has(item.id))];
      });
      setNextCursor(page.nextCursor);
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Chargement de l’historique impossible.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <aside id="tracking-activity-panel" ref={panelRef} className={styles.panel} aria-label={`Activité de ${name}`} aria-busy={loading}>
    <div className={`${styles.resizeHandle} ${resizing ? styles.resizing : ""}`} role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Largeur du panneau d’activité" aria-controls="tracking-activity-panel" aria-valuemin={dimensions.minimum} aria-valuemax={dimensions.maximum} aria-valuenow={dimensions.current} aria-valuetext={`${dimensions.current} pixels`} title="Glisser pour ajuster la largeur · Flèches gauche/droite" onPointerDown={startResize} onPointerMove={(event) => {
      const session = resizeSessionRef.current;
      if (session?.pointerId === event.pointerId) changeWidth(session.startWidth + session.startX - event.clientX);
    }} onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize} onKeyDown={resizeWithKeyboard} />
    <header className={styles.header}>
      <div><span><Activity size={15} aria-hidden="true" /> Historique d’activité</span><h2>{name}</h2><p>Du plus récent au plus ancien · Europe/Paris</p></div>
      <div className={styles.headerActions}>
        <button type="button" className={`${styles.iconButton} ${styles.addActivity}`} onClick={onAddActivity} aria-label="Ajouter une activité" title="Ajouter une activité"><Plus size={18} aria-hidden="true" /></button>
        <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Fermer le panneau d’activité"><X size={18} /></button>
      </div>
    </header>
    <div className={styles.actions}>
      <button type="button" className={styles.openRecord} onClick={onOpenRecord}><Maximize2 size={15} aria-hidden="true" /> Ouvrir la fiche complète</button>
      <button type="button" className={styles.iconButton} onClick={() => void loadPage(null, true)} disabled={loading} aria-label="Actualiser l’historique"><RefreshCw size={16} /></button>
    </div>
    <div className={styles.content}>
      {error ? <div className={styles.error} role="alert"><CircleAlert size={17} aria-hidden="true" /><div><p>{error}</p><button type="button" onClick={() => void loadPage(nextCursor, !activities.length)} disabled={loading}>Réessayer</button></div></div> : null}
      {!loading && !error && !activities.length ? <div className={styles.empty}><Clock3 size={26} aria-hidden="true" /><h3>Aucune activité enregistrée</h3><p>Ouvrez la fiche complète pour consigner un échange ou une note.</p></div> : null}
      {activities.length ? <ol className={styles.timeline} aria-label="Activités du prospect">{activities.map((item) => {
        const contact = prospect.contacts.find((entry) => entry.id === item.contactId);
        return <li key={item.id}>
          <span className={styles.timelineIcon} aria-hidden="true"><ActivityIcon activity={item} /></span>
          <article>
            <div className={styles.activityHeading}><strong>{item.detailType ? detailLabels[item.detailType] ?? typeLabels[item.type] : typeLabels[item.type]}</strong><time dateTime={item.occurredAt}>{formattedDate(item.occurredAt)}</time></div>
            {contact || item.direction || item.outcome ? <div className={styles.badges}>{contact ? <span>{contact.name}</span> : null}{item.direction ? <span>{directionLabels[item.direction]}</span> : null}{item.outcome ? <span>{outcomeLabels[item.outcome]}</span> : null}</div> : null}
            {item.subject ? <h3>{item.subject}</h3> : null}
            {item.body ? <p className={styles.body}>{item.body}</p> : null}
            {item.statusAfter ? <p className={styles.statusChange}>Étape : {item.statusBefore ? `${statusLabels[item.statusBefore]} → ` : ""}{statusLabels[item.statusAfter]}</p> : null}
            {item.nextActionLabel || item.nextActionAt ? <p className={styles.nextAction}><Clock3 size={14} aria-hidden="true" /><span>{item.nextActionLabel || "Prochaine action"}{item.nextActionAt ? ` · ${formattedDate(item.nextActionAt)}` : ""}</span></p> : null}
            <small className={styles.recordedAt}>Enregistré le {formattedDate(item.recordedAt || item.createdAt)}{item.source === "import" ? " · Import" : item.source === "automation" ? " · Automatisation" : ""}</small>
          </article>
        </li>;
      })}</ol> : null}
      {loading ? <p className={styles.loading} role="status"><LoaderCircle size={17} className={styles.spin} aria-hidden="true" /> Chargement de l’historique…</p> : null}
      {nextCursor && !error ? <button type="button" className={styles.loadMore} onClick={() => void loadPage(nextCursor, false)} disabled={loading}>Afficher les activités précédentes</button> : null}
    </div>
    <footer className={styles.footer}>{activities.length ? `${activities.length} activité${activities.length > 1 ? "s" : ""} affichée${activities.length > 1 ? "s" : ""}${nextCursor ? " · Historique antérieur disponible" : " · Historique complet"}` : "Échanges, notes et suivi du compte"}</footer>
  </aside>;
}
