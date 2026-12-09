"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowLeft, ArrowRight, BadgeCheck, BookOpenCheck, Building2, Check, CheckCircle2, ChevronDown, ChevronRight, CircleAlert, Clock3, Download, Eye, FileCheck2, FilePlus2, FileSearch, FileText, History, Lightbulb, ListChecks, LoaderCircle, Maximize2, MessageSquareText, Minus, Palette, Pencil, Plus, Redo2, RotateCcw, Save, SearchCheck, ShieldCheck, Sparkles, Target, Trash2, Undo2, X } from "lucide-react";
import type { CandidateClaim, CandidateProfile, CvDocument, CvDocumentSection, CvExport, CvSuggestion, CvVariant, CvWorkspace, EmploymentApplication, GeneratedArtifact, MatchResult } from "@/lib/guad-employment-contracts";
import { cvTemplateCatalog } from "@/lib/cv-template-catalog";
import { StructuredCvEditor } from "@/components/cv-boost/cv-document-view";

type CvBundle = { workspace: CvWorkspace; activeVariant: CvVariant | null; variants: CvVariant[]; suggestions: CvSuggestion[]; exports: CvExport[]; replayed?: boolean };
type MobileView = "priorities" | "document" | "target" | "proofs";
type ApiError = { error?: { code?: string; message?: string; details?: { activeVariantId?: string } } };

function requestKey(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json() as T & ApiError;
  if (!response.ok) throw new Error(body.error?.message ?? "Une erreur est survenue.");
  return body;
}

function useDialogFocus<T extends HTMLElement>(onClose: () => void) {
  const dialogRef = useRef<T>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const dialog = dialogRef.current ?? [...document.querySelectorAll<HTMLElement>("[role='dialog'][aria-modal='true']")].at(-1) ?? null;
    if (!dialog) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusableSelector = "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])";
    const focusables = () => [...dialog.querySelectorAll<HTMLElement>(focusableSelector)].filter((element) => !element.hidden && element.getAttribute("aria-hidden") !== "true");
    focusables()[0]?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      previous?.focus();
    };
  }, []);
  return dialogRef;
}

const preparationLabels = {
  to_structure: "À structurer",
  improving: "En amélioration",
  to_verify: "À vérifier",
  ready_to_send: "Prêt à envoyer"
} as const;

const effortLabels = { quick: "Rapide", moderate: "Modéré", clarify: "À préciser" } as const;
const statusLabels = { open: "À examiner", accepted: "Acceptée", modified: "Modifiée", rejected: "Rejetée", ignored: "Ignorée" } as const;

function SaveStateIndicator({ state }: { state: string }) {
  return <span className="cvb-save-state" role="status" aria-live="polite"><Save size={14} /> {state}</span>;
}

function CvPreparationStatus({ variant }: { variant: CvVariant }) {
  const status = variant.assessment.preparationStatus;
  return <span className={`cvb-preparation is-${status}`}><span aria-hidden="true" />{preparationLabels[status]}</span>;
}

function CvMissionHeader({ bundle, saveState, busy, canRedo, onUndo, onRedo, onCompare, onPreview, onValidate }: { bundle: CvBundle; saveState: string; busy: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void; onCompare: () => void; onPreview: () => void; onValidate: () => void }) {
  const variant = bundle.activeVariant!;
  return (
    <header className="cvb-mission-header">
      <div className="cvb-mission-identity">
        <Link href="/emploi/cv" className="cvb-icon-link" aria-label="Retour à l’Atelier CV"><ArrowLeft size={19} /></Link>
        <div><span>GUAD CV Boost</span><h1>{bundle.workspace.target.label}</h1></div>
        <CvPreparationStatus variant={variant} />
      </div>
      <div className="cvb-mission-version"><button type="button" onClick={onCompare}>Version {variant.version} <ChevronDown size={14} /></button><SaveStateIndicator state={saveState} /></div>
      <div className="cvb-mission-actions">
        <button type="button" onClick={onUndo} disabled={!variant.parentVariantId || busy}><Undo2 size={16} /> Annuler</button>
        <button type="button" onClick={onRedo} disabled={!canRedo || busy}><Redo2 size={16} /> Rétablir</button>
        <button type="button" onClick={onCompare}><History size={16} /> Comparer</button>
        <button type="button" onClick={onPreview}><Eye size={16} /> Aperçu PDF</button>
        <button type="button" className="is-primary" onClick={onValidate} disabled={busy}>{variant.approvalStatus === "approved" ? "Exporter" : "Vérifier"}<ArrowRight size={16} /></button>
      </div>
    </header>
  );
}

