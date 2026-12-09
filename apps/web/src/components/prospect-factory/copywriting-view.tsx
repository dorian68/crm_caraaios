"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CircleAlert, Clock3, History, Mail, Plus, RotateCcw, Save } from "lucide-react";
import type { ProspectEmailDraft, ProspectEmailDraftVersion, TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import styles from "./copywriting-view.module.css";

type DraftsResponse = { drafts: ProspectEmailDraft[] };
type DraftResponse = { draft: ProspectEmailDraft };
type DraftContent = { subject: string; body: string; contactId: string };
type ApiError = Error & { status?: number; code?: string };
type CopywritingViewProps = {
  prospect: TrackedProspect | null;
  prospectId: string;
  companyName: string;
  prospectLoading: boolean;
  prospectError: string | null;
};

const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null) as (T & { error?: string; code?: string }) | null;
  if (!response.ok) {
    const error = new Error(payload?.error || `Erreur HTTP ${response.status}`) as ApiError;
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
  if (!payload) throw new Error("Réponse vide du serveur.");
  return payload;
}

function jsonBody(body: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function accountName(prospect: TrackedProspect) {
  return prospect.snapshot.commercialName || prospect.snapshot.companyName;
}

function prettyDate(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : date.format(parsed);
}

function versionContent(version: ProspectEmailDraftVersion): DraftContent {
  return { subject: version.subject, body: version.body, contactId: version.contactId ?? "" };
}

function sameContent(left: DraftContent | null, right: DraftContent) {
  return Boolean(left && left.subject === right.subject && left.body === right.body && left.contactId === right.contactId);
}

export function CopywritingView({ prospect, prospectId, companyName, prospectLoading, prospectError }: CopywritingViewProps) {
  const [drafts, setDrafts] = useState<ProspectEmailDraft[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(Boolean(prospectId));
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [selectedVersionNumber, setSelectedVersionNumber] = useState<number | null>(null);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [contactId, setContactId] = useState("");
  const [baseline, setBaseline] = useState<DraftContent | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftLoadError, setDraftLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const currentContent = useMemo(() => ({ subject, body, contactId }), [subject, body, contactId]);
  const activeDraft = drafts.find((draft) => draft.id === activeDraftId) ?? null;
  const selectedVersion = activeDraft?.versions.find((version) => version.version === selectedVersionNumber) ?? null;
  const isViewingOlderVersion = Boolean(activeDraft && selectedVersionNumber !== null && selectedVersionNumber !== activeDraft.currentVersion);
  const hasEditor = isNewDraft || Boolean(activeDraftId);
  const isDirty = hasEditor && (isNewDraft
    ? Boolean(subject.trim() || body || !sameContent(baseline, currentContent))
    : !sameContent(baseline, currentContent));

  const resetEditor = useCallback(() => {
    setActiveDraftId(null);
    setSelectedVersionNumber(null);
    setIsNewDraft(false);
    setSubject("");
    setBody("");
    setContactId("");
    setBaseline(null);
  }, []);

  const canLeaveEditor = useCallback(() => {
    if (!isDirty) return true;
    return window.confirm("Ce brouillon contient des modifications non enregistrées. Les abandonner ?");
  }, [isDirty]);

  useEffect(() => {
    if (!prospectId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setDraftsLoading(true);
      setError(null);
      setDraftLoadError(null);
      apiJson<DraftsResponse>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/email-drafts`, { signal: controller.signal })
        .then((result) => { setDrafts(result.drafts); setDraftLoadError(null); })
        .catch((caught) => {
          if (!controller.signal.aborted) {
            const message = caught instanceof Error ? caught.message : "Les brouillons n’ont pas pu être chargés.";
            setDraftLoadError(message);
            setError(message);
          }
        })
        .finally(() => { if (!controller.signal.aborted) setDraftsLoading(false); });
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [prospectId]);

  const selectDraft = (draft: ProspectEmailDraft) => {
    if (!canLeaveEditor()) return;
    const version = draft.versions.find((item) => item.version === draft.currentVersion);
    if (!version) return;
    const next = versionContent(version);
    setActiveDraftId(draft.id);
    setSelectedVersionNumber(version.version);
    setIsNewDraft(false);
    setSubject(next.subject);
    setBody(next.body);
    setContactId(next.contactId);
    setBaseline(next);
    setError(null);
    setNotice(null);
  };

  const startNewDraft = () => {
    if (!prospect || !canLeaveEditor()) return;
    resetEditor();
    const defaultContactId = prospect.contacts.find((contact) => contact.email)?.id ?? "";
    setIsNewDraft(true);
    setContactId(defaultContactId);
    setBaseline({ subject: "", body: "", contactId: defaultContactId });
    setError(null);
    setNotice(null);
  };

  const selectVersion = (version: ProspectEmailDraftVersion) => {
    if (!canLeaveEditor()) return;
    const next = versionContent(version);
    setSelectedVersionNumber(version.version);
    setSubject(next.subject);
    setBody(next.body);
    setContactId(next.contactId);
    setBaseline(next);
    setNotice(null);
    setError(null);
  };

  const updateDraft = (draft: ProspectEmailDraft) => {
    setDrafts((current) => [draft, ...current.filter((item) => item.id !== draft.id)]);
    setActiveDraftId(draft.id);
    setIsNewDraft(false);
    setSelectedVersionNumber(draft.currentVersion);
    const version = draft.versions.find((item) => item.version === draft.currentVersion);
    if (version) {
      const next = versionContent(version);
      setSubject(next.subject);
      setBody(next.body);
      setContactId(next.contactId);
      setBaseline(next);
    }
  };

  const reloadDrafts = () => {
    if (!prospectId) return;
    setDraftsLoading(true);
    setDraftLoadError(null);
    setError(null);
    apiJson<DraftsResponse>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/email-drafts`)
      .then((result) => setDrafts(result.drafts))
      .catch((caught) => {
        const message = caught instanceof Error ? caught.message : "Les brouillons n’ont pas pu être chargés.";
        setDraftLoadError(message);
        setError(message);
      })
      .finally(() => setDraftsLoading(false));
  };

  const saveVersion = async () => {
    if (!prospectId || !subject.trim() || !isDirty || saving || (isNewDraft && !prospect)) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const content = { subject: subject.trim(), body, contactId: contactId || null };
      if (activeDraft) {
        const result = await apiJson<DraftResponse>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/email-drafts/${encodeURIComponent(activeDraft.id)}`, {
          method: "PATCH",
          ...jsonBody({ expectedVersion: activeDraft.currentVersion, ...content })
        });
        updateDraft(result.draft);
        setNotice(`Version ${result.draft.currentVersion} enregistrée.`);
      } else {
        const result = await apiJson<DraftResponse>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/email-drafts`, {
          method: "POST",
          ...jsonBody(content)
        });
        updateDraft(result.draft);
        setNotice("Brouillon enregistré · version 1.");
      }
    } catch (caught) {
      const apiError = caught as ApiError;
      setError(apiError.message || "L’enregistrement a échoué.");
      if (apiError.status === 409) reloadDrafts();
    } finally {
      setSaving(false);
    }
  };

  const restoreVersion = async () => {
    if (!prospectId || !activeDraft || !selectedVersion || !isViewingOlderVersion || saving) return;
    if (isDirty && !window.confirm("La restauration abandonnera les modifications non enregistrées. Continuer ?")) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const result = await apiJson<DraftResponse>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/email-drafts/${encodeURIComponent(activeDraft.id)}`, {
        method: "PATCH",
        ...jsonBody({ expectedVersion: activeDraft.currentVersion, restoreVersion: selectedVersion.version })
      });
      updateDraft(result.draft);
      setNotice(`La version ${selectedVersion.version} a été restaurée dans la version ${result.draft.currentVersion}.`);
    } catch (caught) {
      const apiError = caught as ApiError;
      setError(apiError.message || "La restauration a échoué.");
      if (apiError.status === 409) reloadDrafts();
    } finally {
      setSaving(false);
    }
  };

  return <section className={styles.copywriting} aria-labelledby="copywriting-title">
    <header className={styles.header}>
      <div><span>Fiche entreprise · e-mails</span><h2 id="copywriting-title">Copywriting</h2><p>Rédigez et versionnez les e-mails destinés à {prospect ? accountName(prospect) : companyName}.</p></div>
      <div className={styles.headerActions}><a className={styles.reviewLink} href={`/prospects/studio?${new URLSearchParams({channel:"cold_email",prospectId, ...(contactId ? {contactId} : {})})}`}><Mail size={15} /> Générer depuis mes blocs</a><a className={styles.reviewLink} href={`/prospects?${new URLSearchParams({workspace:"tracking",crmView:"emails",crmEmailQuery:companyName})}`}><Mail size={15} /> Valider les e-mails</a><button type="button" className={styles.newDraft} onClick={startNewDraft} disabled={!prospect}><Plus size={16} /> Nouvel e-mail</button></div>
    </header>

    {error ? <div className={styles.error} role="alert"><CircleAlert size={17} />{error}{draftLoadError ? <button type="button" onClick={reloadDrafts}>Réessayer</button> : error.includes("modifié dans une autre fenêtre") ? <button type="button" onClick={reloadDrafts}>Actualiser l’historique</button> : null}</div> : null}
    {!prospect && prospectError ? <div className={styles.error} role="alert"><CircleAlert size={17} />Les coordonnées du suivi n’ont pas pu être chargées : {prospectError}</div> : null}
    {!prospect && !prospectError && prospectLoading ? <div className={styles.notice} role="status">Chargement des contacts de l’entreprise… Vos e-mails restent visibles pendant ce chargement.</div> : null}
    {notice ? <div className={styles.notice} role="status">{notice}</div> : null}

    <div className={styles.workspace}>
      <aside className={styles.draftList} aria-label={`Brouillons pour ${prospect ? accountName(prospect) : companyName}`}>
        <div className={styles.draftListHeader}><div><strong>Mes e-mails</strong><span>{draftsLoading ? "Chargement…" : draftLoadError ? "Historique indisponible" : drafts.length ? `${drafts.length} e-mail${drafts.length > 1 ? "s" : ""} · versionné${drafts.length > 1 ? "s" : ""}` : "Aucun e-mail enregistré"}</span></div><button type="button" onClick={startNewDraft} disabled={!prospect} aria-label="Créer un nouvel e-mail"><Plus size={16} /></button></div>
        {draftsLoading ? <p className={styles.listMessage}>Chargement des brouillons…</p> : null}
        {!draftsLoading && !drafts.length ? <div className={styles.listMessage}>{draftLoadError ? <span>Impossible de charger la liste des e-mails.</span> : <><Mail size={20} /><span>Aucun brouillon pour cette entreprise.</span></>}</div> : null}
        {drafts.map((draft) => {
          const current = draft.versions.find((version) => version.version === draft.currentVersion);
          return <button key={draft.id} type="button" className={`${styles.draftItem} ${activeDraftId === draft.id ? styles.draftItemActive : ""}`} onClick={() => selectDraft(draft)} aria-current={activeDraftId === draft.id ? "true" : undefined}>
            <span className={styles.draftItemTop}><Mail size={15} /><strong>{current?.subject || "Sans objet"}</strong></span>
            <span className={styles.draftItemMeta}>Version {draft.currentVersion} · {prettyDate(draft.updatedAt)}</span>
            <span className={styles.draftItemPreview}>{current?.body.trim().replace(/\s+/g, " ").slice(0, 110) || "Contenu vide"}</span>
          </button>;
        })}
      </aside>

      <div className={styles.editorColumn}>
        {!activeDraft && !isNewDraft ? <div className={styles.emptyEditor}><Mail size={25} /><h3>Sélectionnez un e-mail ou rédigez-en un</h3><p>Chaque enregistrement créera une version datée, sans remplacer le texte précédent. Son fil apparaîtra dans le panneau Historique.</p><button type="button" onClick={startNewDraft} disabled={!prospect}><Plus size={15} /> Nouvel e-mail</button></div> : <>
          <div className={styles.editor}>
            <div className={styles.editorHeader}><div><span>{isNewDraft ? "Nouveau brouillon" : `Version ${selectedVersionNumber ?? activeDraft?.currentVersion}`}</span><strong>{isViewingOlderVersion ? "Version historique consultée" : activeDraft ? "E-mail modifiable" : "Commencez par l’objet et le texte"}</strong></div>{activeDraft && selectedVersion ? <small><Clock3 size={14} /> {prettyDate(selectedVersion.createdAt)}</small> : null}</div>
            {isViewingOlderVersion ? <div className={styles.historyNotice}><History size={15} />Vous consultez une ancienne version. Vos modifications seront enregistrées comme une nouvelle version.</div> : null}
            <label className={styles.field}>Destinataire<select value={contactId} onChange={(event) => setContactId(event.target.value)} disabled={!prospect}>
              <option value="">Aucun contact ciblé</option>
              {!prospect && contactId ? <option value={contactId}>Contact enregistré</option> : null}
              {prospect?.contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}{contact.email ? ` · ${contact.email}` : ""}</option>)}
            </select></label>
            <label className={styles.field}>Objet<input value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={2_000} placeholder="Ex. Une piste pour simplifier votre suivi" required /></label>
            <label className={`${styles.field} ${styles.bodyField}`}>Corps de l’e-mail<textarea value={body} onChange={(event) => setBody(event.target.value)} maxLength={200_000} rows={14} placeholder="Rédigez votre e-mail…" /><small>{body.length.toLocaleString("fr-FR")} caractères</small></label>
            <div className={styles.editorActions}>
              <span>{isDirty ? "Modifications non enregistrées" : activeDraft ? "Version sauvegardée" : "Brouillon non créé"}</span>
              <div>{isViewingOlderVersion ? <button type="button" className={styles.secondaryButton} onClick={() => void restoreVersion()} disabled={saving}><RotateCcw size={15} /> Restaurer cette version</button> : null}<button type="button" className={styles.saveButton} onClick={() => void saveVersion()} disabled={!subject.trim() || !isDirty || saving || (!activeDraft && !prospect)}><Save size={15} />{saving ? "Enregistrement…" : activeDraft ? "Enregistrer une nouvelle version" : "Enregistrer le brouillon"}</button></div>
            </div>
          </div>

        </>}
        <aside className={styles.history} aria-label="Historique des versions"><div className={styles.historyHeader}><div><History size={17} /><div><strong>Historique</strong><span>{activeDraft ? `${activeDraft.versions.length} version${activeDraft.versions.length > 1 ? "s" : ""}` : "Fil des versions"}</span></div></div><span>{activeDraft ? "Récente en premier" : "Toujours disponible"}</span></div>
          {activeDraft ? activeDraft.versions.map((version) => <button key={version.id} type="button" className={`${styles.versionItem} ${selectedVersionNumber === version.version ? styles.versionItemActive : ""}`} onClick={() => selectVersion(version)} aria-pressed={selectedVersionNumber === version.version}>
            <span><strong>Version {version.version}</strong>{version.version === activeDraft.currentVersion ? <em>Actuelle</em> : null}</span><small>{prettyDate(version.createdAt)}</small>{version.restoredFromVersion ? <small className={styles.restoredFrom}>Restaurée depuis la version {version.restoredFromVersion}</small> : null}
          </button>) : <p className={styles.historyEmpty}>{draftsLoading ? "Chargement de l’historique…" : draftLoadError ? "Impossible de charger l’historique." : drafts.length ? "Sélectionnez un e-mail dans la colonne à gauche pour voir et restaurer ses versions." : "Les versions apparaîtront ici après l’enregistrement de votre premier e-mail."}</p>}
        </aside>
      </div>
    </div>
    <p className={styles.draftDisclaimer}>Brouillons uniquement : rien n’est envoyé depuis cette fiche. Les versions précédentes restent consultables et ne sont jamais écrasées.</p>
  </section>;
}
