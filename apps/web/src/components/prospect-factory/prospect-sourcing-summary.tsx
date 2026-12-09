"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SourcingRun } from "@/lib/prospect-sourcing-contract";
import styles from "./prospect-sourcing.module.css";

export const sourcingEndpoint = "/api/prospect-factory/crm/sourcing";
export const sourcingTerritories = {
  "971": "Guadeloupe",
  "972": "Martinique",
  "973": "Guyane",
  all: "Guadeloupe, Martinique et Guyane",
};
export const sourcingStates = {
  running: "Collecte à poursuivre",
  target_reached: "Objectif atteint",
  exhausted: "Source parcourue",
};
export const sourcingNumber = new Intl.NumberFormat("fr-FR");

export function sourcingDate(value: string) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed)
    ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "Europe/Paris" }).format(parsed)
    : value;
}

export async function sourcingApi<T>(path = "", init?: RequestInit): Promise<T> {
  const response = await fetch(sourcingEndpoint + path, {
    ...init,
    cache: "no-store",
    headers: { "content-type": "application/json", ...init?.headers },
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error("Ouvrez une session CRM pour accéder aux collectes.");
  }
  const data = await response.json();
  if (!response.ok) {
    throw new Error(typeof data.message === "string" ? data.message
      : typeof data.error === "string" ? data.error : "La collecte est indisponible.");
  }
  return data as T;
}

export function SourcingRunCounts({ run }: { run: SourcingRun }) {
  const value = (count: number) => sourcingNumber.format(count);
  return <dl className={styles.counters}>
    <div><dt>{run.noveltyPolicy ? "Nouvelles cibles" : "Dans la cible"}</dt><dd>{value(run.counts.target)} / {value(run.request.targetCount)}</dd></div>
    <div><dt>Cibles supplémentaires</dt><dd>{value(run.counts.surplus)}</dd></div>
    <div><dt>À vérifier</dt><dd>{value(run.counts.uncertain)}</dd></div>
    {run.counts.existing !== undefined ? <div><dt>Déjà dans le CRM</dt><dd>{value(run.counts.existing)}</dd></div> : null}
    <div><dt>Hors critères</dt><dd>{value(run.counts.outside)}</dd></div>
    <div><dt>Total conservé</dt><dd>{value(run.counts.total)}</dd></div>
  </dl>;
}

export function ProspectSourcingSummary({ refreshToken }: { refreshToken: string }) {
  const [result, setResult] = useState<{ runs?: SourcingRun[]; error?: string }>();

  useEffect(() => {
    const controller = new AbortController();
    void sourcingApi<{ runs: SourcingRun[] }>("", { signal: controller.signal }).then(({ runs }) => {
      if (!controller.signal.aborted) setResult({ runs });
    }).catch(() => {
      if (!controller.signal.aborted) setResult((previous) => ({
        runs: previous?.runs, error: "L’historique des collectes n’a pas pu être rechargé.",
      }));
    });
    return () => controller.abort();
  }, [refreshToken]);

  return <section className={styles.history} aria-labelledby="prospecting-sourcing-title">
    <header className={styles.heading}>
      <div>
        <h3 id="prospecting-sourcing-title">Sourcing des entreprises</h3>
        <p>Les résultats de collecte sont comptés séparément des prises de contact.</p>
      </div>
      <nav className={styles.historyLinks} aria-label="Accès aux dossiers de prospection">
        <Link href="/prospects/enrichment?preparationScope=pending#lots">Dossiers à traiter</Link>
        <Link href="/prospects?workspace=tracking&crmView=rows&crmStatus=to_qualify">Prospects CRM à qualifier</Link>
        <Link href="/prospects?workspace=tracking&crmView=emails&crmEmailTab=review">Brouillons à relire</Link>
        <Link href="/prospects/enrichment#sourcing">Toutes les collectes</Link>
      </nav>
    </header>
    {!result ? <p role="status" className={styles.muted}>Chargement des collectes…</p> : null}
    {result?.error ? <p className={styles.error} role="alert">{result.error}</p> : null}
    {result?.runs?.length === 0 ? <p className={styles.muted}>Aucune collecte enregistrée.</p> : null}
    {result?.runs?.length ? <ul className={styles.historyList}>
      {result.runs.slice(0, 5).map((run) => <li key={run.id}>
        <div className={styles.historyLabel}>
          <strong><Link href={`/prospects/enrichment?sourcingRun=${encodeURIComponent(run.id)}#sourcing`}>{run.request.name}</Link></strong>
          <small>{sourcingTerritories[run.request.territory]} · {sourcingDate(run.createdAt)} · {sourcingStates[run.state]}</small>
          <Link className={styles.collectiveQueueLink} href={`/prospects/enrichment?sourcingRun=${encodeURIComponent(run.id)}#lots`}
            aria-label={`Suivre la préparation de ${run.request.name}`}>Suivre la préparation</Link>
        </div>
        <SourcingRunCounts run={run} />
      </li>)}
    </ul> : null}
  </section>;
}