function TargetContextRail({ workspace, result, profile, suggestions, onShowProofs }: { workspace: CvWorkspace; result: MatchResult | null; profile: CandidateProfile | null; suggestions: CvSuggestion[]; onShowProofs: () => void }) {
  const capabilities = result?.evidence.filter((claim) => ["capability", "service", "activity"].includes(claim.claimType)).slice(0, 4) ?? [];
  const candidateClaimIds = new Set(suggestions.flatMap((suggestion) => suggestion.candidateClaimIds));
  const claims = profile ? [...profile.confirmedSkills, ...profile.attestedClaims, ...profile.experiences.flatMap((experience) => [...experience.claims, ...experience.achievements])].filter((claim) => claim.status === "confirmed" && candidateClaimIds.has(claim.id)).slice(0, 6) : [];
  const requirements = workspace.target.requirements;
  const requirementCounts = requirements.reduce((counts, requirement) => ({ ...counts, [requirement.coverage]: counts[requirement.coverage] + 1 }), { documented: 0, partial: 0, missing: 0 });
  const coverageLabels = { documented: "Documenté", partial: "Partiel", missing: "Absent" } as const;
  return (
    <aside className="cvb-target-rail" aria-label="Cible et contexte">
      <div className="cvb-rail-heading"><span>Cible de cette variante</span><Target size={18} /></div>
      <div className="cvb-target-name"><span className="cvb-target-icon">{workspace.target.companyName ? <Building2 /> : <FileText />}</span><div><strong>{workspace.target.roleLabel ?? "Rôle à préciser"}</strong><p>{workspace.target.companyName ?? "Sans entreprise associée"}</p></div></div>
      <div className={`cvb-opportunity-state is-${workspace.target.type}`}><span>{workspace.target.sourceType === "user_job_description" ? <FileText /> : workspace.target.type === "active_offer" ? <BadgeCheck /> : workspace.target.activityStatus === "ambiguous" ? <CircleAlert /> : <SearchCheck />}</span><div><strong>{workspace.target.sourceType === "user_job_description" ? "Annonce fournie par vous" : workspace.target.type === "active_offer" ? "Offre active vérifiée" : workspace.target.type === "spontaneous_company" ? "Candidature spontanée" : workspace.target.activityStatus === "ambiguous" ? "Identité à résoudre" : "Ciblage par rôle"}</strong><p>{workspace.target.opportunityStatement}</p>{workspace.target.sourceUrl ? <a href={workspace.target.sourceUrl} target="_blank" rel="noreferrer">Ouvrir l’annonce ↗</a> : null}</div></div>
      {requirements.length ? <section className="cvb-rail-section cvb-requirements"><div><h2>Couverture de l’annonce</h2><small>Correspondance factuelle, pas probabilité d’embauche</small></div><div className="cvb-coverage-summary" aria-label={`${requirementCounts.documented} exigences documentées, ${requirementCounts.partial} partielles, ${requirementCounts.missing} absentes`}><span className="is-documented"><strong>{requirementCounts.documented}</strong> documenté{requirementCounts.documented > 1 ? "s" : ""}</span><span className="is-partial"><strong>{requirementCounts.partial}</strong> partiel{requirementCounts.partial > 1 ? "s" : ""}</span><span className="is-missing"><strong>{requirementCounts.missing}</strong> absent{requirementCounts.missing > 1 ? "s" : ""}</span></div><ul>{requirements.slice(0, 12).map((requirement) => <li key={requirement.id}><span className={`cvb-coverage-badge is-${requirement.coverage}`}>{coverageLabels[requirement.coverage]}</span><p>{requirement.label}</p></li>)}</ul>{requirements.length > 12 ? <small className="cvb-requirements-more">+ {requirements.length - 12} autre{requirements.length - 12 > 1 ? "s" : ""} exigence{requirements.length - 12 > 1 ? "s" : ""}</small> : null}</section> : null}
      <section className="cvb-rail-section"><div><h2>Ce que l’entreprise fait</h2><small>Faits et capacités documentés</small></div>{capabilities.length ? <ul>{capabilities.map((claim) => <li key={claim.id}><span className="cvb-proof-mark">Confirmé</span>{claim.value}</li>)}</ul> : <p className="cvb-rail-empty">Aucune capacité suffisamment documentée pour cette cible.</p>}</section>
      <section className="cvb-rail-section"><div><h2>Faits candidat mobilisés</h2><small>Profil maître confirmé</small></div>{claims.length ? <ul>{claims.map((claim) => <li key={claim.id}><Check size={13} />{claim.value}</li>)}</ul> : <p className="cvb-rail-empty">Les claims seront visibles après chargement du profil.</p>}</section>
      <section className="cvb-rail-section cvb-unknowns"><div><h2>Ce qui reste inconnu</h2><small>Une absence de donnée n’est pas un fait négatif</small></div><ul>{workspace.target.unknowns.slice(0, 4).map((unknown) => <li key={unknown}><CircleAlert size={13} />{unknown}</li>)}</ul></section>
      <button className="cvb-rail-proof-button" type="button" onClick={onShowProofs}><FileSearch size={16} /> Voir le dossier et les preuves <ChevronRight size={15} /></button>
      {result?.candidateSnapshot.url ? <Link className="cvb-rail-company-link" href={result.candidateSnapshot.url as Route}>Ouvrir la fiche entreprise ↗</Link> : null}
    </aside>
  );
}

function PriorityCards({ suggestions, activeId, onSelect }: { suggestions: CvSuggestion[]; activeId: string | null; onSelect: (suggestion: CvSuggestion) => void }) {
  return <div className="cvb-priority-list">{suggestions.slice(0, 3).map((suggestion) => <button key={suggestion.id} type="button" className={`${activeId === suggestion.id ? "is-active" : ""} is-${suggestion.status}`} onClick={() => onSelect(suggestion)}><span className="cvb-priority-index">{suggestion.priority}</span><span><strong>{suggestion.title}</strong><small>{effortLabels[suggestion.effort]} · {statusLabels[suggestion.status]}</small></span><ChevronRight size={16} /></button>)}</div>;
}

function SuggestionCoach({ suggestions, activeId, busy, onSelect, onDecision }: { suggestions: CvSuggestion[]; activeId: string | null; busy: boolean; onSelect: (suggestion: CvSuggestion) => void; onDecision: (suggestion: CvSuggestion, action: "accept" | "modify" | "reject" | "ignore" | "continue_without_metric" | "confirm_clarification", text?: string) => void }) {
  const active = suggestions.find((suggestion) => suggestion.id === activeId) ?? suggestions[0] ?? null;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(active?.requiresClarification ? "" : active?.proposed ?? "");
  const [showWhy, setShowWhy] = useState(false);
  return (
    <aside className="cvb-coach" aria-label="Coach CV">
      <div className="cvb-coach-title"><div><span>Coach CV</span><h2>Les 3 changements qui auront le plus d’impact</h2></div><Sparkles size={19} /></div>
      <PriorityCards suggestions={suggestions} activeId={active?.id ?? null} onSelect={onSelect} />
      {active ? <section className="cvb-suggestion-detail" aria-live="polite">
        <div className="cvb-suggestion-meta"><span>Priorité {active.priority}</span><span>{effortLabels[active.effort]}</span></div>
        <h3>{active.title}</h3>
        <p className="cvb-suggestion-problem">{active.problem}</p>
        {active.requiresClarification ? <div className="cvb-clarification"><Lightbulb size={19} /><div><strong>Une précision peut renforcer cette expérience</strong><p>{active.clarificationPrompt}</p></div><label><span>Votre précision, si vous pouvez la confirmer</span><textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} placeholder="Ex. périmètre du projet, livrable produit ou résultat observable…" /></label><div className="cvb-clarification-actions"><button type="button" className="is-primary" onClick={() => onDecision(active, "confirm_clarification", text)} disabled={busy || !text.trim()}>Confirmer et ajouter</button><button type="button" onClick={() => onDecision(active, "continue_without_metric")} disabled={busy}>Continuer sans chiffre</button><button type="button" onClick={() => onDecision(active, "ignore")} disabled={busy}>Ignorer</button></div></div> : <>
          <div className="cvb-suggestion-diff"><div><span>Avant</span><p>{active.before || "Aucun contenu"}</p></div><div className="is-after"><span>Proposition</span>{editing ? <textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} /> : <p>{active.proposed}</p>}</div></div>
          <button type="button" className="cvb-why-toggle" onClick={() => setShowWhy((value) => !value)} aria-expanded={showWhy}><BookOpenCheck size={15} /> Voir pourquoi <ChevronDown size={14} /></button>
          {showWhy ? <div className="cvb-why-panel"><p>{active.reason}</p><span><ShieldCheck size={14} /> {active.candidateClaimIds.length} fait{active.candidateClaimIds.length > 1 ? "s" : ""} candidat confirmé{active.candidateClaimIds.length > 1 ? "s" : ""}</span><span><FileSearch size={14} /> {active.companyClaimIds.length ? `${active.companyClaimIds.length} preuve(s) cible consultable(s)` : "Aucune donnée entreprise injectée dans le CV"}</span></div> : null}
          {active.status === "open" ? <div className="cvb-suggestion-actions"><button type="button" className="is-primary" onClick={() => onDecision(active, editing ? "modify" : "accept", editing ? text : undefined)} disabled={busy || !active.applicable}>{busy ? <LoaderCircle className="is-spinning" /> : <Check />} {editing ? "Enregistrer" : "Accepter"}</button><button type="button" onClick={() => setEditing((value) => !value)} disabled={busy}><Pencil /> {editing ? "Annuler" : "Modifier"}</button><button type="button" onClick={() => onDecision(active, "reject")} disabled={busy}><X /> Rejeter</button></div> : <p className={`cvb-decision-state is-${active.status}`}><CheckCircle2 size={17} /> {statusLabels[active.status]} · cette décision reste réversible.</p>}
        </>}
      </section> : <p className="cvb-coach-empty">Aucune priorité disponible.</p>}
    </aside>
  );
}

