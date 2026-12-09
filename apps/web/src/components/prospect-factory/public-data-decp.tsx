"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { PublicContractsResult } from "@/lib/decp-provider";
import styles from "./public-data-decp.module.css";

type SourceResult = { status: "ok"; data: PublicContractsResult } | { status: "unavailable"; error: string };
type Comparison = { siren: string; legacy: SourceResult; modern: SourceResult };
type ResponseBody = { comparison?: Comparison; error?: string };
const CURRENT_URL = "https://data.economie.gouv.fr/explore/dataset/decp-2022-marches-valides/";
const LEGACY_URL = "https://www.data.gouv.fr/datasets/deprecie-donnees-essentielles-de-la-commande-publique-donnees-enrichies";
const currency = (value: number | null | undefined) => value != null && Number.isFinite(value) ? new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 2 }).format(value) : "Non renseigné";
const date = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "Europe/Paris" }).format(new Date(value)) : "Non renseignée";

export function PublicDataDecp({ siren }: { siren?: string }) {
  return <PublicDataDecpForm key={siren ?? "manual"} initialSiren={siren ?? ""} />;
}

function PublicDataDecpForm({ initialSiren }: { initialSiren: string }) {
  const inputId = useId();
  const [siren, setSiren] = useState(initialSiren), [comparison, setComparison] = useState<Comparison | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState(""), [authRequired, setAuthRequired] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const requestId = useRef(0);
  useEffect(() => () => { activeRequest.current?.abort(); }, []);

  function changeSiren(value: string) {
    activeRequest.current?.abort(); requestId.current++;
    setSiren(value.replace(/\D/g, "").slice(0, 9)); setComparison(null); setError(""); setLoading(false); setAuthRequired(false);
  }
  async function consult() {
    if (!/^\d{9}$/.test(siren)) { setError("Renseignez un SIREN de 9 chiffres."); return; }
    activeRequest.current?.abort();
    const controller = new AbortController(), current = ++requestId.current;
    activeRequest.current = controller; setLoading(true); setError(""); setComparison(null); setAuthRequired(false);
    try {
      const response = await fetch(`/api/prospect-factory/crm/public-data/decp?${new URLSearchParams({ siren })}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json() as ResponseBody;
      if (controller.signal.aborted || current !== requestId.current) return;
      if (body.comparison && body.comparison.siren === siren) setComparison(body.comparison);
      if (!response.ok) { setAuthRequired(response.status === 401 || response.status === 403); throw new Error(body.error ?? "Les marchés n’ont pas pu être consultés."); }
      if (!body.comparison || body.comparison.siren !== siren) throw new Error("La réponse ne correspond pas à l’entreprise demandée. Réessayez.");
    } catch (failure) {
      if (!controller.signal.aborted && current === requestId.current) setError(failure instanceof Error ? failure.message : "Les marchés n’ont pas pu être consultés.");
    } finally { if (!controller.signal.aborted && current === requestId.current) setLoading(false); }
  }
  const modern = comparison?.modern.status === "ok" ? comparison.modern.data : null;
  const partial = modern && (modern.truncated || (modern.diagnostics?.rejectedRows ?? 0) > 0 || (modern.diagnostics?.conflictingMarkets ?? 0) > 0 || (modern.diagnostics?.invalidModifications ?? 0) > 0);
  return <section className={styles.panel} aria-labelledby={`${inputId}-title`}>
    <header><h2 id={`${inputId}-title`}>Marchés publics</h2><p>Consultez les marchés attribués à une entreprise et vérifiez les montants, les dates et les titulaires publiés.</p></header>
    <form className={styles.form} onSubmit={event => { event.preventDefault(); void consult(); }}>
      <label htmlFor={inputId}>SIREN<input id={inputId} value={siren} onChange={event => changeSiren(event.target.value)} inputMode="numeric" autoComplete="off" pattern="[0-9]{9}" minLength={9} maxLength={9} required placeholder="9 chiffres" /></label>
      <button type="submit" disabled={loading || siren.length !== 9}>Consulter les marchés récents</button>
    </form>
    {loading ? <p role="status">Consultation des sources officielles…</p> : null}
    {error ? <div className={styles.error} role="alert"><p>{error}</p>{authRequired ? <a href="/admin">Se connecter avec un accès administrateur</a> : null}</div> : null}
    {modern && modern.sourceStatus !== "unavailable" ? <div aria-live="polite">
      <div className={styles.summary}><strong>{modern.total} marché{modern.total > 1 ? "s" : ""} retenu{modern.total > 1 ? "s" : ""}</strong><span>SIREN {comparison?.siren}</span><a href={CURRENT_URL} target="_blank" rel="noopener noreferrer">Voir la source officielle ↗</a></div>
      {partial ? <p className={styles.notice}>Couverture partielle. Certains enregistrements sont exclus ou la lecture est limitée. Les résultats et montants ne permettent pas de conclure sur l’ensemble des marchés de cette entreprise.</p> : null}
      <p className={styles.explanation}>Les montants de base publiés peuvent être des forfaits ou des plafonds estimés. Ils ne prouvent pas un encaissement. Les modifications sont présentées séparément.</p>
      {modern.totalAmount != null ? <p>Montant de base publié, hors cotitularités : <strong>{currency(modern.totalAmount)}</strong></p> : null}
      {modern.sharedContractCount ? <p className={styles.notice}>{modern.sharedContractCount} marché{modern.sharedContractCount > 1 ? "s" : ""} en cotitularité : la part revenant à l’entreprise n’est pas publiée.</p> : null}
      {!modern.total ? <p>Aucun marché exploitable n’a été retrouvé dans cette source pour ce SIREN.</p> : <>
        <p className={styles.meta}>{Math.min(modern.contracts.length, 20)} marché{modern.contracts.length > 1 ? "s" : ""} affiché{modern.contracts.length > 1 ? "s" : ""} sur {modern.total} retenu{modern.total > 1 ? "s" : ""} · dernière notification : {date(modern.latestDate)}</p>
        <div className={styles.list}>{modern.contracts.slice(0, 20).map(contract => <article className={styles.contract} key={contract.id}>
          <h3>{contract.title}</h3>
          <dl><div><dt>Acheteur</dt><dd>{contract.buyer ?? (contract.buyerIdentifier ? `SIRET ${contract.buyerIdentifier}` : "Non renseigné")}</dd></div>
            <div><dt>Notification</dt><dd>{date(contract.date)}</dd></div><div><dt>Publication des données</dt><dd>{date(contract.publicationDate)}</dd></div>
            <div><dt>{contract.isJointAward ? "Montant global du marché" : "Montant de base publié"}</dt><dd>{currency(contract.publishedAmount ?? contract.amount)}</dd></div>
            {contract.durationMonths != null ? <div><dt>Durée publiée</dt><dd>{contract.durationMonths} mois</dd></div> : null}
          </dl>
          {contract.isJointAward ? <p className={styles.notice}>Cotitularité · part du titulaire inconnue.</p> : null}
          <p className={styles.meta}>Référence : {contract.nativeId ?? contract.id}</p>
          {contract.modificationCount ? <details><summary>{contract.modificationCount} modification{contract.modificationCount > 1 ? "s" : ""} publiée{contract.modificationCount > 1 ? "s" : ""}</summary><p>Ces montants ne sont pas ajoutés au montant de base affiché.</p><ul>{contract.modifications?.slice(0, 5).map(modification => <li key={modification.id}>Référence {modification.id} · notification : {date(modification.date)} · publication : {date(modification.publicationDate)} · montant modifié publié : {currency(modification.publishedAmount)}</li>)}</ul>{contract.modificationCount > 5 ? <p>Les cinq premières modifications sont affichées.</p> : null}</details> : null}
          <a href={CURRENT_URL} target="_blank" rel="noopener noreferrer">Source et provenance du marché ↗</a>
        </article>)}</div>
      </>}
    </div> : null}
    {comparison ? <details className={styles.archive}><summary>Ancienne source dépréciée</summary><p>Cette archive n’est plus maintenue depuis le 16 novembre 2023. Ses résultats restent séparés des marchés ci-dessus.</p>{comparison.legacy.status === "ok" ? <p>{comparison.legacy.data.total} marché{comparison.legacy.data.total > 1 ? "s" : ""} dans l’ancienne source · dernière notification renseignée : {date(comparison.legacy.data.latestDate)}</p> : <p>L’ancienne source est momentanément indisponible.</p>}<a href={LEGACY_URL} target="_blank" rel="noopener noreferrer">Consulter l’avis de dépréciation ↗</a></details> : null}
  </section>;
}
