"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowLeft, ArrowRight, BriefcaseBusiness, CheckCircle2, Clock3, FileText, LoaderCircle, Save, SearchCheck } from "lucide-react";
import type { EmploymentApplication } from "@/lib/guad-employment-contracts";

type ApiError = { error?: { message?: string } };
const statusLabels: Record<EmploymentApplication["status"], string> = {
  preparing: "À préparer",
  ready: "Prête à envoyer",
  sent: "Envoyée",
  interview: "Entretien",
  offer: "Proposition reçue",
  rejected: "Non retenue",
  withdrawn: "Retirée"
};

function requestKey() {
  return `application-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function responseJson<T>(response: Response) {
  const body = await response.json() as T & ApiError;
  if (!response.ok) throw new Error(body.error?.message ?? "Une erreur est survenue.");
  return body;
}

function localInputValue(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return shifted.toISOString().slice(0, 16);
}

function ApplicationCard({ application, onUpdate }: { application: EmploymentApplication; onUpdate: (application: EmploymentApplication) => void }) {
  const [note, setNote] = useState(application.note ?? "");
  const [nextActionAt, setNextActionAt] = useState(localInputValue(application.nextActionAt));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function update(patch: Partial<Pick<EmploymentApplication, "status" | "note" | "nextActionAt">>) {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/v2/employment/applications/${application.id}`, { method: "PATCH", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey() }, body: JSON.stringify(patch) });
      const body = await responseJson<{ application: EmploymentApplication }>(response);
      onUpdate(body.application);
      setNote(body.application.note ?? "");
      setNextActionAt(localInputValue(body.application.nextActionAt));
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Mise à jour impossible."); }
    finally { setBusy(false); }
  }

  return <article className="cvb-application-card">
    <header><div><span className={`is-${application.status}`}>{statusLabels[application.status]}</span><h2>{application.roleLabel ?? application.targetLabel}</h2><p>{application.companyName ?? "Sans entreprise associée"}</p></div><Link href={`/emploi/cv/${application.cvWorkspaceId}` as Route} aria-label={`Ouvrir le CV pour ${application.targetLabel}`}><FileText size={18} /><span>CV</span></Link></header>
    <div className="cvb-application-meta">
      <label><span>Étape</span><select value={application.status} disabled={busy} onChange={(event) => void update({ status: event.target.value as EmploymentApplication["status"] })}>{Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label><span>Prochaine action</span><input type="datetime-local" value={nextActionAt} onChange={(event) => setNextActionAt(event.target.value)} /></label>
    </div>
    <label className="cvb-application-note"><span>Note privée</span><textarea rows={3} maxLength={2_000} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Contact, retour reçu, éléments à préparer…" /></label>
    <footer><div>{application.appliedAt ? <span><CheckCircle2 size={15} /> Envoyée le {new Date(application.appliedAt).toLocaleDateString("fr-FR")}</span> : <span><Clock3 size={15} /> Aucun envoi déclaré</span>}{error ? <small role="alert">{error}</small> : null}</div><button type="button" disabled={busy || (note === (application.note ?? "") && nextActionAt === localInputValue(application.nextActionAt))} onClick={() => void update({ note: note.trim() || null, nextActionAt: nextActionAt ? new Date(nextActionAt).toISOString() : null })}>{busy ? <LoaderCircle className="is-spinning" /> : <Save size={15} />} Enregistrer</button></footer>
  </article>;
}

export function ApplicationTracker() {
  const [applications, setApplications] = useState<EmploymentApplication[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [referenceTime, setReferenceTime] = useState<number | null>(null);
  useEffect(() => {
    void fetch("/api/v2/employment/applications").then((response) => responseJson<{ applications: EmploymentApplication[] }>(response)).then((body) => { setApplications(body.applications); setReferenceTime(Date.now()); }).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Chargement impossible.")).finally(() => setLoading(false));
  }, []);
  const due = referenceTime === null ? 0 : applications.filter((item) => item.nextActionAt && Date.parse(item.nextActionAt) <= referenceTime && !["offer", "rejected", "withdrawn"].includes(item.status)).length;
  return <main className="cvb-applications-shell">
    <header className="cvb-applications-topbar"><Link href="/emploi"><ArrowLeft size={17} /> Espace Emploi</Link><Link href="/emploi/cv" className="cvb-button cvb-button-primary"><FileText size={17} /> Créer une variante</Link></header>
    <section className="cvb-applications-hero"><span className="cvb-kicker"><BriefcaseBusiness size={15} /> Suivi privé</span><h1>Mes candidatures</h1><p>Gardez une vue simple sur ce qui est prêt, envoyé et à relancer. GUAD ne contacte personne à votre place.</p><div><span><strong>{applications.length}</strong> candidature{applications.length > 1 ? "s" : ""}</span><span><strong>{applications.filter((item) => item.status === "sent").length}</strong> envoyée{applications.filter((item) => item.status === "sent").length > 1 ? "s" : ""}</span><span className={due ? "is-due" : ""}><strong>{due}</strong> action{due > 1 ? "s" : ""} à faire</span></div></section>
    {loading ? <div className="cvb-applications-state"><LoaderCircle className="is-spinning" /><p>Chargement de vos candidatures…</p></div> : error ? <div className="cvb-applications-state"><p role="alert">{error}</p></div> : applications.length ? <section className="cvb-applications-list" aria-label="Liste des candidatures">{applications.map((application) => <ApplicationCard key={application.id} application={application} onUpdate={(updated) => setApplications((current) => current.map((item) => item.id === updated.id ? updated : item))} />)}</section> : <section className="cvb-applications-empty"><SearchCheck /><h2>Votre suivi est encore vide</h2><p>Exportez une variante, puis ajoutez-la ici pour dater votre envoi et votre prochaine action.</p><Link href="/emploi/cv" className="cvb-button cvb-button-primary">Préparer mon premier CV <ArrowRight size={16} /></Link></section>}
  </main>;
}
