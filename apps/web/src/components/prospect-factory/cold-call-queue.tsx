"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Clock3, ListChecks, LoaderCircle, Phone, Play, Plus, RefreshCw, Search } from "lucide-react";
import type { CallQueueEntry } from "@/lib/cold-call-queue-contract";
import type { ProspectListResult, TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import styles from "./cold-call-queue.module.css";

type QueueCounts = Record<CallQueueEntry["status"], number>;
type QueueResponse = { entries: CallQueueEntry[]; counts: QueueCounts; entry?: CallQueueEntry; session?: { id: string } };
type QueueAction = "move_up" | "move_down" | "skip" | "restore" | "launch" | "prioritize";
type QueueProps = { compact?: boolean; onOpenSession?: (id: string) => void | Promise<void>; beforeLaunch?: () => Promise<void>; activeSessionId?: string; prospectId?: string; contactId?: string };
const queueEndpoint = "/api/prospect-factory/calls/queue";
const statusLabels: Record<CallQueueEntry["status"], string> = { waiting: "En attente", in_progress: "Préparation ouverte", done: "Terminé", skipped: "Passé" };
const priorityLabels = { high: "Haute", normal: "Normale", low: "Basse" };
const emptyCounts: QueueCounts = { waiting: 0, in_progress: 0, done: 0, skipped: 0 };

async function request<T>(url: string, body?: unknown, method = body === undefined ? "GET" : "POST", signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { method, cache: "no-store", credentials: "same-origin", signal: signal ?? AbortSignal.timeout(20_000), ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || "La file d’appels n’a pas pu être chargée. Réessayez.");
  return result as T;
}

/** A persistent, explicit worklist. Opening a queue entry never dials or records. */
export function ColdCallQueue({ compact = false, onOpenSession, beforeLaunch, activeSessionId, prospectId, contactId }: QueueProps) {
  const [entries, setEntries] = useState<CallQueueEntry[]>([]);
  const [counts, setCounts] = useState<QueueCounts>(emptyCounts);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState<"all" | CallQueueEntry["status"]>("all");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [phoneOnly, setPhoneOnly] = useState(false);
  const [addPriority, setAddPriority] = useState<"crm" | "high" | "normal" | "low">("crm");
  const [results, setResults] = useState<ProspectListResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [showSearch, setShowSearch] = useState(!compact);
  const mounted = useRef(true);
  const mutation = useRef(false);
  const requestVersion = useRef(0);
  const searchVersion = useRef(0);
  const addRequestIds = useRef(new Map<string, string>());

  const apply = useCallback((data: QueueResponse) => {
    if (!mounted.current) return;
    setEntries(data.entries); setCounts(data.counts); setLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    if (mutation.current) return;
    const version = ++requestVersion.current;
    try {
      const data = await request<QueueResponse>(queueEndpoint);
      if (version === requestVersion.current) apply(data);
    } catch (caught) {
      if (mounted.current && version === requestVersion.current) { setError(caught instanceof Error ? caught.message : "Actualisation impossible."); setLoading(false); }
    }
  }, [apply]);

  useEffect(() => {
    mounted.current = true;
    const timer = setTimeout(() => void refresh(), 0);
    const interval = setInterval(() => void refresh(), 15_000);
    const update = () => void refresh();
    window.addEventListener("focus", update);
    window.addEventListener("caraaios-call-queue-updated", update);
    return () => { mounted.current = false; clearTimeout(timer); clearInterval(interval); window.removeEventListener("focus", update); window.removeEventListener("caraaios-call-queue-updated", update); };
  }, [refresh, activeSessionId]);

  useEffect(() => {
    if (!showSearch) return;
    const controller = new AbortController();
    const version = ++searchVersion.current;
    const timer = setTimeout(() => {
      setSearching(true); setSearchError("");
      const params = new URLSearchParams({ limit: "12", offset: String(offset) });
      if (query.trim()) params.set("query", query.trim());
      if (phoneOnly) params.set("contact", "phone");
      void request<ProspectListResult>(`/api/prospect-factory/crm/prospects?${params}`, undefined, "GET", controller.signal).then(data => {
        if (!controller.signal.aborted && searchVersion.current === version) setResults(data);
      }).catch(caught => {
        if (!controller.signal.aborted && searchVersion.current === version) setSearchError(caught instanceof Error ? caught.message : "Recherche impossible.");
      }).finally(() => { if (!controller.signal.aborted && searchVersion.current === version) setSearching(false); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [showSearch, query, offset, phoneOnly]);

  const open = async (sessionId: string) => {
    if (onOpenSession) await onOpenSession(sessionId);
    else window.location.assign(`/prospects/appels?sessionId=${encodeURIComponent(sessionId)}`);
  };

  const change = async (work: () => Promise<QueueResponse>, message: string, launch = false) => {
    if (mutation.current) return;
    mutation.current = true; requestVersion.current++; setBusy(true); setError(""); setNotice("");
    try {
      if (launch) await beforeLaunch?.();
      const data = await work();
      apply(data);
      if (mounted.current) setNotice(message);
      if (launch && data.session?.id) await open(data.session.id);
      else if (launch && data.entry?.sessionId) await open(data.entry.sessionId);
    } catch (caught) {
      if (mounted.current) setError(caught instanceof Error ? caught.message : "Cette action n’a pas abouti.");
    } finally { mutation.current = false; if (mounted.current) { setBusy(false); void refresh(); } }
  };

  const act = (entry: CallQueueEntry, action: QueueAction) => change(
    () => request<QueueResponse>(`${queueEndpoint}/${encodeURIComponent(entry.id)}`, { expectedRevision: entry.revision, action }, "PATCH"),
    action === "skip" ? "Contact passé. Vous pourrez le remettre en attente." : action === "restore" ? "Contact remis en attente." : action === "launch" ? "Préparation d’appel ouverte." : "Ordre de la file sauvegardé.",
    action === "launch",
  );

  const add = (id: string, personId: string, priority?: "high" | "normal" | "low") => {
    const key = `${id}:${personId}`;
    if (!addRequestIds.current.has(key)) addRequestIds.current.set(key, crypto.randomUUID());
    return change(async () => {
      const data = await request<QueueResponse>(queueEndpoint, { prospectId: id, contactId: personId, requestId: addRequestIds.current.get(key), ...(priority ? { priority } : {}) });
      addRequestIds.current.delete(key);
      return data;
    }, "Contact ajouté à la file d’appels.");
  };

  const shown = entries.filter(entry => filter === "all" || entry.status === filter);
  const pending = entries.filter(entry => entry.status === "waiting" || entry.status === "in_progress");
  const waiting = entries.filter(entry => entry.status === "waiting");
  const current = entries.find(entry => entry.sessionId === activeSessionId);
  const currentQueued = entries.some(entry => entry.prospectId === prospectId && entry.contactId === contactId && (entry.status === "waiting" || entry.status === "in_progress"));
  const resume = entries.find(entry => entry.status === "in_progress" && !entry.blocked);

  const sourceContact = (prospect: TrackedProspect) => <div className={styles.sourceAccount} key={prospect.id}>
    <div className={styles.sourceHeading}><strong>{prospect.snapshot.commercialName || prospect.snapshot.companyName}</strong><span>{prospect.snapshot.city || prospect.snapshot.country}</span></div>
    {prospect.contacts.length ? prospect.contacts.filter(contact => !phoneOnly || Boolean(contact.phone)).map(contact => {
      const queued = entries.some(entry => entry.prospectId === prospect.id && entry.contactId === contact.id && (entry.status === "waiting" || entry.status === "in_progress"));
      return <div className={styles.sourceContact} key={contact.id}><div><b>{contact.name}</b><span>{contact.verifiedTitle || contact.inputTitle || "Fonction à vérifier"}</span><span>{contact.phone || "Téléphone à compléter"}</span></div><button type="button" className={styles.iconButton} aria-label={`Ajouter ${contact.name} à la file`} data-testid={`queue-add-contact-${contact.id}`} disabled={busy || queued} onClick={() => void add(prospect.id, contact.id, addPriority === "crm" ? prospect.qualification.priority : addPriority)}>{queued ? <><Check size={14} aria-hidden="true" /> Ajouté</> : <><Plus size={14} aria-hidden="true" /> Ajouter</>}</button></div>;
    }) : <p className={styles.muted}>Aucun contact rattaché. Complétez la fiche dans le CRM.</p>}
  </div>;

  return <section className={`${styles.queue} ${compact ? styles.compact : ""}`} aria-label="File d’appels" data-testid="call-queue" data-compact={compact}>
    <header className={styles.header}><div><div className={styles.eyebrow}><ListChecks size={14} aria-hidden="true" /> Prospection téléphonique</div><h2>File d’appels</h2><p>{compact ? `${counts.waiting} en attente · ${counts.in_progress} préparations ouvertes` : "Contacts du CRM, ordre de passage et préparations d’appels."}</p></div><div className={styles.actions}><button type="button" className={styles.primary} disabled={busy || loading || !pending.some(entry => !entry.blocked)} data-testid="queue-next" onClick={() => void change(() => request<QueueResponse>(`${queueEndpoint}/next`, {}), "Préparation d’appel ouverte.", true)}><Play size={14} aria-hidden="true" />{resume ? "Reprendre la préparation" : "Préparer le prochain appel"}</button><button type="button" className={styles.iconButton} aria-label="Actualiser la file d’appels" disabled={busy} onClick={() => void refresh()}><RefreshCw size={14} aria-hidden="true" /></button></div></header>
    {!compact ? <div className={styles.counts}>{(Object.keys(statusLabels) as CallQueueEntry["status"][]).map(status => <span key={status}><strong>{counts[status]}</strong>{statusLabels[status]}</span>)}</div> : null}
    {error ? <div className={styles.error} role="alert">{error} <a href="/prospects">Ouvrir le CRM</a></div> : null}
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    {prospectId && contactId ? <div className={styles.contextAdd}><button type="button" className={styles.secondary} disabled={busy || currentQueued} onClick={() => void add(prospectId, contactId)}><Plus size={14} aria-hidden="true" />{currentQueued ? "Ce contact est dans la file" : "Ajouter ce contact à la file"}</button></div> : null}
    <div className={styles.layout}>
      <div className={styles.worklist}>
        <nav className={styles.filters} aria-label="Filtrer la file d’appels">{([["all", "Tous"], ["waiting", "En attente"], ["in_progress", "Préparations ouvertes"], ["done", "Terminés"], ["skipped", "Passés"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value} className={filter === value ? styles.selected : ""} onClick={() => setFilter(value)}>{label}</button>)}</nav>
        {loading ? <p className={styles.empty}><LoaderCircle size={17} aria-hidden="true" /> Chargement de la file…</p> : !shown.length ? <div className={styles.empty}><Phone size={22} aria-hidden="true" /><strong>{entries.length ? "Aucun contact dans cet état" : "File d’appels vide"}</strong><p>{entries.length ? "Changez le filtre ou ajoutez un contact à appeler." : "Aucun contact ajouté à la file d’appels."}</p><button type="button" className={styles.secondary} onClick={() => setShowSearch(true)}><Search size={14} aria-hidden="true" /> Choisir des contacts CRM</button></div> : <ol className={styles.entries}>{shown.map(entry => {
          const pendingIndex = waiting.findIndex(item => item.id === entry.id);
          const active = entry.sessionId === activeSessionId;
          return <li key={entry.id} data-testid={`queue-entry-${entry.id}`} data-contact-id={entry.contactId} data-status={entry.status} className={`${styles.entry} ${active ? styles.active : ""}`} aria-current={active ? "step" : undefined}>
            <div className={styles.entryHead}><span className={styles.position}>{entries.findIndex(item => item.id === entry.id) + 1}</span><div className={styles.identity}><strong>{entry.companyName}</strong><b>{entry.contactName}</b><span>{entry.title || "Fonction à vérifier"}</span></div><span className={`${styles.badge} ${entry.status === "done" ? styles.done : entry.status === "in_progress" ? styles.progress : ""}`}>{statusLabels[entry.status]}</span></div>
            <div className={styles.entryMeta}>{entry.phoneNumbers?.length ? entry.phoneNumbers.map(phone=><span key={`${phone.number}:${phone.extension||""}`}><Phone size={12} aria-hidden="true" />{phone.label} : <a href={`tel:${phone.number}${phone.extension?`;ext=${phone.extension}`:""}`}>{phone.number}{phone.extension?` · poste ${phone.extension}`:""}</a></span>) : <span><Phone size={12} aria-hidden="true" />{entry.phone || "Téléphone à compléter"}</span>}<span>Priorité {priorityLabels[entry.priority].toLowerCase()}</span>{active ? <span>Session affichée</span> : null}</div>
            {entry.blocked ? <p className={styles.blocked}>Ne plus contacter : ouverture d’un nouvel appel bloquée.</p> : null}
            <div className={styles.entryActions}>{entry.status === "waiting" || entry.status === "in_progress" ? <><button type="button" className={styles.secondary} disabled={busy || entry.blocked} data-testid={`queue-launch-${entry.id}`} onClick={() => void act(entry, "launch")}><Play size={12} aria-hidden="true" />{entry.status === "in_progress" ? "Reprendre" : "Préparer cet appel"}</button><button type="button" className={styles.textButton} disabled={busy} data-testid={`queue-skip-${entry.id}`} onClick={() => void act(entry, "skip")}>Passer</button>{entry.status === "waiting" ? <div className={styles.moveActions}><button type="button" className={styles.iconButton} aria-label={`Monter ${entry.contactName}`} data-testid={`queue-up-${entry.id}`} disabled={busy || pendingIndex <= 0} onClick={() => void act(entry, "move_up")}><ArrowUp size={13} aria-hidden="true" /></button><button type="button" className={styles.iconButton} aria-label={`Descendre ${entry.contactName}`} data-testid={`queue-down-${entry.id}`} disabled={busy || pendingIndex < 0 || pendingIndex === waiting.length - 1} onClick={() => void act(entry, "move_down")}><ArrowDown size={13} aria-hidden="true" /></button><button type="button" className={styles.textButton} disabled={busy || pendingIndex <= 0} onClick={() => void act(entry, "prioritize")}>En tête</button></div> : null}</> : <>{entry.sessionId ? <button type="button" className={styles.secondary} disabled={busy} onClick={() => void open(entry.sessionId!)}>{entry.status === "done" ? "Voir l’appel" : "Voir la session"}</button> : null}{entry.status === "skipped" ? <button type="button" className={styles.secondary} disabled={busy || entry.blocked} data-testid={`queue-restore-${entry.id}`} onClick={() => void act(entry, "restore")}><Clock3 size={12} aria-hidden="true" />Remettre en attente</button> : null}</>}</div>
          </li>;
        })}</ol>}
        {current?.status === "done" ? <p className={styles.notice}>Session clôturée. Le prochain contact reste à sélectionner.</p> : null}
      </div>
      <aside className={styles.addPanel}>
        <button type="button" className={styles.searchToggle} aria-expanded={showSearch} onClick={() => setShowSearch(value => !value)}><Search size={15} aria-hidden="true" /> Ajouter des contacts du CRM<span>{showSearch ? "−" : "+"}</span></button>
        {showSearch ? <div className={styles.searchBody}><label>Entreprise ou contact<input type="search" data-testid="queue-search" maxLength={120} value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="Nom, entreprise, coordonnées…" /></label><div className={styles.searchOptions}><label className={styles.check}><input type="checkbox" checked={phoneOnly} onChange={event => { setPhoneOnly(event.target.checked); setOffset(0); }} />Téléphone renseigné</label><label>Priorité à l’ajout<select value={addPriority} onChange={event => setAddPriority(event.target.value as typeof addPriority)}><option value="crm">Priorité du CRM</option><option value="high">Haute</option><option value="normal">Normale</option><option value="low">Basse</option></select></label></div>{searchError ? <p className={styles.error} role="alert">{searchError}</p> : null}<div className={styles.sourceResults} aria-busy={searching}>{searching ? <p className={styles.muted}>Recherche dans le CRM…</p> : results?.prospects.length ? results.prospects.map(sourceContact) : <p className={styles.muted}>Aucun compte trouvé. <a href="/prospects">Ouvrir le CRM</a></p>}</div>{results && results.total > results.limit ? <div className={styles.pagination}><button type="button" className={styles.textButton} disabled={offset === 0 || searching} onClick={() => setOffset(value => Math.max(0, value - results.limit))}>Précédents</button><span>{offset + 1}–{Math.min(offset + results.limit, results.total)} / {results.total}</span><button type="button" className={styles.textButton} disabled={offset + results.limit >= results.total || searching} onClick={() => setOffset(value => value + results.limit)}>Suivants</button></div> : null}<p className={styles.muted}>Seuls les contacts déjà rattachés au CRM sont ajoutés. La file et son ordre sont enregistrés sur le serveur.</p></div> : null}
      </aside>
    </div>
    <p className={styles.footnote}>L’ouverture d’une préparation ne compose aucun numéro et ne démarre aucune capture audio.</p>
  </section>;
}
