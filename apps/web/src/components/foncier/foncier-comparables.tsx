"use client";

import { useEffect, useState } from "react";
import type { FoncierSource, FoncierTransaction } from "@/lib/foncier-contract";
import { euro, matchNames, safePublicUrl, sourceDate, sourceState } from "./foncier-presentation";
import styles from "./foncier-workspace.module.css";

function deliveryDate(value: unknown) {
  if (typeof value !== "string" || !value) return "non renseignée";
  return /^(?:\d{8}|\d{4}-\d{2}-\d{2}(?:T.*)?)$/.test(value) ? sourceDate(value) : value;
}

export function FoncierComparables({ communeCode, parcelId, active }: { communeCode: string; parcelId: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("commune");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ transactions: FoncierTransaction[]; total: number; limit?: number; sources?: FoncierSource[]; mixedDeliveries?: boolean; limitation?: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retry, setRetry] = useState(0);
  const invalidRange = Boolean(from && to && from > to);
  useEffect(() => {
    if (!active || !open) return;
    if (invalidRange) { queueMicrotask(() => setLoading(false)); return; }
    const controller = new AbortController();
    const params = new URLSearchParams({ commune: communeCode, limit: "20", offset: String(offset) });
    if (scope === "parcel") params.set("parcelId", parcelId);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    queueMicrotask(() => { if (!controller.signal.aborted) { setLoading(true); setError(null); } });
    void fetch(`/api/foncier/transactions?${params}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Chargement des transactions impossible.");
      if (!controller.signal.aborted) setData(result);
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, open, communeCode, parcelId, scope, from, to, offset, retry, invalidRange]);
  return <details className={`panel-section ${styles.observations}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Transactions comparables</summary>
    <div className="filter-grid">
      <label className="filter-row"><span className="label">Périmètre des transactions</span><select className="input" value={scope} onChange={event => { setScope(event.target.value); setOffset(0); }}><option value="commune">Même commune</option><option value="parcel">Cette parcelle</option></select></label>
      <label className="filter-row"><span className="label">Mutations à partir du</span><input className="input" type="date" value={from} max={to || undefined} onChange={event => { setFrom(event.target.value); setOffset(0); }} /></label>
      <label className="filter-row"><span className="label">Mutations jusqu’au</span><input className="input" type="date" value={to} min={from || undefined} onChange={event => { setTo(event.target.value); setOffset(0); }} /></label>
    </div>
    {invalidRange ? <p className={styles.error} role="alert">La date de fin doit être postérieure ou égale à la date de début.</p> : null}
    {loading ? <p className="small muted" role="status">Chargement des transactions…</p> : null}
    {error ? <p className={styles.error} role="alert">{error} <button type="button" className={styles.textButton} onClick={() => setRetry(value => value + 1)}>Réessayer les transactions</button></p> : null}
    {data && !error && !invalidRange && (data.limitation || data.mixedDeliveries) ? <p className={styles.note} role="status">{data.limitation || "Plusieurs livraisons sont présentes ; le total compte des observations par livraison. Une même mutation peut apparaître dans plusieurs livraisons."}</p> : null}
    {data && !error && !invalidRange ? <section className={styles.sources} aria-label="Couverture DVF">{data.sources?.length ? data.sources.map(source => <article key={source.code}>
      <strong>Couverture des transactions DVF</strong><span>{sourceState(source.status, source.completeness)}</span>
      <small>Millésime publié : {source.vintage || "non renseigné"} · import : {sourceDate(source.importedAt)}</small>
      {source.limitation ? <p>{source.limitation}</p> : null}
      {safePublicUrl(source.catalogUrl) ? <a href={source.catalogUrl} target="_blank" rel="noreferrer">Catalogue DVF et provenance ↗</a> : null}
    </article>) : <p className="small muted">Couverture DVF non renseignée pour ces résultats.</p>}</section> : null}
    {data && !error && !invalidRange ? data.transactions.length ? <><ul className={styles.observationList}>{data.transactions.map(transaction => {
      const sourceYear = String(transaction.properties.source_year ?? "");
      const year = /^\d{4}$/.test(sourceYear) ? sourceYear : "non renseigné";
      const publishedAt = transaction.properties.delivery ?? data.sources?.find(source => source.code === "dvf")?.vintage;
      return <li key={`${transaction.versionId}:${transaction.id}`}>
        <strong>{sourceDate(transaction.date)} · {transaction.nature || "Nature non renseignée"}</strong>
        <p>Valeur de la mutation : {euro(transaction.valueEur)}</p>
        <p>{transaction.parcelIds.length > 1 ? `${transaction.parcelIds.length} parcelles concernées ; le montant n’est pas réparti entre elles.` : "Montant de la mutation enregistrée, sans estimation de valeur actuelle."}</p>
        <small>Rapprochement : {matchNames[transaction.matchQuality] || transaction.matchQuality}</small>
        <small>Millésime : {year} · livraison : {deliveryDate(publishedAt)}</small>
        <details className={styles.raw}><summary>Références de la mutation</summary>
          <p>Mutation source : {String(transaction.properties.source_mutation_id ?? transaction.id)}</p>
          <p>Livraison source : {String(transaction.properties.delivery_id ?? "non renseignée")}</p>
          <p>Version interne : {transaction.versionId}</p>
        </details>
      </li>;
    })}</ul><div className={styles.pagination}><button type="button" className="button" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 20))}>Transactions précédentes</button><span>{offset + 1}–{offset + data.transactions.length} / {data.total}{data.mixedDeliveries ? " observations" : ""}</span><button type="button" className="button" disabled={offset + data.transactions.length >= data.total || loading} onClick={() => setOffset(offset + 20)}>Transactions suivantes</button></div></> : <p className="small muted">Aucune transaction consultable pour ces critères dans les livraisons publiées. Vérifier la couverture DVF.</p> : null}
    <p className={styles.note}>Une mutation ancienne ne renseigne ni le propriétaire actuel ni la disponibilité à la vente.</p>
  </details>;
}
