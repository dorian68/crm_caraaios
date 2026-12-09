"use client";
import Link from "next/link";
import type { Route } from "next";
import { useEffect, useRef, useState } from "react";
import type { PublicDataCandidate, PublicDataCandidatePage, PublicDataPilotMode } from "@/lib/public-data-pilot-contract";
import type { PublicDataApplyResult, PublicDataField, PublicDataIdentitySuggestion, PublicDataPreview } from "@/lib/public-data-crm";
import styles from "./public-data-workspace.module.css";
import { PublicDataDecp } from "./public-data-decp";

type Page = PublicDataCandidatePage & { modes: { tourism: PublicDataPilotMode; dila: PublicDataPilotMode } };
class RequestError extends Error { constructor(message: string, public status: number) { super(message); } }
async function api<T>(body?: unknown, query = "", signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/prospect-factory/crm/public-data${query}`, { method: body ? "POST" : "GET", cache: "no-store", signal, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json();
  if (!response.ok) throw new RequestError(result.error ?? "Les données n’ont pas pu être chargées.", response.status);
  return result as T;
}
const date = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(new Date(value)) : "Date non renseignée";
const sourceName = (candidate: PublicDataCandidate) => candidate.source === "tourism" ? "Atout France" : "Annuaire officiel";
export function PublicDataWorkspace() {
  const [page, setPage] = useState<Page | null>(null), [source, setSource] = useState(""), [query, setQuery] = useState(""), [offset, setOffset] = useState(0), [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true), [error, setError] = useState(""), [authRequired, setAuthRequired] = useState(false);
  const [selected, setSelected] = useState<PublicDataCandidate | null>(null), [siret, setSiret] = useState(""), [preview, setPreview] = useState<PublicDataPreview | null>(null);
  const [fields, setFields] = useState<PublicDataField[]>([]), [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [reviewError, setReviewError] = useState(""), [receipt, setReceipt] = useState<PublicDataApplyResult | null>(null), [undone, setUndone] = useState(false);
  const reviewRequest = useRef(0);
  const reviewPanel = useRef<HTMLElement>(null);
  const [suggestions, setSuggestions] = useState<PublicDataIdentitySuggestion[] | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true); setError("");
      const params = new URLSearchParams({ ...(source ? { source } : {}), ...(query ? { q: query } : {}), offset: String(offset) });
      api<Page>(undefined, `?${params}`, controller.signal).then(value => { setPage(value); setAuthRequired(false); }).catch(err => {
        if (!controller.signal.aborted) { setError(err.message); setAuthRequired(err instanceof RequestError && [401, 403].includes(err.status)); }
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [source, query, offset, reload]);
  async function review(candidate: PublicDataCandidate, identity: string, preserveSelection = false) {
    const requestId = ++reviewRequest.current;
    setBusy(true); setReviewError("");
    if (!preserveSelection) { setPreview(null); setFields([]); }
    setConfirmed(false);
    try {
      const value = await api<PublicDataPreview>({ action: "preview", candidateId: candidate.id, ...(identity ? { siret: identity } : {}) });
      if (requestId !== reviewRequest.current) return;
      setPreview(value); setFields(value.fields.filter(field => field.selectable && (!preserveSelection || fields.includes(field.field))).map(field => field.field));
    } catch (err) { if (requestId === reviewRequest.current) setReviewError(err instanceof Error ? err.message : "La vérification a échoué."); }
    finally { if (requestId === reviewRequest.current) setBusy(false); }
  }
  function select(candidate: PublicDataCandidate) {
    setSuggestions(null);
    ++reviewRequest.current; setSelected(candidate); setPreview(null); setSiret(candidate.siret ?? ""); setFields([]); setConfirmed(false); setReviewError(""); setReceipt(null); setUndone(false); setBusy(false);
    if (candidate.siret) void review(candidate, candidate.siret);
    requestAnimationFrame(() => { reviewPanel.current?.scrollIntoView({ behavior: "smooth", block: "start" }); reviewPanel.current?.focus({ preventScroll: true }); });
  }
  async function suggest() {
    if (!selected) return;
    setBusy(true); setReviewError("");
    try { setSuggestions((await api<{ items: PublicDataIdentitySuggestion[] }>({ action: "suggest", candidateId: selected.id })).items); }
    catch (err) { setReviewError(err instanceof Error ? err.message : "La recherche a échoué."); }
    finally { setBusy(false); }
  }
  async function apply() {
    if (!preview || !confirmed || !fields.length) return;
    setBusy(true); setReviewError("");
    try { setReceipt(await api<PublicDataApplyResult>({ action: "apply", candidateId: preview.candidate.id, fingerprint: preview.candidate.fingerprint, siret: preview.identity.siret, identityConfirmed: true, expectedVersion: preview.expectedVersion, fields })); }
    catch (err) { setReviewError(err instanceof Error ? err.message : "L’enregistrement a échoué."); }
    finally { setBusy(false); }
  }
  async function undo() {
    if (!receipt) return;
    setBusy(true); setReviewError("");
    try { await api({ action: "undo", receiptId: receipt.receiptId, expectedVersion: receipt.expectedVersion }); setUndone(true); }
    catch (err) { setReviewError(err instanceof Error ? err.message : "L’annulation a échoué."); }
    finally { setBusy(false); }
  }
  const disabled = page && (source ? [page.modes[source as "tourism" | "dila"]] : Object.values(page.modes)).every(mode => mode === "off" || mode === "shadow");
  return <main className={styles.shell}>
    <header className={styles.header}><Link href="/prospects?workspace=tracking">← Retour au CRM</Link><span>CARAAIOS · PROSPECTION</span></header>
    <section className={styles.intro}><h1>Données publiques</h1><p>Vérifiez les établissements et enregistrez les coordonnées publiées dans vos fiches.</p>{!authRequired ? <a href="#marches-publics">Consulter les marchés publics ↓</a> : null}</section>
    {authRequired ? <section className={styles.notice}><h2>Accès réservé</h2><p>Connectez-vous avec votre accès administrateur pour consulter les données et le CRM.</p><Link href="/admin">Se connecter</Link></section> : <>
      <div className={styles.filters}><label>Source<select aria-label="Source" value={source} onChange={event => { setSource(event.target.value); setOffset(0); }}><option value="">Toutes les sources</option><option value="tourism">Hébergements classés</option><option value="dila">Mairies</option></select></label><label>Rechercher<input type="search" value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="Établissement ou commune" /></label></div>
      {error ? <div role="alert" className={styles.error}>{error} <button onClick={() => setReload(v => v + 1)}>Réessayer</button></div> : null}
      <div className={styles.layout}><section className={styles.list} aria-label="Établissements" aria-busy={loading}>
        {loading ? <p className={styles.notice} role="status">Chargement des données…</p> : disabled ? <div className={styles.notice}><h2>Sources désactivées</h2><p>Le pilote n’est pas activé pour ces sources.</p></div> : page?.availability === "unavailable" ? <div className={styles.notice}><h2>Données indisponibles</h2><p>Le dernier import n’est pas accessible.</p><button onClick={() => setReload(v => v + 1)}>Réessayer</button></div> : page?.items.length ? <>
          <p className={styles.count}>{page.total} établissement{page.total > 1 ? "s" : ""}</p>
          {page.items.map(candidate => <article key={candidate.id} className={`${styles.card} ${selected?.id === candidate.id ? styles.active : ""}`}><div className={styles.meta}>{sourceName(candidate)} · {candidate.commune}</div><h2>{candidate.name}</h2><p>{candidate.source === "tourism" ? [candidate.details.classification, candidate.details.roomCount != null ? `${candidate.details.roomCount} chambres` : null].filter(Boolean).join(" · ") : `SIRET ${candidate.siret ?? "non renseigné"}`}</p><p className={styles.meta}>Source mise à jour : {date(candidate.sourceUpdatedAt)}</p><button disabled={busy} onClick={() => select(candidate)}>Afficher les compléments</button></article>)}
          <nav className={styles.pagination} aria-label="Pagination"><button disabled={!offset} onClick={() => setOffset(v => Math.max(0, v - page.limit))}>Précédents</button><span>{offset + 1}–{Math.min(offset + page.limit, page.total)} / {page.total}</span><button disabled={offset + page.limit >= page.total} onClick={() => setOffset(v => v + page.limit)}>Suivants</button></nav>
        </> : !error ? <div className={styles.notice}><h2>Aucun résultat</h2><p>Modifiez la source ou la recherche.</p></div> : null}
      </section><aside ref={reviewPanel} tabIndex={-1} className={styles.review} aria-label="Revue des compléments">
        {!selected ? <><h2>Compléments à vérifier</h2><p>Sélectionnez un établissement pour comparer les données publiées avec sa fiche CRM.</p></> : <>
          <div className={styles.meta}>{sourceName(selected)}</div><h2>{selected.name}</h2><a href={selected.sourceUrl} target="_blank" rel="noopener noreferrer">Voir la source ↗</a>{selected.website ? <p><a href={selected.website} target="_blank" rel="noopener noreferrer">Ouvrir le site publié ↗</a></p> : null}
          <p className={styles.meta}>Collecté le {date(selected.observedAt)} · {selected.license}</p>
          {!selected.siret && !preview ? <><p>Le fichier ne publie pas de SIRET. Recherchez une correspondance ou renseignez celui de cet établissement.</p><button disabled={busy} onClick={() => void suggest()}>Rechercher une correspondance</button>{suggestions !== null ? <div className={styles.suggestions}>{suggestions.length ? <><h3>Correspondances à vérifier</h3>{suggestions.map(item => <button key={item.siret} disabled={busy} onClick={() => { setSiret(item.siret); void review(selected, item.siret); }}>{item.name} · {item.commune}<br />SIRET {item.siret}</button>)}</> : <p>Aucune correspondance trouvée. Renseignez le SIRET publié dans les mentions légales de l’établissement.</p>}</div> : null}<form onSubmit={event => { event.preventDefault(); void review(selected, siret); }}><label>SIRET<input value={siret} onChange={event => setSiret(event.target.value.replace(/\D/g, "").slice(0, 14))} inputMode="numeric" pattern="[0-9]{14}" required minLength={14} maxLength={14} /></label><button type="submit" disabled={busy || siret.length !== 14}>Vérifier le SIRET</button></form></> : null}
          {busy ? <p role="status">Vérification en cours…</p> : null}
          {reviewError ? <div role="alert" className={styles.error}>{reviewError}<button disabled={busy} onClick={() => void review(selected, siret, preview !== null)}>Recharger les compléments</button></div> : null}
          {receipt ? <section className={styles.success} role="status"><h3>{undone ? "Enrichissement annulé" : "Compléments enregistrés"}</h3><p>{undone ? "La fiche et son historique sont conservés." : `${receipt.appliedFields.length} champ(s) complété(s).${receipt.skippedFields.length ? ` ${receipt.skippedFields.length} champ(s) déjà renseigné(s) conservé(s).` : ""}`}</p><Link href={receipt.href as Route}>Ouvrir la fiche CRM</Link>{!undone ? <button disabled={busy} onClick={() => void undo()}>Annuler cet enrichissement</button> : null}</section> : preview ? <>
            <section className={styles.identity}><h3>Identité vérifiée</h3><strong>{preview.identity.name}</strong><p>{preview.identity.commune} · SIRET {preview.identity.siret}</p><a href={preview.identity.sourceUrl} target="_blank" rel="noopener noreferrer">Voir la fiche officielle ↗</a><p>{preview.prospectId ? "Entreprise déjà suivie dans le CRM." : "Une fiche sera créée lors de l’enregistrement."}</p>{preview.identity.commercialOpposition === null ? <p>La source ne renseigne pas les conditions de prospection. Vérifiez-les avant toute prise de contact.</p> : null}</section>
            <fieldset><legend>Coordonnées à enregistrer</legend>{preview.fields.length ? preview.fields.map(field => <label className={styles.field} key={field.field}><input type="checkbox" data-testid={`public-data-field-${field.field}`} checked={fields.includes(field.field)} disabled={!field.selectable || busy} onChange={event => setFields(current => event.target.checked ? [...current, field.field] : current.filter(value => value !== field.field))} /><span><strong>{field.label}</strong><span>{field.value}</span>{field.currentValue ? <small>Déjà renseigné : {field.currentValue} · conservé</small> : <small>Champ actuellement vide</small>}</span></label>) : <p>Aucune coordonnée exploitable dans cette source.</p>}</fieldset>
            <label className={styles.confirm}><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />Je confirme que cet établissement correspond à la fiche sélectionnée.</label>
            <button className={styles.primary} disabled={busy || !confirmed || !fields.length} onClick={() => void apply()}>Enregistrer les compléments</button>
            {preview.href ? <Link href={preview.href as Route}>Ouvrir la fiche CRM</Link> : null}
          </> : null}
        </>}
      </aside></div>
      <div id="marches-publics"><PublicDataDecp siren={preview?.identity.siren} /></div>
    </>}
  </main>;
}