function ClaimInspector({ result, profile, suggestions, onClose }: { result: MatchResult | null; profile: CandidateProfile | null; suggestions: CvSuggestion[]; onClose: () => void }) {
  const dialogRef = useDialogFocus<HTMLDivElement>(onClose);
  const candidateIds = new Set(suggestions.flatMap((suggestion) => suggestion.candidateClaimIds));
  const candidateClaims = profile ? [...profile.confirmedSkills, ...profile.attestedClaims, ...profile.experiences.flatMap((experience) => [...experience.claims, ...experience.achievements])].filter((claim) => claim.status === "confirmed" && candidateIds.has(claim.id)) : [];
  return <div ref={dialogRef as React.RefObject<HTMLDivElement>} className="cvb-proof-drawer" role="dialog" aria-modal="true" aria-labelledby="cvb-proof-title"><div className="cvb-proof-drawer-head"><div><span>Traçabilité</span><h2 id="cvb-proof-title">Pourquoi cette variante ?</h2></div><button type="button" onClick={onClose} aria-label="Fermer les preuves"><X /></button></div><section><h3><ShieldCheck /> Faits candidat confirmés</h3><ul>{candidateClaims.map((claim) => <li key={claim.id}><span>Confirmé</span><p>{claim.value}</p><small>{claim.type} · source {claim.sourceSpan.section ?? "CV"}</small></li>)}</ul></section><section><h3><Building2 /> Activité et capacités de la cible</h3>{result?.evidence.length ? <ul>{result.evidence.map((claim) => <li key={claim.id}><span>{claim.status === "verified" ? "Confirmé" : claim.status === "historical" ? "Historique" : "À vérifier"}</span><p>{claim.value}</p><small>{claim.sourceType} · consulté le {new Date(claim.observedAt).toLocaleDateString("fr-FR")}</small>{claim.sourceUrl ? <a href={claim.sourceUrl} target="_blank" rel="noreferrer">Ouvrir la source ↗</a> : null}</li>)}</ul> : <p className="cvb-rail-empty">Aucune preuve entreprise disponible pour cette variante.</p>}</section><section><h3><CircleAlert /> Inconnues et limites</h3><ul>{(result?.unknowns ?? ["Aucune entreprise associée."]).map((item) => <li key={item}><span>Inconnu</span><p>{item}</p></li>)}</ul></section></div>;
}

function VersionCompare({ bundle, selectedId, onSelect, onRestore, onClose }: { bundle: CvBundle; selectedId: string | null; onSelect: (id: string) => void; onRestore: (id: string) => void; onClose: () => void }) {
  const dialogRef = useDialogFocus<HTMLElement>(onClose);
  const selected = bundle.variants.find((variant) => variant.id === selectedId) ?? bundle.variants[0];
  const current = bundle.activeVariant!;
  const selectedLines = selected.document.sections.flatMap((section) => section.lines.map((line) => line.text));
  const currentLines = current.document.sections.flatMap((section) => section.lines.map((line) => line.text));
  return <div className="cvb-modal-backdrop" role="presentation"><section ref={dialogRef} className="cvb-version-modal" role="dialog" aria-modal="true" aria-labelledby="cvb-version-title"><header><div><span>Historique immuable</span><h2 id="cvb-version-title">Comparer les versions</h2></div><button type="button" onClick={onClose} aria-label="Fermer"><X /></button></header><div className="cvb-version-list">{bundle.variants.map((variant) => <button type="button" key={variant.id} className={variant.id === selected.id ? "is-active" : ""} onClick={() => onSelect(variant.id)}><strong>Version {variant.version}</strong><small>{variant.changeSummary}</small><time>{new Date(variant.createdAt).toLocaleString("fr-FR")}</time></button>)}</div><div className="cvb-version-diff"><div><span>Version {selected.version}</span>{selectedLines.map((line) => <p key={`old-${line}`}>{currentLines.includes(line) ? "  " : "− "}{line}</p>)}</div><div><span>Version active · {current.version}</span>{currentLines.map((line) => <p key={`new-${line}`} className={selectedLines.includes(line) ? "" : "is-added"}>{selectedLines.includes(line) ? "  " : "+ "}{line}</p>)}</div></div><footer><button type="button" onClick={onClose}>Fermer</button><button type="button" className="is-primary" onClick={() => onRestore(selected.id)} disabled={selected.id === current.id}><RotateCcw size={16} /> Restaurer cette version</button></footer></section></div>;
}

