"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import type { ProspectValuationResponse } from "@/lib/prospect-valuation-contract";
import styles from "./portfolio-forecast-summary.module.css";

const money = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const endpoint = "/api/prospect-factory/crm/valuation";

/** The primary portfolio amount always comes from the offer-based forecast. */
export function PortfolioForecastSummary({ refreshToken = 0 }: { refreshToken?: number }) {
  const [forecast, setForecast] = useState<ProspectValuationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true); setError(false);
    try {
      const response = await fetch(endpoint, { cache: "no-store", signal });
      const value = await response.json() as ProspectValuationResponse;
      if (!response.ok || !Number.isFinite(value?.totals?.expectedRevenue) || !Number.isFinite(value?.settings?.horizonMonths)) throw new Error("Forecast unavailable");
      if (!signal.aborted) setForecast(value);
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => { if (!controller.signal.aborted) void load(controller.signal); });
    return () => controller.abort();
  }, [load, refreshToken, retry]);

  if (!forecast) return <div className={styles.pending} aria-label="Pipeline prévisionnel">
    {error ? <p role="alert">Prévision indisponible. <button type="button" onClick={() => setRetry(value => value + 1)}>Réessayer la prévision</button></p>
      : <span role="status"><LoaderCircle size={13} className={styles.spin} aria-hidden="true" /> Calcul du pipeline…</span>}
  </div>;

  return <div className={styles.forecast}>
    <details className={styles.details} role="group" aria-label="Pipeline prévisionnel" aria-busy={loading}>
      <summary className={styles.summary} aria-label={`Détails du pipeline prévisionnel : ${money.format(forecast.totals.expectedRevenue)}`} title={`CA prévisionnel du portefeuille sur ${forecast.settings.horizonMonths} mois`}>
        <strong>{money.format(forecast.totals.expectedRevenue)}</strong><ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className={styles.content}>
        <p className={styles.label}>CA prévisionnel · {forecast.settings.horizonMonths} mois</p>
        <p>{forecast.totals.eligibleCount.toLocaleString("fr-FR")} prospect{forecast.totals.eligibleCount > 1 ? "s ouverts" : " ouvert"} · portefeuille complet</p>
        <p>Estimation à partir des offres Caraaios et de l’avancement commercial.</p>
        <dl><div><dt>Marge estimée</dt><dd>{forecast.totals.expectedPnl == null ? "Coût interne à renseigner" : money.format(forecast.totals.expectedPnl)}</dd></div></dl>
        <p>{forecast.settings.internalDayCost === 0 ? "Temps interne non valorisé ; avant frais fixes." : forecast.settings.internalDayCost == null ? "Renseigner le coût interne dans les hypothèses de prévision." : `Coût interne : ${money.format(forecast.settings.internalDayCost)}/jour ; avant frais fixes.`}</p>
        <a href="/prospects?workspace=tracking&crmView=pipeline&pipelineMode=valuation">Voir les prévisions</a>
      </div>
    </details>
    {error ? <p className={styles.error} role="alert">Prévision non actualisée. <button type="button" onClick={() => setRetry(value => value + 1)}>Réessayer la prévision</button></p> : null}
  </div>;
}
