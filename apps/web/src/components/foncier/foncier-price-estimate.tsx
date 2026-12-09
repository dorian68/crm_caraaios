"use client";

import { useEffect, useState } from "react";
import type { FoncierPriceLandCulture, FoncierPriceResult } from "@/lib/foncier-price-contract";
import { area, safePublicUrl, sourceDate } from "./foncier-presentation";
import styles from "./foncier-workspace.module.css";

const markets: Record<FoncierPriceLandCulture, string> = { AB: "Terrain à bâtir (AB)", T: "Terres (T)", P: "Prés (P)", S: "Sols (S)" };
const statusNames: Record<FoncierPriceResult["status"], string> = { available: "Estimation disponible", insufficient_data: "Ventes comparables insuffisantes", data_not_loaded: "Transactions non chargées", configuration_required: "Données de marché indisponibles", inconsistent_data: "Données de marché à vérifier" };
const statusDescriptions = { data_not_loaded: "Les transactions nécessaires ne sont pas chargées pour cette commune.", configuration_required: "Les données nécessaires à l’estimation sont indisponibles sur ce périmètre.", inconsistent_data: "Les données disponibles ne permettent pas de calculer un prix fiable." };
const indicativePrice = (value: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumSignificantDigits: 3 }).format(value);
const sourcePrice = (value: number) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);
function comparableName(segment: string) {
  if (segment === "apartment") return "Appartement";
  const culture = segment.replace(/^land[_:]/, "");
  return Object.prototype.hasOwnProperty.call(markets, culture) ? markets[culture as FoncierPriceLandCulture] : "Terrain";
}

type Props = { communeCode: string; communeName: string; declaredAreaM2: number | null; geometricAreaM2: number | null; active: boolean; initialAssetType?: "land" | "apartment"; parcelContext?: boolean };

