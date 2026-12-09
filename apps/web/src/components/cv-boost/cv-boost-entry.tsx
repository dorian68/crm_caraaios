"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Route } from "next";
import Link from "next/link";
import { ArrowRight, BriefcaseBusiness, Building2, Check, ChevronRight, FileCheck2, FileText, LockKeyhole, Search, ShieldCheck, Sparkles, Target, Upload } from "lucide-react";
import type { CandidateProfile, CvWorkspace, MatchResult, ProductSpec } from "@/lib/guad-employment-contracts";
import { CommercialFooter } from "@/components/cv-boost/commercial-pages";

type EntryStep = "start" | "importing" | "review" | "target";
type ApiError = { error?: { code?: string; message?: string } };

const referenceText = "Cheffe de projet digital. Coordination de projets numériques en Guadeloupe de 2021 à 2024. Gestion de projet, CRM, communication et marketing digital. Préférence Guadeloupe, hybride.";

function requestKey(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function responseJson<T>(response: Response): Promise<T> {
  const body = await response.json() as T & ApiError;
  if (!response.ok) throw new Error(body.error?.message ?? "Une erreur est survenue.");
  return body;
}

function JourneyStepper({ current }: { current: number }) {
  const labels = ["Mon parcours", "Ma cible", "Mon CV", "Prêt à envoyer"];
  return (
    <ol className="cvb-journey" aria-label="Étapes de l’Atelier CV">
      {labels.map((label, index) => (
        <li key={label} className={index < current ? "is-complete" : index === current ? "is-current" : ""} aria-current={index === current ? "step" : undefined}>
          <span>{index < current ? <Check size={14} /> : index + 1}</span>
          <strong>{label}</strong>
        </li>
      ))}
    </ol>
  );
}

export function CvBoostEntry() {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const workspaceBootstrapRef = useRef<Promise<void> | null>(null);
  const [step, setStep] = useState<EntryStep>("start");
  const [profile, setProfile] = useState<CandidateProfile | null>(null);
  const [productSpec, setProductSpec] = useState<ProductSpec | null>(null);
  const [sourceProductSpecId, setSourceProductSpecId] = useState<string | null>(null);
  const [results, setResults] = useState<MatchResult[]>([]);
  const [existing, setExisting] = useState<CvWorkspace[]>([]);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [role, setRole] = useState("Cheffe de projet digital");
  const [experiences, setExperiences] = useState("");
  const [targetMode, setTargetMode] = useState<"role" | "offer" | "company" | "manual">("role");
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);
  const [manualRole, setManualRole] = useState("");
  const [manualCompany, setManualCompany] = useState("");
  const [manualUrl, setManualUrl] = useState("");
  const [manualDescription, setManualDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const bootstrapWorkspace = useCallback(() => {
    if (!workspaceBootstrapRef.current) {
      workspaceBootstrapRef.current = fetch("/api/v2/employment/cv-workspaces")
        .then((response) => responseJson<{ workspaces: CvWorkspace[] }>(response))
        .then((body) => { setExisting(body.workspaces); })
        .catch(() => undefined);
    }
    return workspaceBootstrapRef.current;
  }, []);

  useEffect(() => {
    void bootstrapWorkspace();
  }, [bootstrapWorkspace]);

  const activeOffer = useMemo(() => results.find((result) => result.opportunityType === "confirmed_need" && !result.abstained) ?? null, [results]);
  const spontaneousCompany = useMemo(() => results.find((result) => !result.abstained && result.opportunityType === "documented_capability") ?? null, [results]);

  async function importCv(file?: File, text?: string) {
    setBusy(true);
    setError("");
    setStatus("Lecture du document et contrôle du format…");
    setStep("importing");
    try {
      await bootstrapWorkspace();
      const form = new FormData();
      if (file) form.set("file", file);
      else form.set("text", text ?? referenceText);
      form.set("retainDocument", "false");
      const response = await fetch("/api/v2/employment/profiles/import", { method: "POST", headers: { "Idempotency-Key": requestKey("cvb-import") }, body: form });
      const body = await responseJson<{ profile: CandidateProfile }>(response);
      setStatus("Extraction du parcours terminée · préparation de la vérification");
      setProfile(body.profile);
      // An extracted skill is only a candidate fact until the user confirms it.
      // Keeping every checkbox empty prevents passive confirmation by default.
      setSelectedSkillIds([]);
      setRole(text === referenceText ? "Cheffe de projet digital" : body.profile.preferences.targetRoles[0] ?? body.profile.roleHypotheses[0]?.label ?? "");
      setExperiences(body.profile.experiences.flatMap((experience) => experience.claims.map((claim) => claim.value)).join("\n"));
      setStep("review");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Le document n’a pas pu être lu.");
      setStep("start");
    } finally {
      setBusy(false);
    }
  }

  async function continueFromMaster(workspace: CvWorkspace) {
    setBusy(true);
    setError("");
    setStatus("Ouverture de votre profil maître confirmé…");
    try {
      const profileResponse = await fetch(`/api/v2/employment/profiles/${workspace.candidateProfileId}`);
      const loadedProfile = (await responseJson<{ profile: CandidateProfile }>(profileResponse)).profile;
      if (loadedProfile.confirmationStatus !== "confirmed") throw new Error("Ce profil doit être confirmé avant de créer une nouvelle variante.");
      let loadedResults: MatchResult[] = [];
      if (workspace.matchRunId) {
        const runResponse = await fetch(`/api/v2/employment/runs/${workspace.matchRunId}`);
        loadedResults = (await responseJson<{ results: MatchResult[] }>(runResponse)).results;
      }
      const company = loadedResults.find((result) => !result.abstained && result.opportunityType === "documented_capability") ?? null;
      setProfile(loadedProfile);
      setProductSpec(null);
      setSourceProductSpecId(workspace.productSpecId);
      setResults(loadedResults);
      setRole(loadedProfile.preferences.targetRoles[0] ?? loadedProfile.roleHypotheses[0]?.label ?? workspace.target.roleLabel ?? "");
      setExperiences(loadedProfile.experiences.flatMap((experience) => experience.claims.map((claim) => claim.value)).join("\n"));
      setSelectedResultId(company?.id ?? null);
      setTargetMode(company ? "company" : "role");
      setStatus("Profil maître retrouvé. Choisissez la cible de votre nouvelle variante.");
      setStep("target");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Le profil maître n’a pas pu être ouvert.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmProfile() {
    if (!profile || !role.trim()) return;
    setBusy(true);
    setError("");
    setStatus("Enregistrement de vos corrections…");
    try {
      const excludedSkillIds = profile.unconfirmedSkills.filter((claim) => !selectedSkillIds.includes(claim.id)).map((claim) => claim.id);
      const targetCommunes = profile.preferences.communes.filter((commune) => !/^guadeloupe$/iu.test(commune.trim()));
      const patchResponse = await fetch(`/api/v2/employment/profiles/${profile.id}`, { method: "PATCH", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-profile") }, body: JSON.stringify({ confirmedSkillIds: selectedSkillIds, excludedSkillIds, experienceClaims: experiences.split("\n").map((item) => item.trim()).filter(Boolean), targetRoles: [role.trim()], communes: targetCommunes, workModes: ["hybride"] }) });
      await responseJson<{ profile: CandidateProfile }>(patchResponse);
      setStatus("Confirmation du profil maître…");
      const confirmResponse = await fetch(`/api/v2/employment/profiles/${profile.id}/confirm`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-confirm") }, body: JSON.stringify({ scenario: "spontaneous_application", targetRoles: [role.trim()], communes: targetCommunes, workModes: ["hybride"] }) });
      const confirmed = await responseJson<{ profile: CandidateProfile; productSpec: ProductSpec }>(confirmResponse);
      setProfile(confirmed.profile);
      setProductSpec(confirmed.productSpec);
      setStatus("Exploration du marché guadeloupéen…");
      const runResponse = await fetch("/api/v2/employment/runs", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-run") }, body: JSON.stringify({ productSpecId: confirmed.productSpec.id }) });
      const runBody = await responseJson<{ run: { id: string }; results: MatchResult[] }>(runResponse);
      setResults(runBody.results);
      const company = runBody.results.find((result) => !result.abstained && result.opportunityType === "documented_capability") ?? null;
      setSelectedResultId(company?.id ?? null);
      setTargetMode(company ? "company" : "role");
      setStatus("Votre parcours est confirmé. Choisissez maintenant votre cible.");
      setStep("target");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "La confirmation n’a pas abouti.");
    } finally {
      setBusy(false);
    }
  }

  async function createWorkspace() {
    if (!profile) return;
    setBusy(true);
    setError("");
    setStatus("Création de votre première variante…");
    try {
      const result = targetMode === "offer" ? activeOffer : targetMode === "company" ? results.find((item) => item.id === selectedResultId) ?? spontaneousCompany : null;
      const manualTarget = targetMode === "manual" ? {
        roleLabel: manualRole.trim(),
        companyName: manualCompany.trim() || null,
        sourceUrl: manualUrl.trim() || null,
        sourceText: manualDescription.trim()
      } : undefined;
      const response = await fetch("/api/v2/employment/cv-workspaces", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey("cvb-workspace") }, body: JSON.stringify({ candidateProfileId: profile.id, productSpecId: productSpec?.id ?? sourceProductSpecId, matchRunId: result?.runId ?? null, matchResultId: result?.id ?? null, manualTarget }) });
      const body = await responseJson<{ workspace: CvWorkspace }>(response);
      router.push(`/emploi/cv/${body.workspace.id}` as Route);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "L’atelier n’a pas pu être créé.");
      setBusy(false);
    }
  }

  const currentStep = step === "target" ? 1 : 0;

  return (
    <main className="cvb-entry-shell">
      <header className="cvb-entry-topbar">
        <Link href="/" className="cvb-brand"><span>G</span><span><strong>GUAD CV Boost</strong><small>Atelier CV</small></span></Link>
        <Link href="/outils" className="cvb-back-link">Retour à l’espace Emploi <ChevronRight size={15} /></Link>
      </header>
      <div className="cvb-entry-content">
        <JourneyStepper current={currentStep} />

        {step === "start" || step === "importing" ? (
          <section className="cvb-entry-hero" aria-labelledby="cvb-entry-title">
            <div className="cvb-entry-copy">
              <span className="cvb-kicker"><Sparkles size={15} /> Atelier de candidature vérifiable</span>
              <h1 id="cvb-entry-title">Construisons un CV qui vous ressemble et répond à votre cible</h1>
              <p>Importez votre CV, confirmez les faits de votre parcours et obtenez trois améliorations ciblées — sans compétence, mission ni résultat inventé.</p>
              <div className="cvb-entry-actions">
                <input ref={fileRef} className="cvb-visually-hidden" type="file" accept=".pdf,.docx,.rtf,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/rtf,text/plain" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importCv(file); }} />
                <button className="cvb-button cvb-button-primary" type="button" onClick={() => fileRef.current?.click()} disabled={busy}><Upload size={18} /> Importer mon CV</button>
                {existing[0] ? <button className="cvb-button cvb-button-quiet" type="button" onClick={() => void continueFromMaster(existing[0])} disabled={busy}><FileCheck2 size={18} /> Partir de mon profil GUAD</button> : <button className="cvb-button cvb-button-quiet" type="button" onClick={() => void importCv(undefined, referenceText)} disabled={busy}><FileText size={18} /> Essayer avec un exemple anonymisé</button>}
              </div>
              <p className="cvb-format-note">PDF, DOCX, RTF ou TXT · 10 Mo maximum</p>
              <div className="cvb-privacy-note"><LockKeyhole size={18} /><span><strong>Votre CV reste privé.</strong> Le document source n’est pas conservé par défaut et les données sensibles inutiles sont retirées avant le ciblage.</span></div>
              {busy ? <div className="cvb-import-status" role="status" aria-live="polite"><span className="cvb-spinner" aria-hidden="true" /><div><strong>{status}</strong><small>Aucun pourcentage artificiel : cette étape se termine dès que le profil structuré est disponible.</small></div></div> : null}
              {error ? <p className="cvb-error" role="alert">{error}</p> : null}
            </div>
            <aside className="cvb-value-preview" aria-label="Ce que vous allez obtenir">
              <div className="cvb-preview-sheet">
                <span className="cvb-sheet-rule" />
                <strong>Votre parcours, mieux hiérarchisé</strong>
                <span /><span /><span className="is-short" />
                <em>3 priorités expliquées</em>
                <span /><span className="is-short" />
              </div>
              <ul>
                <li><ShieldCheck size={17} /><span><strong>Fidèle</strong> à vos faits confirmés</span></li>
                <li><Search size={17} /><span><strong>Ciblé</strong> avec les preuves du marché local</span></li>
                <li><ArrowRight size={17} /><span><strong>Actionnable</strong> jusqu’à votre prochaine démarche</span></li>
              </ul>
            </aside>
          </section>
        ) : null}

        {step === "start" && existing.length ? <section className="cvb-variant-library" aria-labelledby="cvb-variants-title"><header><div><span>Profil maître et variantes</span><h2 id="cvb-variants-title">Reprendre ou créer une cible</h2></div><small>{existing.length} variante{existing.length > 1 ? "s" : ""} privée{existing.length > 1 ? "s" : ""}</small></header><div>{existing.slice(0, 5).map((workspace) => <div className="cvb-variant-row" key={workspace.id}><Link href={`/emploi/cv/${workspace.id}` as Route}><span><strong>{workspace.target.label}</strong><small>{workspace.target.type === "spontaneous_company" ? "Candidature spontanée" : workspace.target.type === "active_offer" ? "Offre active vérifiée" : "Ciblage par rôle"} · modifié le {new Date(workspace.updatedAt).toLocaleDateString("fr-FR")}</small></span><ChevronRight /></Link><button type="button" onClick={() => void continueFromMaster(workspace)} disabled={busy}><Target size={16} /> Nouvelle cible</button></div>)}</div></section> : null}

        {step === "review" && profile ? (
          <section className="cvb-review-layout" aria-labelledby="cvb-review-title">
            <div className="cvb-review-heading"><span className="cvb-kicker"><ShieldCheck size={15} /> Rien n’est utilisé avant votre confirmation</span><h1 id="cvb-review-title">Vérifiez les faits de votre parcours</h1><p>Décochez une information à retirer ou corrigez-la. Vous gardez la maîtrise de chaque fait transmis à l’atelier.</p></div>
            <div className="cvb-fact-group">
              <div className="cvb-fact-title"><span>01</span><div><h2>Rôle et direction</h2><p>Le titre qui guidera la première variante.</p></div></div>
              <label className="cvb-field"><span>Rôle visé</span><input value={role} onChange={(event) => setRole(event.target.value)} /></label>
            </div>
            <div className="cvb-fact-group">
              <div className="cvb-fact-title"><span>02</span><div><h2>Compétences repérées</h2><p>Confirmez uniquement ce que vous savez réellement mobiliser.</p></div></div>
              <div className="cvb-claim-list">{profile.unconfirmedSkills.map((claim) => <label key={claim.id} className="cvb-claim-check"><input type="checkbox" checked={selectedSkillIds.includes(claim.id)} onChange={(event) => setSelectedSkillIds((current) => event.target.checked ? [...current, claim.id] : current.filter((id) => id !== claim.id))} /><span><strong>{claim.label}</strong><small>Extrait du CV · à confirmer</small></span></label>)}</div>
            </div>
            <div className="cvb-fact-group">
              <div className="cvb-fact-title"><span>03</span><div><h2>Expériences</h2><p>Une ligne par fait vérifiable. Aucun résultat ne sera ajouté automatiquement.</p></div></div>
              <label className="cvb-field"><span>Faits d’expérience</span><textarea rows={5} value={experiences} onChange={(event) => setExperiences(event.target.value)} /></label>
            </div>
            <div className="cvb-review-footer"><p><LockKeyhole size={16} /> Photo, âge, adresse exacte et attributs protégés ne participent pas au ciblage.</p><button className="cvb-button cvb-button-primary" type="button" onClick={() => void confirmProfile()} disabled={busy || !role.trim()}>{busy ? "Confirmation…" : "Confirmer mon parcours"}<ArrowRight size={17} /></button></div>
            {status ? <p className="cvb-live-status" role="status" aria-live="polite">{status}</p> : null}
            {error ? <p className="cvb-error" role="alert">{error}</p> : null}
          </section>
        ) : null}

        {step === "target" && profile ? (
          <section className="cvb-target-step" aria-labelledby="cvb-target-title">
            <div className="cvb-review-heading"><span className="cvb-kicker"><Check size={15} /> Parcours confirmé</span><h1 id="cvb-target-title">Quelle candidature préparez-vous ?</h1><p>Une nouvelle cible crée une variante : votre profil maître reste intact.</p></div>
            <div className="cvb-target-options">
              <button type="button" className={targetMode === "role" ? "is-selected" : ""} onClick={() => { setTargetMode("role"); setSelectedResultId(null); }}><BriefcaseBusiness /><span><strong>Un métier ou un rôle</strong><small>{role} · sans entreprise associée</small></span><i>{targetMode === "role" ? <Check /> : <ChevronRight />}</i></button>
              <button type="button" className={targetMode === "offer" ? "is-selected" : ""} onClick={() => activeOffer && setTargetMode("offer")} disabled={!activeOffer}><FileCheck2 /><span><strong>Une offre d’emploi</strong><small>{activeOffer ? `${activeOffer.companyName} · offre active vérifiée` : "Aucune offre active vérifiée dans les sources consultées"}</small></span><i>{targetMode === "offer" ? <Check /> : <ChevronRight />}</i></button>
              <button type="button" className={targetMode === "manual" ? "is-selected" : ""} onClick={() => { setTargetMode("manual"); setManualRole((current) => current || role); setSelectedResultId(null); }}><FileText /><span><strong>Une annonce que j’ai trouvée</strong><small>Collez son contenu pour mesurer la couverture de chaque exigence</small></span><i>{targetMode === "manual" ? <Check /> : <ChevronRight />}</i></button>
              <button type="button" className={targetMode === "company" ? "is-selected" : ""} onClick={() => spontaneousCompany && setTargetMode("company")} disabled={!spontaneousCompany}><Building2 /><span><strong>Une entreprise en candidature spontanée</strong><small>{spontaneousCompany ? `${spontaneousCompany.companyName} · activité documentée · consulté le ${new Date(spontaneousCompany.generatedAt).toLocaleDateString("fr-FR")}` : "Aucune activité d’entreprise suffisamment documentée"}</small></span><i>{targetMode === "company" ? <Check /> : <ChevronRight />}</i></button>
            </div>
            {targetMode === "company" && results.filter((result) => !result.abstained && result.opportunityType === "documented_capability").length > 1 ? <label className="cvb-field cvb-company-select"><span>Entreprise cible</span><select value={selectedResultId ?? ""} onChange={(event) => setSelectedResultId(event.target.value)}>{results.filter((result) => !result.abstained && result.opportunityType === "documented_capability").map((result) => <option value={result.id} key={result.id}>{result.companyName} · {result.commune ?? "Guadeloupe"}</option>)}</select></label> : null}
            {targetMode === "manual" ? <div className="cvb-manual-target" aria-label="Annonce fournie par vous">
              <div className="cvb-manual-target-grid">
                <label className="cvb-field"><span>Intitulé du poste *</span><input value={manualRole} onChange={(event) => setManualRole(event.target.value)} placeholder="Ex. Cheffe de projet digital" /></label>
                <label className="cvb-field"><span>Entreprise</span><input value={manualCompany} onChange={(event) => setManualCompany(event.target.value)} placeholder="Facultatif" /></label>
              </div>
              <label className="cvb-field"><span>Lien de l’annonce</span><input type="url" value={manualUrl} onChange={(event) => setManualUrl(event.target.value)} placeholder="https://… (facultatif)" /></label>
              <label className="cvb-field"><span>Contenu de l’annonce *</span><textarea rows={9} value={manualDescription} onChange={(event) => setManualDescription(event.target.value)} placeholder="Collez les missions, compétences, outils et prérequis indiqués dans l’annonce…" /></label>
              <small>{manualDescription.trim().length} caractères · 20 minimum</small>
            </div> : null}
            <div className="cvb-target-truth"><ShieldCheck size={18} /><div><strong>{targetMode === "manual" ? "Annonce fournie par vous · contenu non vérifié" : targetMode === "company" ? "Candidature spontanée · aucune offre active vérifiée" : targetMode === "offer" ? "Offre active vérifiée" : "Ciblage par rôle"}</strong><p>{targetMode === "manual" ? "GUAD comparera le texte à vos seuls faits confirmés. Une exigence absente restera explicitement absente : aucun niveau, diplôme ou outil ne sera inventé." : targetMode === "company" ? `GUAD utilisera les capacités documentées de l’entreprise sans affirmer qu’elle recrute${spontaneousCompany ? ` · sources consultées le ${new Date(spontaneousCompany.generatedAt).toLocaleDateString("fr-FR")}` : ""}.` : targetMode === "offer" ? "Le besoin de recrutement est rattaché à une source fraîche et correctement résolue." : "Les améliorations s’appuieront uniquement sur votre rôle et vos compétences confirmées."}</p></div></div>
            <div className="cvb-target-footer"><button className="cvb-button cvb-button-primary" type="button" onClick={() => void createWorkspace()} disabled={busy || (targetMode === "manual" && (manualRole.trim().length < 2 || manualDescription.trim().length < 20))}>{busy ? "Préparation…" : targetMode === "manual" ? "Analyser et booster mon CV" : "Booster mon CV"}<ArrowRight size={17} /></button></div>
            {status ? <p className="cvb-live-status" role="status" aria-live="polite">{status}</p> : null}
            {error ? <p className="cvb-error" role="alert">{error}</p> : null}
          </section>
        ) : null}
      </div>
      <CommercialFooter />
    </main>
  );
}
