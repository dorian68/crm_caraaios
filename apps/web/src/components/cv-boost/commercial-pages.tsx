"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowLeft, ArrowRight, Check, CircleAlert, Database, Download, FileText, LoaderCircle, LockKeyhole, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";

type PublicOffer = { available: boolean; displayPrice: string | null; amount: number | null; currency: string | null; interval: "day" | "week" | "month" | "year" | null; intervalCount: number | null; taxLabel: "TTC" | "HT + taxes" | null };
type Account = { authenticated: boolean; mode: string; plan: "free" | "pro"; billingConfigured: boolean; billingMode: "test" | "live"; canManageBilling: boolean; offer: PublicOffer };
type ProfileSummary = { id: string; confirmationStatus: "draft" | "awaiting_confirmation" | "confirmed" | "expired" | "deleted"; primaryRole: string; updatedAt: string; retentionDeadline: string };

function idempotencyKey() {
  return globalThis.crypto?.randomUUID?.() ?? `cvb-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function CommercialHeader() {
  return <header className="cvb-commercial-header"><Link href="/emploi"><ArrowLeft size={16} /> Espace Emploi</Link><nav aria-label="Navigation commerciale"><Link href={"/emploi/offres" as Route}>Offres</Link><Link href={"/emploi/aide" as Route}>Aide</Link><Link href={"/emploi/compte" as Route}>Compte</Link></nav></header>;
}

export function CommercialFooter() {
  return <footer className="cvb-commercial-footer"><span>GUAD Emploi</span><nav aria-label="Informations légales"><Link href={"/emploi/mentions-legales" as Route}>Mentions légales</Link><Link href={"/emploi/confidentialite" as Route}>Confidentialité</Link><Link href={"/emploi/conditions" as Route}>Conditions</Link><Link href={"/emploi/aide" as Route}>Aide</Link><Link href={"/emploi/offres" as Route}>Offres</Link></nav></footer>;
}

export function PricingPage({ signInUrl }: { signInUrl: string | null }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { void fetch("/api/v2/employment/account").then((response) => response.json()).then((body: { account?: Account }) => setAccount(body.account ?? null)); }, []);
  async function checkout() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/v2/employment/billing/checkout", { method: "POST", headers: { "Idempotency-Key": idempotencyKey() } });
      const body = await response.json() as { checkout?: { url?: string }; error?: { message?: string } };
      if (!response.ok || !body.checkout?.url) throw new Error(body.error?.message ?? "Paiement indisponible.");
      window.location.assign(body.checkout.url);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Paiement indisponible."); setBusy(false); }
  }
  return <main className="cvb-commercial-shell"><CommercialHeader /><section className="cvb-pricing-hero"><span className="cvb-kicker"><Sparkles size={15} /> Une offre lisible</span><h1>Commencez gratuitement.<br />Passez Pro quand l’usage le justifie.</h1><p>Aucun score d’embauche, aucune candidature envoyée automatiquement et aucun fait ajouté sans confirmation.</p></section><section className="cvb-pricing-grid" aria-label="Comparaison des offres"><article><span>Découverte</span><h2>Gratuit</h2><p className="cvb-price">0 €</p><ul><li><Check /> Import et profil maître</li><li><Check /> Une variante active</li><li><Check /> Ciblage par rôle ou annonce collée</li><li><Check /> Export texte et aperçu PDF</li><li><Check /> Suivi privé des candidatures</li></ul><Link className="cvb-button cvb-button-quiet" href="/emploi/cv">Créer mon CV <ArrowRight /></Link></article><article className="is-pro"><span>Usage régulier</span><h2>Pro</h2><p className="cvb-price">{account?.offer.displayPrice ?? "Tarif à configurer"}</p><ul><li><Check /> Variantes et historique étendus</li><li><Check /> Quatre modèles personnalisables</li><li><Check /> Exports PDF et DOCX</li><li><Check /> Ciblage marché et preuves GUAD</li><li><Check /> Support prioritaire</li></ul>{account?.plan === "pro" ? <Link className="cvb-button cvb-button-primary" href={"/emploi/compte" as Route}><ShieldCheck /> Offre active</Link> : account?.authenticated ? <button className="cvb-button cvb-button-primary" type="button" disabled={busy || !account.billingConfigured} onClick={() => void checkout()}>{busy ? <LoaderCircle className="is-spinning" /> : <LockKeyhole />} {account.billingConfigured ? "Choisir Pro" : "Paiement bientôt disponible"}</button> : signInUrl ? <a className="cvb-button cvb-button-primary" href={signInUrl}>Créer un compte <ArrowRight /></a> : <button className="cvb-button cvb-button-primary" type="button" disabled><LockKeyhole /> Compte requis</button>}{error ? <p className="cvb-commercial-error" role="alert"><CircleAlert /> {error}</p> : null}<small>{account?.offer.available ? "Ce tarif et sa périodicité proviennent du produit Stripe actif. Le récapitulatif final est présenté avant validation." : "Le paiement reste désactivé tant qu’un tarif récurrent vérifié n’est pas publié."}</small></article></section><CommercialFooter /></main>;
}

export function AccountPage({ signInUrl, paymentReturned = false }: { signInUrl: string | null; paymentReturned?: boolean }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dataAction, setDataAction] = useState<"export" | "delete" | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [error, setError] = useState("");
  const [dataMessage, setDataMessage] = useState("");
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const accountResponse = await fetch("/api/v2/employment/account");
        const accountBody = await accountResponse.json() as { account?: Account; error?: { message?: string } };
        if (!accountResponse.ok || !accountBody.account) throw new Error(accountBody.error?.message ?? "Le compte ne peut pas être chargé.");
        if (active) setAccount(accountBody.account);
        const profilesResponse = await fetch("/api/v2/employment/profiles");
        const profilesBody = await profilesResponse.json() as { profiles?: ProfileSummary[]; error?: { message?: string } };
        if (!profilesResponse.ok) throw new Error(profilesBody.error?.message ?? "Les données CV ne peuvent pas être chargées.");
        if (active) setProfiles(profilesBody.profiles ?? []);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "Le compte ne peut pas être chargé.");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!showDelete) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const dialog = document.querySelector<HTMLElement>(".cvb-delete-confirm");
    const focusableSelector = "button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault(); setShowDelete(false); setDeleteConfirmation("");
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const items = [...dialog.querySelectorAll<HTMLElement>(focusableSelector)].filter((item) => !item.hidden);
      if (!items.length) return;
      const first = items[0]; const last = items.at(-1)!;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = originalOverflow;
      previous?.focus();
    };
  }, [showDelete]);
  async function openBillingPortal() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/v2/employment/billing/portal", { method: "POST", headers: { "Idempotency-Key": idempotencyKey() } });
      const body = await response.json() as { portal?: { url?: string }; error?: { message?: string } };
      if (!response.ok || !body.portal?.url) throw new Error(body.error?.message ?? "Portail indisponible.");
      window.location.assign(body.portal.url);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Portail indisponible."); setBusy(false); }
  }

  async function exportPrivateData() {
    if (!profiles.length) return;
    setDataAction("export"); setError(""); setDataMessage("");
    try {
      const exportedProfiles: unknown[] = [];
      for (const profile of profiles) {
        const response = await fetch(`/api/v2/employment/export/${profile.id}`);
        const body = await response.json() as Record<string, unknown> & { error?: { message?: string } };
        if (!response.ok) throw new Error(body.error?.message ?? "L’export n’a pas pu être préparé.");
        exportedProfiles.push(body);
      }
      const payload = {
        format: "guad-employment-private-export-1",
        exportedAt: new Date().toISOString(),
        profileCount: exportedProfiles.length,
        sourceDocumentsIncluded: false,
        profiles: exportedProfiles
      };
      const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `guad-donnees-cv-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
      setDataMessage(`${exportedProfiles.length} profil${exportedProfiles.length > 1 ? "s" : ""} et leurs données associées ont été exportés.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "L’export n’a pas pu être préparé.");
    } finally { setDataAction(null); }
  }

  async function refreshProfiles() {
    const response = await fetch("/api/v2/employment/profiles");
    const body = await response.json() as { profiles?: ProfileSummary[] };
    if (response.ok) setProfiles(body.profiles ?? []);
  }

  async function deletePrivateData() {
    if (deleteConfirmation !== "SUPPRIMER" || !profiles.length) return;
    setDataAction("delete"); setError(""); setDataMessage("");
    const pendingProfiles = [...profiles];
    let deletedCount = 0;
    try {
      for (const profile of pendingProfiles) {
        const response = await fetch(`/api/v2/employment/profiles/${profile.id}`, { method: "DELETE", headers: { "Idempotency-Key": idempotencyKey() } });
        const body = await response.json() as { error?: { message?: string } };
        if (!response.ok) throw new Error(body.error?.message ?? "La suppression n’a pas abouti.");
        deletedCount += 1;
      }
      setProfiles([]); setShowDelete(false); setDeleteConfirmation("");
      setDataMessage("Toutes les données CV de cet espace ont été supprimées.");
    } catch (caught) {
      await refreshProfiles();
      const detail = caught instanceof Error ? caught.message : "La suppression n’a pas abouti.";
      setError(deletedCount ? `${deletedCount} profil(s) supprimé(s), puis l’opération s’est interrompue. ${detail}` : detail);
    } finally { setDataAction(null); }
  }

  return (
    <main className="cvb-commercial-shell">
      <CommercialHeader />
      <section className="cvb-account-panel">
        <span className="cvb-kicker"><ShieldCheck size={15} /> Espace privé</span>
        <h1>Mon compte</h1>
        {paymentReturned ? <p className="cvb-commercial-success" role="status"><Check /> Paiement reçu. L’activation apparaît dès confirmation sécurisée de Stripe.</p> : null}
        {loading ? <p className="cvb-account-loading"><LoaderCircle className="is-spinning" /> Vérification de la session et des données…</p> : account?.authenticated ? <>
          <div className="cvb-account-status"><span><strong>Session</strong>Compte authentifié</span><span><strong>Offre</strong>{account.plan === "pro" ? "Pro" : "Gratuite"}</span><span><strong>Paiement</strong>{account.billingConfigured ? account.billingMode === "live" ? "Activé" : "Mode test" : "Non activé ici"}</span></div>
          <div className="cvb-account-actions"><Link className="cvb-button cvb-button-primary" href="/emploi/cv"><FileText /> Mes variantes</Link><Link className="cvb-button cvb-button-quiet" href={"/emploi/candidatures" as Route}>Mes candidatures</Link>{account.canManageBilling ? <button className="cvb-button cvb-button-quiet" type="button" disabled={busy} onClick={() => void openBillingPortal()}>{busy ? <LoaderCircle className="is-spinning" /> : <LockKeyhole />} Gérer l’abonnement</button> : null}</div>
        </> : !loading && account ? <div className="cvb-account-anonymous"><LockKeyhole /><h2>Vous utilisez un espace anonyme privé</h2><p>Vos données restent liées à ce navigateur et expirent selon la durée de conservation affichée. Un compte est requis pour retrouver durablement votre travail sur plusieurs appareils.</p>{signInUrl ? <a className="cvb-button cvb-button-primary" href={signInUrl}>Créer ou ouvrir un compte</a> : <p className="cvb-commercial-notice">La connexion n’est pas encore activée sur cet environnement.</p>}</div> : null}

        {!loading ? <section className="cvb-data-panel" aria-labelledby="cvb-data-title">
          <header><span><Database size={18} /><span><strong id="cvb-data-title">Mes données CV</strong><small>{profiles.length ? `${profiles.length} profil${profiles.length > 1 ? "s" : ""} actif${profiles.length > 1 ? "s" : ""} dans cet espace privé` : "Aucun profil CV actif dans cet espace"}</small></span></span><Link href={"/emploi/confidentialite" as Route}>Comprendre la conservation</Link></header>
          {profiles.length ? <ul>{profiles.map((profile) => <li key={profile.id}><span><strong>{profile.primaryRole}</strong><small>{profile.confirmationStatus === "confirmed" ? "Parcours confirmé" : "Profil importé · à confirmer"} · conservation prévue jusqu’au {new Date(profile.retentionDeadline).toLocaleDateString("fr-FR")}</small></span><span>Mis à jour le {new Date(profile.updatedAt).toLocaleDateString("fr-FR")}</span></li>)}</ul> : <p className="cvb-data-empty">Lorsque vous importerez un CV, vous pourrez ici exporter ou supprimer toutes les données associées.</p>}
          <div className="cvb-data-actions"><button className="cvb-button cvb-button-quiet" type="button" onClick={() => void exportPrivateData()} disabled={!profiles.length || dataAction !== null}>{dataAction === "export" ? <LoaderCircle className="is-spinning" /> : <Download />} Exporter mes données</button><button className="cvb-button cvb-button-danger" type="button" onClick={() => setShowDelete(true)} disabled={!profiles.length || dataAction !== null}><Trash2 /> Supprimer mes données CV</button></div>
          <p className="cvb-data-footnote"><ShieldCheck size={15} /> L’export JSON n’inclut jamais le document source. La suppression efface les profils, variantes, preuves et candidatures associés ; elle ne résilie pas un éventuel abonnement.</p>
        </section> : null}

        {showDelete ? <div className="cvb-delete-confirm" role="dialog" aria-modal="true" aria-labelledby="cvb-delete-title">
          <div className="cvb-delete-card"><button className="cvb-delete-close" type="button" onClick={() => { setShowDelete(false); setDeleteConfirmation(""); }} aria-label="Fermer"><X /></button><span className="cvb-delete-icon"><Trash2 /></span><h2 id="cvb-delete-title">Supprimer toutes vos données CV ?</h2><p>Cette action efface définitivement {profiles.length} profil{profiles.length > 1 ? "s" : ""}, leurs variantes, exports, preuves et candidatures dans cet espace. Téléchargez d’abord votre archive si nécessaire.</p><label><span>Tapez <strong>SUPPRIMER</strong> pour confirmer</span><input autoFocus value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} autoComplete="off" /></label><div><button className="cvb-button cvb-button-quiet" type="button" onClick={() => { setShowDelete(false); setDeleteConfirmation(""); }} disabled={dataAction !== null}>Annuler</button><button className="cvb-button cvb-button-danger" type="button" onClick={() => void deletePrivateData()} disabled={deleteConfirmation !== "SUPPRIMER" || dataAction !== null}>{dataAction === "delete" ? <LoaderCircle className="is-spinning" /> : <Trash2 />} Supprimer définitivement</button></div><small>Votre abonnement, s’il existe, reste géré séparément depuis le portail de facturation.</small></div>
        </div> : null}
        {dataMessage ? <p className="cvb-commercial-success" role="status"><Check /> {dataMessage}</p> : null}
        {error ? <p className="cvb-commercial-error" role="alert"><CircleAlert /> {error}</p> : null}
      </section>
      <CommercialFooter />
    </main>
  );
}