function ExportValidationSummary({ bundle, layoutOverflow, onApprove, onExport, onClose, busy }: { bundle: CvBundle; layoutOverflow: boolean; onApprove: () => void; onExport: (format: "pdf" | "docx" | "text") => void; onClose: () => void; busy: boolean }) {
  useDialogFocus<HTMLElement>(onClose);
  const variant = bundle.activeVariant!;
  const openSuggestions = bundle.suggestions.filter((suggestion) => suggestion.status === "open").length;
  const contactMissing = !variant.document.contact.confirmed || (!variant.document.contact.email && !variant.document.contact.phone);
  const pdfOrderBlocked = ["professional", "minimal", "executive"].includes(variant.document.page.theme);
  const docxOrderBlocked = ["professional", "minimal", "executive"].includes(variant.document.page.theme);
  const blocking = [
    ...variant.assessment.blockingIssues,
    ...(openSuggestions ? [`${openSuggestions} suggestion(s) restent à décider.`] : []),
    ...(contactMissing ? ["Choisissez les coordonnées à afficher."] : []),
    ...(layoutOverflow ? ["Le contenu dépasse la page A4."] : [])
  ];
  return (
    <div className="cvb-modal-backdrop">
      <section className="cvb-validation-modal" role="dialog" aria-modal="true" aria-labelledby="cvb-validation-title">
        <header><div><span>Vérification finale</span><h2 id="cvb-validation-title">Avant d’envoyer votre CV</h2></div><button type="button" onClick={onClose} aria-label="Fermer"><X /></button></header>
        <div className="cvb-validation-summary">
          <div className={variant.assessment.blockingIssues.length ? "is-error" : "is-pass"}>{variant.assessment.blockingIssues.length ? <CircleAlert /> : <ShieldCheck />}<span><strong>Intégrité factuelle</strong><small>{variant.assessment.blockingIssues.length ? `${variant.assessment.blockingIssues.length} erreur(s) bloquante(s)` : "Chaque phrase est reliée à un fait confirmé"}</small></span></div>
          <div className={openSuggestions ? "is-error" : "is-pass"}>{openSuggestions ? <CircleAlert /> : <CheckCircle2 />}<span><strong>Décisions sur les suggestions</strong><small>{openSuggestions ? `${openSuggestions} suggestion(s) à accepter, modifier, rejeter ou ignorer` : "Chaque suggestion a reçu une décision"}</small></span></div>
          <div className={layoutOverflow || pdfOrderBlocked ? "is-error" : "is-pass"}>{layoutOverflow || pdfOrderBlocked ? <CircleAlert /> : <FileCheck2 />}<span><strong>Rendu et ordre de lecture</strong><small>{layoutOverflow ? "Le contenu dépasse la page A4 : réduisez ou masquez un bloc" : pdfOrderBlocked ? "Aperçu uniquement : l’ordre multi-colonnes diffère encore selon l’extracteur PDF" : docxOrderBlocked ? "PDF certifié ; utilisez un modèle linéaire pour le DOCX" : "PDF et DOCX structurés · texte sélectionnable · aucune source interne"}</small></span></div>
          <div className={contactMissing ? "is-error" : "is-pass"}><MessageSquareText /><span><strong>Coordonnées choisies</strong><small>{contactMissing ? "Choisissez un nom et au moins un moyen de contact" : "Coordonnées confirmées et exclues du ciblage"}</small></span></div>
        </div>
        {variant.assessment.warnings.filter((warning) => !contactMissing || !/coordonnées/i.test(warning)).length ? <div className="cvb-validation-warnings"><strong>Avertissements</strong>{variant.assessment.warnings.filter((warning) => !contactMissing || !/coordonnées/i.test(warning)).map((warning) => <p key={warning}><CircleAlert size={15} />{warning}</p>)}</div> : null}
        <footer>
          <button type="button" onClick={onClose}>Retour au CV</button>
          {variant.approvalStatus !== "approved"
            ? <button type="button" className="is-primary" onClick={onApprove} disabled={busy || blocking.length > 0}>{busy ? "Validation…" : "Valider cette version"}<Check size={16} /></button>
            : <><button type="button" onClick={() => onExport("text")} disabled={busy || blocking.length > 0}><Download size={16} /> Texte</button><button type="button" onClick={() => onExport("docx")} disabled={busy || blocking.length > 0 || docxOrderBlocked} title={docxOrderBlocked ? "Choisissez un modèle linéaire pour garantir l’ordre de lecture DOCX." : undefined}><FileCheck2 size={16} /> Télécharger le DOCX</button><button type="button" className="is-primary" onClick={() => onExport("pdf")} disabled={busy || blocking.length > 0 || pdfOrderBlocked}><FileText size={16} /> Ouvrir le PDF</button></>}
        </footer>
      </section>
    </div>
  );
}

function ContactEditor({ variant, busy, onSave, onClose }: { variant: CvVariant; busy: boolean; onSave: (value: { displayName: string; email: string | null; phone: string | null; location: string | null }) => void; onClose: () => void }) {
  useDialogFocus<HTMLElement>(onClose);
  const [displayName, setDisplayName] = useState(variant.document.displayName === "Profil candidat" ? "" : variant.document.displayName);
  const [email, setEmail] = useState(variant.document.contact.email ?? "");
  const [phone, setPhone] = useState(variant.document.contact.phone ?? "");
  const [location, setLocation] = useState(variant.document.contact.location ?? "Guadeloupe");
  const valid = displayName.trim().length >= 2 && Boolean(email.trim() || phone.trim());
  return <div className="cvb-modal-backdrop"><form className="cvb-contact-modal" role="dialog" aria-modal="true" aria-labelledby="cvb-contact-title" onSubmit={(event) => { event.preventDefault(); if (valid) onSave({ displayName: displayName.trim(), email: email.trim() || null, phone: phone.trim() || null, location: location.trim() || null }); }}><header><div><span>Choix privé</span><h2 id="cvb-contact-title">Coordonnées affichées sur ce CV</h2></div><button type="button" onClick={onClose} aria-label="Fermer"><X /></button></header><p>Ces informations servent uniquement au document exporté. Elles ne participent ni au ciblage ni au diagnostic.</p><div className="cvb-contact-fields"><label><span>Nom affiché</span><input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" placeholder="Ex. Camille Durand" required minLength={2} /></label><label><span>Adresse e-mail</span><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" placeholder="camille@exemple.fr" /></label><label><span>Téléphone</span><input value={phone} onChange={(event) => setPhone(event.target.value)} autoComplete="tel" placeholder="06 90 00 00 00" /></label><label><span>Localisation</span><input value={location} onChange={(event) => setLocation(event.target.value)} autoComplete="address-level1" placeholder="Guadeloupe" /></label></div><small>Renseignez au moins une adresse e-mail ou un téléphone.</small><footer><button type="button" onClick={onClose}>Annuler</button><button type="submit" className="is-primary" disabled={busy || !valid}>{busy ? "Enregistrement…" : "Confirmer ces coordonnées"}<Check size={16} /></button></footer></form></div>;
}

