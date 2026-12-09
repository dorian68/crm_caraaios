"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, ExternalLink, LoaderCircle, Search, X } from "lucide-react";
import Link from "next/link";
import { fetchProspectCrmJson, ProspectCrmAccessError } from "@/lib/prospect-factory-crm-client";
import type { TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import { webEnrichmentInProgress, type WebEnrichmentCandidate, type WebEnrichmentMode, type WebEnrichmentResponse, type WebEnrichmentRun } from "@/lib/prospect-web-enrichment-contract";
import { publishedPhoneKey } from "@/lib/prospect-contact-values";
import { enrichmentGoalLabels } from "@/lib/prospect-web-coverage";
import { ProspectCrmSignIn } from "./prospect-crm-sign-in";
import { enrichmentTaskKey, prospectDetailUrl, useProspectEnrichment, webEnrichmentUrl, type EnrichmentReviewTarget } from "./prospect-enrichment-context";
import styles from "./prospect-web-enrichment.module.css";

type Props = {
  activityKey?: string;
  mode?: WebEnrichmentMode;
  companyName: string;
  prospectId?: string;
  ensureProspect?: () => Promise<TrackedProspect>;
  onApplied?: (prospect: TrackedProspect) => void;
};
type EnrichmentFailure = { error: Error; operation: "load" | "apply" };
const fieldLabels = { email: "E-mail publié", phone: "Téléphone publié", website: "Site professionnel", address: "Adresse publiée", contact: "Interlocuteur identifié", business: "Activité publiée", fact: "Information publiée" };
const purposeLabels = { commercial: "Commercial", general: "Accueil / standard", press: "Presse", recruitment: "Recrutement", legal: "Juridique", vendor: "Prestataire externe", personal: "Nominatif", unknown: "Usage à vérifier" };
const contactGroups = [
  { field: "phone", title: "Téléphones", empty: "Aucun numéro trouvé dans les sources consultées.", primary: "Numéro principal" },
  { field: "email", title: "Adresses e-mail", empty: "Aucune adresse trouvée dans les sources consultées.", primary: "Adresse principale" },
  { field: "contact", title: "Interlocuteurs", empty: "Aucun interlocuteur nommé dans les sources consultées." }
] as const;
function sourceHost(value: string) { try { return new URL(value).hostname; } catch { return "Source publiée"; } }

export function ProspectWebEnrichment({ activityKey, companyName, prospectId, ensureProspect, onApplied, mode = "full" }: Props) {
  const { activity, pendingKeys, start, showActivity, showResults, subscribeApplied } = useProspectEnrichment();
  const key = activityKey ?? prospectId ?? companyName;
  const run = activity.find(item => item.prospectId === prospectId && item.mode === mode);
  const inProgress = Boolean((run && webEnrichmentInProgress(run.state)) || pendingKeys.includes(enrichmentTaskKey(key, mode)) || (prospectId && pendingKeys.includes(enrichmentTaskKey(prospectId, mode))));
  const results = run && !inProgress;

  useEffect(() => {
    if (prospectId && onApplied) return subscribeApplied(prospectId, onApplied);
  }, [onApplied, prospectId, subscribeApplied]);

  function click() {
    if (inProgress) showActivity();
    else if (results) showResults(run);
    else start({ key, companyName, prospectId, ensureProspect, mode });
  }

  const label = mode === "contacts" ? (results ? "Voir les coordonnées" : "Trouver les coordonnées") : (results ? "Voir les résultats" : "Enrichir");
  return <button className={styles.trigger} type="button" onClick={click} aria-haspopup={results ? "dialog" : undefined} data-testid="prospect-enrich">
    <Search size={16} aria-hidden="true" /> {inProgress ? "Voir le suivi" : label}
  </button>;
}

function currentValue(field: string, prospect: TrackedProspect | null) {
  if (["contact", "business", "fact"].includes(field) || !prospect) return null;
  return prospect.enrichment[field as keyof typeof prospect.enrichment] || prospect.snapshot[field as keyof typeof prospect.snapshot];
}

function isNamedChannel(candidate: WebEnrichmentCandidate, mode: WebEnrichmentMode = "full") {
  return mode === "contacts" && Boolean(candidate.person) && (candidate.field === "phone" || candidate.field === "email");
}

function alreadyRecorded(field: "phone" | "email", value: string, stored: string) {
  return field === "phone" ? publishedPhoneKey(value) === publishedPhoneKey(stored) : value.toLowerCase() === stored.toLowerCase();
}

function initialSelection(run: WebEnrichmentRun, prospect: TrackedProspect) {
  const fields = new Set<string>();
  return run.candidates.filter(candidate => {
    if (run.appliedCandidateIds.includes(candidate.id) || currentValue(candidate.field, prospect) || isNamedChannel(candidate, run.mode) || candidate.disputed || candidate.recommended === false) return false;
    if ((candidate.field === "email" || candidate.field === "phone") && run.candidates.filter(other => other.field === candidate.field && !isNamedChannel(other, run.mode) && other.recommended !== false).length > 1) return false;
    if (candidate.field !== "contact" && fields.has(candidate.field)) return false;
    fields.add(candidate.field);
    return true;
  }).map(candidate => candidate.id);
}

export function ProspectWebEnrichmentReview({ companyName, prospectId, mode, onClose, onApplied }:
  EnrichmentReviewTarget & { onClose: () => void; onApplied: (prospect: TrackedProspect) => void }) {
  const { start } = useProspectEnrichment();
  const [busy, setBusy] = useState(true);
  const [reload, setReload] = useState(0);
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState<EnrichmentFailure | null>(null);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [run, setRun] = useState<WebEnrichmentRun | null>(null);
  const [account, setAccount] = useState<TrackedProspect | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [website, setWebsite] = useState("");
  const dialog = useRef<HTMLElement>(null);
  const runInProgress = Boolean(run && webEnrichmentInProgress(run.state));
  const working = busy || runInProgress;
  const accessError = failure?.error instanceof ProspectCrmAccessError ? failure.error : null;
  const needsSignIn = accessError?.status === 401;
  const contactsOnly = mode === "contacts";
  const canSave = run?.candidates.some(candidate => !candidate.disputed && !run.appliedCandidateIds.includes(candidate.id) && !isNamedChannel(candidate, mode) && !currentValue(candidate.field, account));

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void Promise.all([
      fetchProspectCrmJson<{ prospect: TrackedProspect }>(prospectDetailUrl(prospectId), { signal }),
      fetchProspectCrmJson<WebEnrichmentResponse>(webEnrichmentUrl(prospectId, mode), { signal })
    ]).then(([detail, result]) => {
      if (signal.aborted) return;
      setAccount(detail.prospect);
      setRun(result.run);
      setSelected(result.run ? initialSelection(result.run, detail.prospect) : []);
    }).catch(error => {
      if (!signal.aborted) setFailure({ error: error instanceof Error && !(error instanceof TypeError) ? error : new Error("Les résultats sont temporairement indisponibles."), operation: "load" });
    }).finally(() => {
      if (!signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [mode, prospectId, reload]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); onClose(); }
    };
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("keydown", escape, true); document.body.style.overflow = overflow; previous?.focus(); };
  }, [onClose]);

  function reloadResults() {
    setFailure(null);
    setBusy(true);
    setReload(value => value + 1);
  }

  function relaunch() {
    start({ key: prospectId, prospectId, companyName, mode, refresh: true, website: website.trim() });
    onClose();
  }

  async function apply() {
    if (!account || !run || !selected.length || applying || runInProgress) return;
    setApplying(true); setFailure(null);
    try {
      const result = await fetchProspectCrmJson<WebEnrichmentResponse>(webEnrichmentUrl(account.id), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "apply", runId: run.id, candidateIds: selected, expectedVersion: account.version })
      });
      if (result.prospect) { setAccount(result.prospect); onApplied?.(result.prospect); }
      if (result.run) {
        setRun(result.run);
        const saved = result.run.appliedCandidateIds;
        setSelected(current => current.filter(id => !saved.includes(id)));
      }
      setNotice("Informations enregistrées dans le CRM.");
      dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    } catch (caught) {
      setFailure({ error: caught instanceof Error && !(caught instanceof TypeError) ? caught : new Error("L’enregistrement a échoué. Vous pouvez réessayer."), operation: "apply" });
      if (caught instanceof ProspectCrmAccessError) return;
      const detail = await fetchProspectCrmJson<{ prospect: TrackedProspect }>(prospectDetailUrl(account.id)).catch(() => null);
      if (detail) {
        setAccount(detail.prospect);
        setSelected(current => current.filter(id => !currentValue(run.candidates.find(candidate => candidate.id === id)?.field ?? "", detail.prospect)));
      }
    } finally { setApplying(false); }
  }

  function resumeAfterSignIn() {
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    if (failure?.operation === "apply") {
      void apply();
    } else {
      reloadResults();
    }
  }

  async function copy(value: string, id: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(id);
      setCopyFailed(false);
    } catch {
      setCopied(null);
      setCopyFailed(true);
    }
  }

  function renderCandidate(candidate: WebEnrichmentCandidate, result: WebEnrichmentRun) {
    const applied = result.appliedCandidateIds.includes(candidate.id);
    const existing = currentValue(candidate.field, account);
    const channel = candidate.field === "phone" || candidate.field === "email";
    const named = isNamedChannel(candidate, mode);
    const showSelection = !contactsOnly || applied || (!existing && !named && !candidate.disputed);
    const value = contactsOnly && candidate.field === "phone"
      ? candidate.value.replace(/^(\+590)(\d{3})(\d{2})(\d{2})(\d{2})$/, "$1 $2 $3 $4 $5")
      : candidate.value;
    const registryContact = contactsOnly && candidate.field === "contact" && candidate.evidenceSources?.[0]?.sourceKind === "registry";
    const info = <span className={styles.candidateValue}>
      {!contactsOnly || candidate.purpose ? <small>{contactsOnly ? purposeLabels[candidate.purpose ?? "unknown"] : `${fieldLabels[candidate.field]}${candidate.purpose && (channel || candidate.field === "contact") ? ` · ${purposeLabels[candidate.purpose]}` : ""}`}</small> : null}
      <strong>{value}</strong>
      {named ? <small>{candidate.person?.name}{candidate.person?.title ? ` · ${candidate.person.title}` : ""}</small> : candidate.person?.title ? <small>{candidate.person.title}</small> : null}
      {registryContact ? <small>Fonction déclarée au registre</small> : null}
      {!contactsOnly && candidate.relevanceReason ? <small>{candidate.relevanceReason}</small> : null}
      {candidate.disputed ? <small className={styles.error}>Sources contradictoires. Vérifiez avant d’utiliser cette information.</small> : null}
      {applied ? <small className={styles.success}>Enregistré</small> : existing && !contactsOnly ? <small>Valeur déjà renseignée dans la fiche.</small> : null}
    </span>;
    return <article key={candidate.id} className={styles.candidate}>
      <div className={styles.candidateActions}>
        {showSelection ? <label>
          <input type="checkbox" checked={selected.includes(candidate.id) || applied}
            disabled={applying || needsSignIn || applied || Boolean(existing) || candidate.disputed}
            onChange={event => setSelected(current => event.target.checked
              ? [...current.filter(id => ["contact", "business", "fact"].includes(candidate.field) || result.candidates.find(item => item.id === id)?.field !== candidate.field), candidate.id]
              : current.filter(id => id !== candidate.id))} />
          {info}
        </label> : info}
        {contactsOnly && channel ? <button type="button" className={styles.copyButton} aria-label={`Copier ${candidate.value}`} onClick={() => void copy(candidate.value, candidate.id)}>
          {copied === candidate.id ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          <span>{copied === candidate.id ? "Copié" : "Copier"}</span>
        </button> : null}
      </div>
      <details>
        <summary>Voir {candidate.evidenceSources && candidate.evidenceSources.length > 1 ? `les ${candidate.evidenceSources.length} sources` : "la source"}</summary>
        {(candidate.evidenceSources?.length ? candidate.evidenceSources : [{ url: candidate.sourceUrl, excerpt: candidate.excerpt, collectedAt: candidate.collectedAt }]).map(evidence => <div key={evidence.url}>
          <p>{evidence.excerpt}</p><a href={evidence.url} target="_blank" rel="noopener noreferrer">{sourceHost(evidence.url)} <ExternalLink size={12} aria-hidden="true" /></a>
          <p>Consulté le {new Date(evidence.collectedAt || result.createdAt).toLocaleDateString("fr-FR")}</p>
        </div>)}
      </details>
    </article>;
  }

  function renderContactGroup(group: typeof contactGroups[number], result: WebEnrichmentRun) {
    const { field } = group;
    const candidates = result.candidates.filter(candidate => candidate.field === field);
    const extra = field === "contact" ? null : currentValue(field, account);
    const stored = typeof extra === "string" ? extra : null;
    const present = stored && field !== "contact" && candidates.some(candidate => alreadyRecorded(field, candidate.value, stored));
    const copyId = `stored-${field}`;
    return <section key={field} className={styles.contactGroup} aria-label={group.title}>
      <h3>{group.title}</h3>
      {stored && "primary" in group ? <p className={styles.contactHelp}>{group.primary} dans le CRM{present ? ` · ${stored}` : null}</p> : null}
      {stored && !present ? <div className={styles.storedContact}><strong>{stored}</strong><button type="button" className={styles.copyButton} aria-label={`Copier ${stored}`} onClick={() => void copy(stored, copyId)}>
        {copied === copyId ? "Copié" : "Copier"}
      </button></div> : null}
      {candidates.length
        ? <div className={styles.candidates}>{candidates.map(candidate => renderCandidate(candidate, result))}</div>
        : <p className={styles.contactHelp}>{group.empty}</p>}
    </section>;
  }

  return createPortal(<div className={styles.overlay} onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) onClose(); }}>
      <section ref={dialog} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="web-enrichment-title" aria-describedby="web-enrichment-description" onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); onClose(); }
        if (event.key !== "Tab") return;
        const controls = [...(dialog.current?.querySelectorAll<HTMLElement>("button:not([disabled]),a[href],input:not([disabled]),summary") || [])].filter(item => item.getClientRects().length > 0);
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
        <header className={styles.heading}><div><h2 id="web-enrichment-title">{contactsOnly ? "Coordonnées ·" : "Résultats pour"} {companyName}</h2><p id="web-enrichment-description">{contactsOnly ? "Copiez une coordonnée ou consultez sa source." : "Vérifiez les sources et choisissez les informations à enregistrer dans le CRM."}</p></div><button type="button" className={styles.close} aria-label="Fermer les résultats" onClick={onClose}><X size={20} aria-hidden="true" /></button></header>
        <div className={styles.body} aria-busy={working || applying}>
          {working ? <p className={styles.progress} role="status"><LoaderCircle size={19} className={styles.spin} aria-hidden="true" /> {runInProgress ? "Recherche en cours. Vous retrouverez les résultats dans le suivi des enrichissements." : "Chargement des résultats…"}</p> : null}
          {needsSignIn ? <ProspectCrmSignIn
            submitLabel={failure?.operation === "apply" ? "Se connecter et enregistrer" : "Se connecter et consulter les résultats"}
            onSignedIn={resumeAfterSignIn}
          /> : null}
          {failure && !needsSignIn ? <p className={styles.error} role="alert">{failure.error.message} {accessError
            ? <Link href="/prospects?workspace=tracking" target="_blank" rel="noopener noreferrer">Vérifier l’accès au CRM</Link>
            : null}</p> : null}
          {failure?.operation === "load" && !accessError ? <button className={styles.secondary} type="button" onClick={reloadResults}>Réessayer</button> : null}
          {!busy && !run && !failure ? <p>Aucun résultat disponible.</p> : null}
          {notice ? <p className={styles.success} role="status"><Check size={16} /> {notice}</p> : null}
          {copyFailed ? <p className={styles.error} role="status">Vous pouvez sélectionner et copier le texte de la coordonnée.</p> : null}
          <span className={styles.srOnly} role="status">{copied ? "Coordonnée copiée." : ""}</span>
          {run ? <>
            {!contactsOnly && run.coverage ? <details className={styles.coverage}><summary><strong>Sources et vérifications</strong><span>{run.coverage.goals.filter(goal => ["found", "corroborated"].includes(goal.status)).length} sur {run.coverage.goals.length} documentés</span></summary><ul>{run.coverage.goals.map(goal => <li key={goal.goal}><strong>{enrichmentGoalLabels[goal.goal]}</strong><span>{goal.status === "found" ? "Trouvé" : goal.status === "corroborated" ? "Sources croisées" : goal.status === "conflicting" ? "Contradiction à examiner" : goal.status === "blocked" ? "Source inaccessible" : "À compléter"}</span><small>{goal.detail}</small></li>)}</ul>{!working ? <p>{run.coverage.stopReason}</p> : null}</details> : null}
            {!contactsOnly ? <p className={styles.resultCount}>{run.candidates.length ? `${run.candidates.length} information${run.candidates.length > 1 ? "s" : ""} trouvée${run.candidates.length > 1 ? "s" : ""}` : runInProgress ? "Recherche en cours" : run.state === "failed" ? "Recherche interrompue" : "Aucune nouvelle information trouvée."}<small>{new Date(run.createdAt).toLocaleString("fr-FR")}</small></p> : null}
            {contactsOnly
              ? contactGroups.map(group => renderContactGroup(group, run))
              : <div className={styles.candidates}>{run.candidates.map(candidate => renderCandidate(candidate, run))}</div>}
            {run.state === "failed" && run.warnings[0] ? <p className={styles.error} role="status">{run.warnings[0]}</p> : null}
            {contactsOnly && run.state === "partial" && !run.candidates.some(candidate => candidate.field === "phone" || candidate.field === "email") && run.warnings[0] ? <p className={styles.contactHelp}>{run.warnings[0]}</p> : null}
            {run.warnings.length || run.sources.length ? <details className={styles.details}><summary>Pages consultées ({run.sources.length})</summary>{run.warnings.map((warning, index) => <p key={`warning-${index}`}>{warning}</p>)}{run.sources.map((source, index) => <p key={index}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.url}</a>{source.error ? ` · ${source.error}` : ""}</p>)}</details> : null}
            {run.searches?.length ? <details className={styles.details}><summary>Recherches effectuées · {run.searches.length}</summary>{run.searches.map((search, index) => <p key={index}>{search.query}</p>)}</details> : null}
          </> : null}
          {!working && !needsSignIn && account ? <details className={styles.details} open={Boolean(run && !run.candidates.length)}><summary>Relancer la recherche</summary><form onSubmit={event => { event.preventDefault(); relaunch(); }}><label>Site de l’entreprise (facultatif)<input type="url" value={website} onChange={event => setWebsite(event.target.value)} placeholder={account.enrichment.website || account.snapshot.website || "https://…"} /></label><button type="submit" className={styles.secondary} disabled={applying}>Lancer une nouvelle recherche</button></form></details> : null}
        </div>
        {!working && canSave ? <footer className={styles.footer}><span>{selected.length ? `${selected.length} information${selected.length > 1 ? "s" : ""} à enregistrer` : "Sélectionnez les informations à enregistrer."}</span><button className={styles.primary} type="button" disabled={!selected.length || applying || needsSignIn} onClick={() => void apply()}>{applying ? <LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />} Enregistrer la sélection</button></footer> : null}
      </section>
    </div>, document.body);
}