export function FoncierPriceEstimate({ communeCode, communeName, declaredAreaM2, geometricAreaM2, active, initialAssetType = "land", parcelContext = false }: Props) {
  const baseline = declaredAreaM2 != null && declaredAreaM2 > 0 ? declaredAreaM2 : geometricAreaM2;
  const [open, setOpen] = useState(false);
  const [assetType, setAssetType] = useState<"land" | "apartment">(initialAssetType);
  const [landCulture, setLandCulture] = useState<FoncierPriceLandCulture | "">("");
  const [landSurface, setLandSurface] = useState(() => baseline != null && Number.isFinite(baseline) && baseline > 0 ? String(Math.round(baseline * 10) / 10) : "");
  const [landEdited, setLandEdited] = useState(false);
  const [apartmentSurface, setApartmentSurface] = useState("");
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<{ key: string; result: FoncierPriceResult } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [submittedKey, setSubmittedKey] = useState<string | null>(null);
  const surface = assetType === "land" ? landSurface : apartmentSurface;
  const numericSurface = Number(surface);
  const validSurface = surface.trim() !== "" && Number.isFinite(numericSurface) && numericSurface > 0 && numericSurface <= 100_000_000;
  const valid = Boolean(communeCode) && validSurface && (assetType === "apartment" || Boolean(landCulture));
  const inputKey = `${communeCode}:${assetType}:${landCulture}:${surface}`;
  const key = `${inputKey}:${offset}`;
  const result = submittedKey === inputKey && data?.key === key ? data.result : null;
  useEffect(() => {
    if (!active || !open || !valid || submittedKey !== inputKey) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ commune: communeCode, assetType, surfaceM2: String(numericSurface), limit: "10", offset: String(offset) });
    if (assetType === "land" && landCulture) params.set("landCulture", landCulture);
    queueMicrotask(() => { if (!controller.signal.aborted) { setLoading(true); setError(null); } });
    const timer = window.setTimeout(() => { void fetch(`/api/foncier/prices?${params}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Chargement de l’estimation impossible.");
      if (!controller.signal.aborted) setData({ key, result: payload as FoncierPriceResult });
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); }); }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, open, valid, numericSurface, communeCode, assetType, landCulture, offset, key, retry, submittedKey, inputKey]);

  function invalidate() { setSubmittedKey(null); setLoading(false); setError(null); setOffset(0); }
  function calculate() { if (!valid) return; setSubmittedKey(inputKey); setOffset(0); setRetry(value => value + 1); setData(null); setLoading(true); setError(null); }

  const estimate = result?.status === "available" && result.comparableCount >= result.minimumComparables ? result.estimate : null;
  const sourceYears = result?.coverage.loadedYears ?? [];
  return <details className={`panel-section ${styles.observations}`} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Estimation du prix de vente</summary>
    {!communeCode ? <p className={styles.note}>Sélectionner une commune.</p> : <>
    <p className={styles.note}>Ventes DVF comparables à {communeName}.</p>
    <div className="filter-grid">
      <label className="filter-row"><span className="label">Bien à comparer</span><select className="input" aria-label="Bien à comparer" value={assetType} onChange={event => { setAssetType(event.target.value as "land" | "apartment"); invalidate(); }}><option value="land">Terrain</option><option value="apartment">Appartement</option></select></label>
      {assetType === "land" ? <label className="filter-row"><span className="label">Marché de comparaison</span><select className="input" aria-label="Marché de comparaison" value={landCulture} onChange={event => { setLandCulture(event.target.value as FoncierPriceLandCulture | ""); invalidate(); }}><option value="">Sélectionner un marché</option>{Object.entries(markets).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select><span className="small muted">Le marché choisi ne confirme pas la constructibilité du terrain.</span></label> : null}
      <label className="filter-row"><span className="label">{assetType === "land" ? "Surface de terrain (m²)" : "Surface de l’appartement (m²)"}</span><input className="input" type="number" inputMode="decimal" step="0.1" min="0.1" max="100000000" aria-label={assetType === "land" ? "Surface de terrain pour l’estimation" : "Surface de l’appartement pour l’estimation"} value={surface} placeholder={!baseline || assetType === "apartment" ? "Surface à renseigner" : undefined} onChange={event => { if (assetType === "land") { setLandSurface(event.target.value); setLandEdited(true); } else setApartmentSurface(event.target.value); invalidate(); }} /><span className="small muted">{assetType === "apartment" ? parcelContext ? "Saisie manuelle. La surface de la parcelle ne décrit pas celle de l’appartement." : "Surface de l’appartement étudié, à renseigner." : landEdited ? "Surface saisie pour la comparaison." : declaredAreaM2 != null && declaredAreaM2 > 0 ? "Préremplie avec la contenance cadastrale de la parcelle." : geometricAreaM2 != null && geometricAreaM2 > 0 ? "Préremplie avec la surface géométrique de la parcelle." : "Surface de terrain à renseigner pour la comparaison."}</span></label>
    </div>
    {surface !== "" && !validSurface ? <p className={styles.error} role="alert">Renseigner une surface supérieure à zéro, jusqu’à 100 000 000 m².</p> : !surface ? <p className={styles.note}>Surface requise pour calculer l’estimation.</p> : assetType === "land" && !landCulture ? <p className={styles.note}>Marché de comparaison requis.</p> : null}
    <button type="button" className="button" disabled={!valid || loading} onClick={calculate}>Calculer l’estimation</button>
    {valid && loading ? <p className="small muted" role="status">Calcul de l’estimation…</p> : null}
    {valid && error ? <p className={styles.error} role="alert">{error} <button type="button" className={styles.textButton} onClick={calculate}>Réessayer l’estimation</button></p> : null}
    {valid && result && !loading && !error ? <>
      {estimate ? <div className={styles.priceResult} role="group" aria-label="Résultat de l’estimation"><span className="small muted">Prix de vente indicatif</span><output aria-label="Prix de vente indicatif" className={styles.priceValue}>{indicativePrice(estimate.medianValueEur)}</output><p>Fourchette indicative : {indicativePrice(estimate.lowValueEur)} – {indicativePrice(estimate.highValueEur)}</p><span className="small muted">≈ {indicativePrice(estimate.medianPricePerM2)}/m² · {result.comparableCount.toLocaleString("fr-FR")} ventes comparables</span><span className="small muted">Ventes : {sourceDate(result.coverage.from)} – {sourceDate(result.coverage.to)}</span></div> : <div className={styles.priceResult} role="status"><strong>{statusNames[result.status]}</strong><p>{result.status === "insufficient_data" ? `${result.comparableCount.toLocaleString("fr-FR")} vente${result.comparableCount > 1 ? "s" : ""} comparable${result.comparableCount > 1 ? "s" : ""} disponible${result.comparableCount > 1 ? "s" : ""} ; ${result.minimumComparables} requises pour calculer une estimation.` : result.status === "available" ? "Le calcul ne permet pas de présenter un prix fiable." : statusDescriptions[result.status]}</p></div>}
      <details className={`${styles.sources} ${styles.priceMethod}`}><summary>Ventes comparables et méthode</summary>
        <dl className={styles.facts}><div><dt>Périmètre</dt><dd>{communeName}</dd></div><div><dt>Surface comparée</dt><dd>{area(numericSurface)}</dd></div>{assetType === "land" && landCulture ? <div><dt>Marché</dt><dd>{markets[landCulture]}</dd></div> : null}<div><dt>Surfaces des comparables</dt><dd>{area(result.method.surfaceBand.minM2)} – {area(result.method.surfaceBand.maxM2)}</dd></div><div><dt>Période des ventes</dt><dd>{sourceDate(result.coverage.from)} – {sourceDate(result.coverage.to)}</dd></div><div><dt>Années importées</dt><dd>{sourceYears.length ? sourceYears.join(", ") : "Aucune"}</dd></div><div><dt>Dernière vente du jeu</dt><dd>{sourceDate(result.coverage.latestSaleDate)}</dd></div><div><dt>Import DVF</dt><dd>{sourceDate(result.coverage.importedAt)}</dd></div><div><dt>Calcul de l’estimation</dt><dd>{sourceDate(result.calculatedAt)}</dd></div></dl>
        <p className={styles.note}>{result.method.priceBasis}.</p>
        <p className={styles.note}>Le prix médian au m² des comparables est appliqué à la surface renseignée. La fourchette utilise les 25e et 75e centiles et représente la moitié centrale des prix observés.</p>
        <p className={styles.note}>{result.method.comparableSurfaceBasis === "surface_reelle_bati" ? "Les comparables utilisent la surface réelle bâtie déclarée dans DVF, une surface fiscale qui ne vaut pas surface Carrez ou habitable certifiée." : "Les comparables utilisent la surface de terrain déclarée dans DVF. Elle peut différer de la surface géométrique de la parcelle."}</p>
        {assetType === "apartment" ? <p className={styles.note}>{parcelContext ? "Cette comparaison ne confirme ni l’existence ni la vacance d’un appartement sur cette parcelle." : "La vacance et la disponibilité du logement doivent être vérifiées séparément."}</p> : null}
        {result.limitations.length ? <ul className={styles.priceLimits}>{result.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}</ul> : null}
        {result.comparables.length ? <><ul className={styles.observationList}>{result.comparables.map(comparable => <li key={`${comparable.deliveryId}:${comparable.id}`}><strong>{sourceDate(comparable.date)} · {sourcePrice(comparable.priceEur)}</strong><p>{area(comparable.surfaceM2)} · ≈ {indicativePrice(comparable.pricePerM2)}/m²</p><small>Parcelle : {comparable.parcelId} · {comparableName(comparable.segment)}</small>{safePublicUrl(comparable.resourceUrl) ? <a href={comparable.resourceUrl!} target="_blank" rel="noreferrer">Livraison DVF ↗</a> : null}</li>)}</ul>{result.comparableCount > result.limit ? <div className={styles.pagination}><button type="button" className="button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 10))}>Ventes précédentes</button><span>{offset + 1}–{offset + result.comparables.length} / {result.comparableCount}</span><button type="button" className="button" disabled={offset + result.comparables.length >= result.comparableCount} onClick={() => setOffset(offset + 10)}>Ventes suivantes</button></div> : null}</> : null}
        <section aria-label="Sources de l’estimation">{result.sources.map(source => <article key={`${source.deliveryId}:${source.year}`}><strong>DVF · {source.year}</strong><small>Livraison : {source.vintage || "non renseignée"} · import : {sourceDate(source.importedAt)}</small>{safePublicUrl(source.resourceUrl) ? <a href={source.resourceUrl!} target="_blank" rel="noreferrer">Consulter la livraison source ↗</a> : null}</article>)}</section>
      </details>
    </> : null}
    </>}
  </details>;
}
