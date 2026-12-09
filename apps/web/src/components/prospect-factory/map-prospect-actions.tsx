"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useRef, useState } from "react";
import { ExternalLink, LoaderCircle, Plus } from "lucide-react";
import { fetchProspectCrmJson, ProspectCrmAccessError } from "@/lib/prospect-factory-crm-client";
import type { TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import { ProspectCrmSignIn } from "./prospect-crm-sign-in";
import { ProspectWebEnrichment } from "./prospect-web-enrichment";
import styles from "./prospect-web-enrichment.module.css";

type Result = { prospect: TrackedProspect | null; href: string | null };

export function MapProspectActions({ siren, siret, companyName }: { siren: string; siret?: string; companyName: string }) {
  const [account, setAccount] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const pending = useRef<Promise<TrackedProspect> | null>(null);
  const needsSignIn = error instanceof ProspectCrmAccessError && error.status === 401;

  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({ siren });
    if (siret) params.set("siret", siret);
    void fetch(`/api/prospect-factory/crm/map-prospects?${params}`, { signal: abort.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) return;
        const result = await response.json() as Result;
        if (!abort.signal.aborted) setAccount(result);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [siren, siret]);

  async function ensureProspect(): Promise<TrackedProspect> {
    if (account?.prospect) return account.prospect;
    if (pending.current) return pending.current;
    setBusy(true);
    setError(null);
    const task = (async () => {
      const fallback = "L’ajout au CRM n’a pas abouti.";
      const result = await fetchProspectCrmJson<Result>("/api/prospect-factory/crm/map-prospects", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siren, ...(siret ? { siret } : {}) })
      }, fallback);
      if (!result.prospect) throw new Error(fallback);
      setAccount(result);
      return result.prospect;
    })();
    pending.current = task;
    try { return await task; }
    finally { setBusy(false); pending.current = null; }
  }

  async function addProspect() {
    try { await ensureProspect(); }
    catch (caught) { setError(caught instanceof Error ? caught : new Error("Ajout impossible.")); }
  }

  return <div className={styles.mapActions} data-testid="map-crm-actions">
    <div className={styles.actions}>
      {account?.prospect && account.href
        ? <Link className="button primary" href={account.href as Route}>Ouvrir dans le CRM <ExternalLink size={15} aria-hidden="true" /></Link>
        : <button className="button primary" type="button" disabled={busy || needsSignIn} onClick={() => void addProspect()}>{busy ? <LoaderCircle size={15} className={styles.spin} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />} Ajouter au CRM</button>}
      <ProspectWebEnrichment mode="contacts" activityKey={`siren:${siren}`} companyName={companyName} prospectId={account?.prospect?.id} ensureProspect={ensureProspect} onApplied={prospect => setAccount(current => current ? { ...current, prospect } : current)} />
    </div>
    {needsSignIn ? <ProspectCrmSignIn submitLabel="Se connecter et ajouter au CRM" onSignedIn={() => void addProspect()} /> : null}
    {error && !needsSignIn ? <p className={styles.error} role="alert">{error.message} {error instanceof ProspectCrmAccessError
      ? <Link href="/prospects?workspace=tracking" target="_blank" rel="noopener noreferrer">Vérifier l’accès au CRM</Link>
      : null}</p> : null}
    <span className={styles.srOnly} aria-live="polite">{account?.prospect ? "Prospect enregistré dans le CRM." : ""}</span>
  </div>;
}