function confirmedClaims(profile: CandidateProfile | null) {
  if (!profile) return [];
  const claims = [
    ...profile.confirmedSkills,
    ...profile.tools,
    ...profile.languages,
    ...profile.attestedClaims,
    ...profile.experiences.flatMap((experience) => [...experience.claims, ...experience.achievements])
  ].filter((claim) => claim.status === "confirmed");
  return [...new Map(claims.map((claim) => [claim.id, claim])).values()];
}

function SectionContentEditor({ section, document, profile, busy, onSave, onStyle, onAddSection, onClose }: {
  section: CvDocumentSection;
  document: CvDocument;
  profile: CandidateProfile | null;
  busy: boolean;
  onSave: (value: { title: string; placement: "main" | "sidebar" | null; lines: Array<{ id: string; text: string; emphasis: "normal" | "strong" | "muted" }> }) => void;
  onStyle: (value: CvDocument["page"]) => void;
  onAddSection: (value: { type: CvDocumentSection["type"]; title: string; claimIds: string[] }) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(section.title);
  const [placement, setPlacement] = useState<"main" | "sidebar" | "auto">(section.placement ?? "auto");
  const [lines, setLines] = useState(section.lines.map((line) => ({ id: line.id, text: line.text, emphasis: line.emphasis })));
  const [theme, setTheme] = useState(document.page.theme);
  const [accent, setAccent] = useState(document.page.accent);
  const [density, setDensity] = useState(document.page.density);
  const [fontScale, setFontScale] = useState(document.page.fontScale);
  const [newSectionType, setNewSectionType] = useState<CvDocumentSection["type"]>("other");
  const [newSectionTitle, setNewSectionTitle] = useState("");
  const [selectedClaimIds, setSelectedClaimIds] = useState<string[]>([]);
  const claims = confirmedClaims(profile);
  const availableClaims = claims;
  const dirty = title !== section.title || placement !== (section.placement ?? "auto") || JSON.stringify(lines) !== JSON.stringify(section.lines.map((line) => ({ id: line.id, text: line.text, emphasis: line.emphasis })));
  return (
    <aside className="cvb-structure-editor" aria-label={`Édition de la section ${section.title}`}>
      <div className="cvb-editor-heading"><div><span>Édition structurée</span><strong>Modifiez sans perdre la traçabilité</strong></div><button type="button" onClick={onClose} aria-label="Fermer l’éditeur"><X size={18} /></button></div>
      <div className="cvb-editor-layout">
        <div className="cvb-editor-content">
          <label><span>Titre de la section</span><input value={title} maxLength={180} readOnly={section.type === "experience"} aria-describedby={section.type === "experience" ? "cvb-experience-title-help" : undefined} onChange={(event) => setTitle(event.target.value)} /></label>
          {section.type === "experience" ? <small id="cvb-experience-title-help">Intitulé confirmé : modifiez-le d’abord dans le profil maître pour conserver la traçabilité.</small> : null}
          <label><span>Zone du modèle professionnel</span><select value={placement} onChange={(event) => setPlacement(event.target.value as typeof placement)}><option value="auto">Automatique</option><option value="main">Colonne principale</option><option value="sidebar">Colonne latérale</option></select></label>
          <div className="cvb-editor-lines">
            {lines.map((line, index) => <div key={line.id} className="cvb-editor-line">
              <label><span>Contenu {index + 1}</span><textarea rows={3} value={line.text} maxLength={2_000} onChange={(event) => setLines((current) => current.map((item) => item.id === line.id ? { ...item, text: event.target.value } : item))} /></label>
              {section.lines.find((item) => item.id === line.id)?.missingEvidence.length ? <details className="cvb-missing-evidence"><summary><Lightbulb size={14} /> Questions pour renforcer cette phrase</summary><ul>{section.lines.find((item) => item.id === line.id)!.missingEvidence.map((evidence) => <li key={`${evidence.expectedType}:${evidence.question}`}><span>{evidence.expectedType}</span>{evidence.question}</li>)}</ul><small>Répondez seulement avec des faits que vous pouvez confirmer ; aucun chiffre n’est requis.</small></details> : null}
              <div><label><span>Accent</span><select value={line.emphasis} onChange={(event) => setLines((current) => current.map((item) => item.id === line.id ? { ...item, emphasis: event.target.value as typeof line.emphasis } : item))}><option value="normal">Normal</option><option value="strong">Fort</option><option value="muted">Secondaire</option></select></label><button type="button" onClick={() => setLines((current) => current.filter((item) => item.id !== line.id))} disabled={lines.length <= 1 || busy}><Trash2 size={15} /> Retirer</button></div>
            </div>)}
          </div>
          <p className="cvb-editor-truth"><ShieldCheck size={15} /> Les reformulations sont contrôlées contre les faits confirmés ; tout nouveau fait doit d’abord être ajouté au profil maître.</p>
          <button type="button" className="cvb-editor-save" disabled={busy || !dirty || !title.trim() || lines.some((line) => !line.text.trim())} onClick={() => onSave({ title: title.trim(), placement: placement === "auto" ? null : placement, lines: lines.map((line) => ({ ...line, text: line.text.trim() })) })}><Save size={16} /> {busy ? "Enregistrement…" : "Enregistrer la section"}</button>
        </div>
        <div className="cvb-editor-design">
          <div className="cvb-editor-subtitle"><Palette size={16} /><strong>Style du document</strong></div>
          <label><span>Modèle</span><select value={theme} onChange={(event) => setTheme(event.target.value as typeof theme)}><optgroup label="Catalogue premium">{cvTemplateCatalog.filter((item) => item.enabled && item.family === "premium").map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup><optgroup label="Classiques">{cvTemplateCatalog.filter((item) => item.enabled && item.family === "classic").map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</optgroup></select><small>{cvTemplateCatalog.find((item) => item.id === theme)?.description}</small></label>
          <label><span>Couleur d’accent</span><select value={accent} onChange={(event) => setAccent(event.target.value as typeof accent)}><option value="navy">Bleu marine</option><option value="forest">Vert profond</option><option value="slate">Ardoise</option><option value="burgundy">Bordeaux</option></select></label>
          <label><span>Densité</span><select value={density} onChange={(event) => setDensity(event.target.value as typeof density)}><option value="comfortable">Aérée</option><option value="compact">Compacte</option></select></label>
          <label><span>Taille du texte · {Math.round(fontScale * 100)} %</span><input type="range" min="0.85" max="1.2" step="0.05" value={fontScale} onChange={(event) => setFontScale(Number(event.target.value))} /></label>
          <button type="button" disabled={busy || (theme === document.page.theme && accent === document.page.accent && density === document.page.density && fontScale === document.page.fontScale)} onClick={() => onStyle({ ...document.page, format: "A4", theme, accent, density, fontScale })}>Appliquer le style</button>
          <details className="cvb-add-section">
            <summary><FilePlus2 size={16} /> Ajouter une section vérifiée</summary>
            <label><span>Type</span><select value={newSectionType} onChange={(event) => setNewSectionType(event.target.value as CvDocumentSection["type"])}><option value="experience">Expérience</option><option value="skills">Compétences</option><option value="tools">Outils</option><option value="languages">Langues</option><option value="education">Formation</option><option value="projects">Projets</option><option value="other">Autre</option></select></label>
            <label><span>Titre</span><input value={newSectionTitle} maxLength={180} placeholder="Ex. Projets sélectionnés" onChange={(event) => setNewSectionTitle(event.target.value)} /></label>
            <fieldset><legend>Faits confirmés à afficher</legend>{availableClaims.length ? availableClaims.slice(0, 20).map((claim: CandidateClaim) => <label key={claim.id}><input type="checkbox" checked={selectedClaimIds.includes(claim.id)} onChange={(event) => setSelectedClaimIds((current) => event.target.checked ? [...current, claim.id] : current.filter((id) => id !== claim.id))} /><span>{claim.value}</span></label>) : <p>Aucun fait confirmé n’est disponible.</p>}</fieldset>
            <button type="button" disabled={busy || !newSectionTitle.trim() || !selectedClaimIds.length} onClick={() => onAddSection({ type: newSectionType, title: newSectionTitle.trim(), claimIds: selectedClaimIds })}><Plus size={16} /> Ajouter au CV</button>
          </details>
        </div>
      </div>
    </aside>
  );
}

function ExportSuccessDialog({ result, artifacts, busy, tracked, canPreparePack, onTrack, onPreparePack, onClose }: { result: { printUrl?: string | null; downloadUrl?: string | null; format?: "pdf" | "docx" | "text" }; artifacts: GeneratedArtifact[]; busy: boolean; tracked: boolean; canPreparePack: boolean; onTrack: () => void; onPreparePack: () => void; onClose: () => void }) {
  useDialogFocus<HTMLElement>(onClose);
  return (
    <div className="cvb-modal-backdrop">
      <section className="cvb-export-success" role="dialog" aria-modal="true" aria-labelledby="cvb-success-title">
        <button className="cvb-modal-close" onClick={onClose} aria-label="Fermer"><X /></button>
        <span className="cvb-success-mark"><Check /></span>
        <p>CV prêt à envoyer</p>
        <h2 id="cvb-success-title">Votre version est fidèle, vérifiée et exportable.</h2>
        <div className="cvb-success-actions">
          {result.printUrl ? <a className="cvb-button cvb-button-primary" href={result.printUrl} target="_blank" rel="noreferrer"><FileText /> Ouvrir le PDF</a> : null}
          {result.downloadUrl ? <a className="cvb-button cvb-button-primary" href={result.downloadUrl}><Download /> Télécharger {result.format === "docx" ? "le DOCX" : "le texte"}</a> : null}
          {tracked ? <Link className="cvb-button cvb-button-quiet" href={"/emploi/candidatures" as Route}><CheckCircle2 /> Ouvrir mon suivi</Link> : <button className="cvb-button cvb-button-quiet" type="button" onClick={onTrack} disabled={busy}><Clock3 /> Ajouter au suivi</button>}
          {canPreparePack ? <button className="cvb-button cvb-button-quiet" type="button" onClick={onPreparePack} disabled={busy}><MessageSquareText /> Créer le message et la prochaine action</button> : null}
        </div>
        {artifacts.length
          ? <div className="cvb-application-pack">{artifacts.filter((artifact) => artifact.type !== "tailored_cv").map((artifact) => <article key={artifact.id}><span>{artifact.type === "outreach_draft" ? "Message d’approche · brouillon" : "Plan d’action · 7 jours"}</span><pre tabIndex={0} aria-label={artifact.type === "outreach_draft" ? "Contenu du message d’approche" : "Contenu du plan d’action sur sept jours"}>{artifact.content}</pre></article>)}</div>
          : <p className="cvb-success-note"><Clock3 size={15} /> Après l’export, préparez votre message puis datez votre relance. Rien ne sera envoyé automatiquement.</p>}
        <Link href="/emploi/cv" className="cvb-success-link">Retour aux variantes</Link>
      </section>
    </div>
  );
}

function MobileCvNavigation({ active, onChange }: { active: MobileView; onChange: (view: MobileView) => void }) {
  return <nav className="cvb-mobile-tabs" aria-label="Vues de l’atelier">{([{ id: "priorities", label: "Priorités", icon: ListChecks }, { id: "document", label: "CV", icon: FileText }, { id: "target", label: "Cible", icon: Target }, { id: "proofs", label: "Preuves", icon: ShieldCheck }] as const).map((item) => <button key={item.id} type="button" className={active === item.id ? "is-active" : ""} aria-current={active === item.id ? "page" : undefined} onClick={() => onChange(item.id)}><item.icon size={18} /><span>{item.label}</span></button>)}</nav>;
}

export function CvBoostWorkspaceView({ cvWorkspaceId }: { cvWorkspaceId: string }) {
  const [bundle, setBundle] = useState<CvBundle | null>(null);
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [result, setResult] = useState<MatchResult | null>(null);
  const [activeSuggestionId, setActiveSuggestionId] = useState<string | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<MobileView>("priorities");
  const [editingMode, setEditingMode] = useState<"edit" | "preview">("edit");
  const [zoom, setZoom] = useState(0.92);
  const [layoutOverflow, setLayoutOverflow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveState, setSaveState] = useState("Chargement…");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [proofsOpen, setProofsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [validationOpen, setValidationOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [lastUndoneId, setLastUndoneId] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<{ printUrl?: string | null; downloadUrl?: string | null; format?: "pdf" | "docx" | "text" } | null>(null);
  const [applicationTracked, setApplicationTracked] = useState(false);
  const [applicationArtifacts, setApplicationArtifacts] = useState<GeneratedArtifact[]>([]);

  useEffect(() => {
    let cancelled = false;
    async function fetchWorkspace() {
      const workspaceResponse = await fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}`);
      const loaded = await responseJson<CvBundle>(workspaceResponse);
      const [profileResponse, runResponse] = await Promise.all([
        fetch(`/api/v2/employment/profiles/${loaded.workspace.candidateProfileId}`),
        loaded.workspace.matchRunId ? fetch(`/api/v2/employment/runs/${loaded.workspace.matchRunId}`) : Promise.resolve(null)
      ]);
      const loadedProfile = profileResponse.ok ? (await profileResponse.json() as { profile: CandidateProfile }).profile : null;
      const run = runResponse?.ok ? await runResponse.json() as { results: MatchResult[] } : null;
      const loadedResult = run?.results.find((item) => item.id === loaded.workspace.matchResultId) ?? null;
      return { loaded, loadedProfile, loadedResult };
    }
    void fetchWorkspace().then(({ loaded, loadedProfile, loadedResult }) => {
      if (cancelled) return;
      setBundle(loaded);
      setProfile(loadedProfile);
      setResult(loadedResult);
      setActiveSuggestionId(loaded.suggestions.find((suggestion) => suggestion.status === "open")?.id ?? loaded.suggestions[0]?.id ?? null);
      setActiveSectionId(loaded.suggestions[0]?.targetSectionId ?? loaded.activeVariant?.document.sections[0]?.id ?? null);
      setCompareId(loaded.activeVariant?.id ?? null);
      setSaveState("Enregistré");
    }).catch((caught: unknown) => {
      if (cancelled) return;
      setError(caught instanceof Error ? caught.message : "Atelier introuvable.");
      setSaveState("Erreur de chargement");
    });
    return () => { cancelled = true; };
  }, [cvWorkspaceId]);

  const updateBundle = (next: CvBundle) => {
    setBundle(next);
    setSaveState(`Enregistré à ${new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`);
  };

  async function decideSuggestion(suggestion: CvSuggestion, action: "accept" | "modify" | "reject" | "ignore" | "continue_without_metric" | "confirm_clarification", text?: string) {
    if (!bundle?.activeVariant) return;
    setBusy(true); setError(""); setSaveState("Enregistrement…");
    try {
      const response = await fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}/suggestions/${suggestion.id}`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-decision") }, body: JSON.stringify({ action, expectedVariantId: bundle.activeVariant.id, ...(text ? { text } : {}) }) });
      const next = await responseJson<CvBundle>(response);
      updateBundle(next);
      setActiveSectionId(suggestion.targetSectionId);
      setToast(action === "reject" || action === "ignore" ? "Suggestion écartée. Le document n’a pas été modifié." : action === "continue_without_metric" ? "Vous continuez sans métrique inventée." : "Modification appliquée à une nouvelle version.");
      setTimeout(() => setToast(""), 6_000);
      setMobileView("document");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "La décision n’a pas été enregistrée."); setSaveState("Non enregistré"); }
    finally { setBusy(false); }
  }

  async function changeDocument(payload: Record<string, unknown>) {
    if (!bundle?.activeVariant) return false;
    setBusy(true); setError(""); setSaveState("Enregistrement…");
    try {
      const response = await fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}/document`, { method: "PATCH", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-document") }, body: JSON.stringify({ ...payload, expectedVariantId: bundle.activeVariant.id }) });
      updateBundle(await responseJson<CvBundle>(response));
      return true;
    } catch (caught) { setError(caught instanceof Error ? caught.message : "La mise en page n’a pas été enregistrée."); setSaveState("Non enregistré"); return false; }
    finally { setBusy(false); }
  }

  async function restoreVariant(targetVariantId: string, rememberCurrent = false) {
    if (!bundle?.activeVariant) return;
    setBusy(true); setError("");
    const currentId = bundle.activeVariant.id;
    try {
      const response = await fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}/rollback`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-rollback") }, body: JSON.stringify({ targetVariantId, expectedVariantId: currentId }) });
      const next = await responseJson<CvBundle>(response);
      updateBundle(next);
      if (rememberCurrent) setLastUndoneId(currentId);
      else setLastUndoneId(null);
      setCompareOpen(false);
      setToast("Version restaurée. Une nouvelle version réversible a été créée.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "La version n’a pas été restaurée."); }
    finally { setBusy(false); }
  }

  async function approve() {
    if (!bundle?.activeVariant) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}/approve`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-approve") }, body: JSON.stringify({ expectedVariantId: bundle.activeVariant.id }) });
      const next = await responseJson<CvBundle>(response);
      updateBundle(next);
      setToast("CV prêt à envoyer. Vous pouvez maintenant choisir votre format.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "La validation n’a pas abouti."); }
    finally { setBusy(false); }
  }

  async function prepareExport(format: "pdf" | "docx" | "text") {
    if (!bundle?.activeVariant) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/v2/employment/cv-workspaces/${cvWorkspaceId}/exports`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey(`cvb-export-${format}`) }, body: JSON.stringify({ expectedVariantId: bundle.activeVariant.id, format, layoutChecked: !layoutOverflow }) });
      const body = await responseJson<{ export: CvExport; printUrl: string | null; downloadUrl: string | null }>(response);
      setExportSuccess({ ...body, format });
      setApplicationTracked(false);
      setValidationOpen(false);
      if (format !== "pdf" && body.downloadUrl) window.location.assign(body.downloadUrl);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "L’export n’a pas abouti."); }
    finally { setBusy(false); }
  }

  async function prepareApplicationPack() {
    if (!bundle?.workspace.matchRunId || !bundle.workspace.matchResultId) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/v2/employment/runs/${bundle.workspace.matchRunId}/artifacts`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-application-pack") }, body: JSON.stringify({ resultId: bundle.workspace.matchResultId }) });
      const body = await responseJson<{ artifacts: GeneratedArtifact[] }>(response);
      setApplicationArtifacts(body.artifacts);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Les brouillons n’ont pas été créés."); }
    finally { setBusy(false); }
  }

  async function trackApplication() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/v2/employment/applications", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-application") }, body: JSON.stringify({ cvWorkspaceId }) });
      await responseJson<{ application: EmploymentApplication }>(response);
      setApplicationTracked(true);
      setToast("Candidature ajoutée à votre suivi privé.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "La candidature n’a pas été ajoutée au suivi."); }
    finally { setBusy(false); }
  }

  if (!bundle?.activeVariant) return <main className="cvb-loading"><LoaderCircle className="is-spinning" /><strong>Ouverture de votre atelier…</strong><p>{error || "Chargement du profil maître, de la cible et des versions."}</p></main>;
  const variant = bundle.activeVariant;
  const parent = variant.parentVariantId ? bundle.variants.find((item) => item.id === variant.parentVariantId) : null;
  const activeSection = variant.document.sections.find((section) => section.id === activeSectionId) ?? variant.document.sections[0];

  return (
    <main className="cvb-workspace-shell">
      <CvMissionHeader bundle={bundle} saveState={saveState} busy={busy} canRedo={Boolean(lastUndoneId)} onUndo={() => parent && void restoreVariant(parent.id, true)} onRedo={() => lastUndoneId && void restoreVariant(lastUndoneId)} onCompare={() => setCompareOpen(true)} onPreview={() => window.open(`/emploi/cv/${cvWorkspaceId}/impression?variant=${variant.id}`, "_blank", "noopener,noreferrer")} onValidate={() => setValidationOpen(true)} />
      <MobileCvNavigation active={mobileView} onChange={(view) => { setMobileView(view); if (view === "proofs") setProofsOpen(true); }} />
      <div className="cvb-workspace-grid">
        <div className={`cvb-mobile-view cvb-view-target${mobileView === "target" ? " is-mobile-active" : ""}`}><TargetContextRail workspace={bundle.workspace} result={result} profile={profile} suggestions={bundle.suggestions} onShowProofs={() => setProofsOpen(true)} /></div>
        <section className={`cvb-document-workbench cvb-mobile-view cvb-view-document${mobileView === "document" ? " is-mobile-active" : ""}`} aria-label="Document CV">
          <div className="cvb-document-toolbar"><div className="cvb-section-nav"><span>Sections</span>{[...variant.document.sections].sort((left, right) => left.order - right.order).map((section) => <button key={section.id} className={activeSectionId === section.id ? "is-active" : ""} onClick={() => setActiveSectionId(section.id)}>{section.title}</button>)}</div><div className="cvb-view-controls"><button type="button" className="cvb-contact-trigger" onClick={() => setContactOpen(true)}><MessageSquareText size={14} /><span>Coordonnées</span></button><div><button type="button" onClick={() => setEditingMode("edit")} className={editingMode === "edit" ? "is-active" : ""}>Édition</button><button type="button" onClick={() => setEditingMode("preview")} className={editingMode === "preview" ? "is-active" : ""}>Aperçu</button></div><button type="button" onClick={() => setZoom((value) => Math.max(0.72, value - 0.08))} aria-label="Réduire le zoom"><Minus /></button><span>{Math.round(zoom * 100)} %</span><button type="button" onClick={() => setZoom((value) => Math.min(1.12, value + 0.08))} aria-label="Augmenter le zoom"><Plus /></button></div></div>
          {editingMode === "edit" && activeSection ? <SectionContentEditor key={`${variant.id}:${activeSection.id}`} section={activeSection} document={variant.document} profile={profile} busy={busy} onSave={(value) => void changeDocument({ operation: "update_section", sectionId: activeSection.id, ...value })} onStyle={(page) => void changeDocument({ operation: "set_page", theme: page.theme, accent: page.accent, density: page.density, fontScale: page.fontScale })} onAddSection={(value) => void changeDocument({ operation: "add_claim_section", ...value })} onClose={() => setEditingMode("preview")} /> : null}
          <div className="cvb-paper-stage"><div className="cvb-paper-scaler" style={{ transform: `scale(${zoom})` }}><StructuredCvEditor document={variant.document} activeSectionId={activeSectionId} interactive={editingMode === "edit"} onSelectSection={setActiveSectionId} onToggleSection={(sectionId, included) => void changeDocument({ operation: "toggle_section", sectionId, included })} onMoveSection={(sectionId, direction) => void changeDocument({ operation: "move_section", sectionId, direction })} onLayoutStatus={setLayoutOverflow} /></div></div>
          <div className="cvb-document-footer"><span><Maximize2 size={14} /> Format A4 · aperçu identique à l’impression</span><span className={layoutOverflow ? "is-overflow" : ""}>{layoutOverflow ? <CircleAlert size={14} /> : <ShieldCheck size={14} />} {layoutOverflow ? "Débordement à corriger avant export" : variant.assessment.integrityStatus === "pass" ? "Intégrité et rendu vérifiés" : "Vérification requise"}</span></div>
        </section>
        <div className={`cvb-mobile-view cvb-view-priorities${mobileView === "priorities" ? " is-mobile-active" : ""}`}><SuggestionCoach key={activeSuggestionId ?? "initial"} suggestions={bundle.suggestions} activeId={activeSuggestionId} busy={busy} onSelect={(suggestion) => { setActiveSuggestionId(suggestion.id); setActiveSectionId(suggestion.targetSectionId); }} onDecision={(suggestion, action, text) => void decideSuggestion(suggestion, action, text)} /></div>
      </div>
      <div className="cvb-mobile-actionbar"><button type="button" onClick={() => parent && void restoreVariant(parent.id, true)} disabled={!parent}><Undo2 /> Annuler</button><button type="button" onClick={() => window.open(`/emploi/cv/${cvWorkspaceId}/impression?variant=${variant.id}`, "_blank", "noopener,noreferrer")}><Eye /> Aperçu</button><button type="button" className="is-primary" onClick={() => setValidationOpen(true)}>Continuer <ArrowRight /></button></div>
      {proofsOpen ? <ClaimInspector result={result} profile={profile} suggestions={bundle.suggestions} onClose={() => { setProofsOpen(false); if (mobileView === "proofs") setMobileView("priorities"); }} /> : null}
      {compareOpen ? <VersionCompare bundle={bundle} selectedId={compareId} onSelect={setCompareId} onRestore={(id) => void restoreVariant(id)} onClose={() => setCompareOpen(false)} /> : null}
      {validationOpen ? <ExportValidationSummary bundle={bundle} layoutOverflow={layoutOverflow} onApprove={() => void approve()} onExport={(format) => void prepareExport(format)} onClose={() => setValidationOpen(false)} busy={busy} /> : null}
      {contactOpen ? <ContactEditor variant={variant} busy={busy} onSave={(value) => { void changeDocument({ operation: "set_contact", ...value }).then((saved) => { if (saved) setContactOpen(false); }); }} onClose={() => setContactOpen(false)} /> : null}
      {toast ? <div className="cvb-toast" role="status" aria-live="polite"><CheckCircle2 /><span>{toast}</span>{parent ? <button type="button" onClick={() => void restoreVariant(parent.id, true)}>Annuler</button> : null}</div> : null}
      {error ? <div className="cvb-global-error" role="alert"><CircleAlert /><span>{error}</span><button onClick={() => setError("")} aria-label="Fermer l’erreur"><X /></button></div> : null}
      {exportSuccess ? <ExportSuccessDialog result={exportSuccess} artifacts={applicationArtifacts} busy={busy} tracked={applicationTracked} canPreparePack={Boolean(bundle.workspace.matchRunId && bundle.workspace.matchResultId)} onTrack={() => void trackApplication()} onPreparePack={() => void prepareApplicationPack()} onClose={() => setExportSuccess(null)} /> : null}
    </main>
  );
}
