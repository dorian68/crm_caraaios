"use client";

import { useId } from "react";
import styles from "./prospect-valuation.module.css";

const compact = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
const currency = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 });

export type ValuationHistogramBin = { lower: number; upper: number; count: number };
export type ValuationQuantiles = { p05: number; p50: number; p95: number };

/** A labelled frequency plot; each bar represents simulated outcomes, never a decorative score. */
export function ValuationDistributionChart({ bins, quantiles, label }: { bins: ValuationHistogramBin[]; quantiles: ValuationQuantiles; label: string }) {
  const chartId = useId();
  const total = bins.reduce((sum, bin) => sum + bin.count, 0);
  if (!bins.length || total === 0) return <p className={styles.explanation}>La distribution apparaîtra après le calcul des scénarios.</p>;
  const left = 35, right = 267, top = 18, bottom = 142;
  const minimum = Math.min(...bins.map(bin => bin.lower)), maximum = Math.max(...bins.map(bin => bin.upper));
  const range = Math.max(1, maximum - minimum);
  const peak = Math.max(.01, ...bins.map(bin => bin.count / total));
  const x = (value: number) => left + (value - minimum) / range * (right - left);
  const y = (probability: number) => bottom - probability / peak * (bottom - top);
  const markers = [{ label: "P5", value: quantiles.p05, color: "#8a6148" }, { label: "P50", value: quantiles.p50, color: "#176d7a" }, { label: "P95", value: quantiles.p95, color: "#42687d" }];
  const markerLabels: Array<{ labels: string[]; positions: number[]; color: string }> = [];
  for (const marker of markers) {
    const previous = markerLabels.at(-1);
    if (previous && Math.abs(previous.positions.at(-1)! - x(marker.value)) < 23) { previous.labels.push(marker.label); previous.positions.push(x(marker.value)); }
    else markerLabels.push({ labels: [marker.label], positions: [x(marker.value)], color: marker.color });
  }
  return <svg viewBox="0 0 280 183" className={styles.chart} role="img" aria-labelledby={`${chartId}-title ${chartId}-description`}>
    <title id={`${chartId}-title`}>Distribution prédictive du {label}</title>
    <desc id={`${chartId}-description`}>{total.toLocaleString("fr-FR")} tirages simulés. Cinquième percentile : {currency.format(quantiles.p05)} ; médiane : {currency.format(quantiles.p50)} ; quatre-vingt-quinzième percentile : {currency.format(quantiles.p95)}. Axe horizontal : euros. Axe vertical : fréquence des scénarios.</desc>
    {[0, .5, 1].map(fraction => <g key={fraction}><line x1={left} x2={right} y1={y(peak * fraction)} y2={y(peak * fraction)} stroke={fraction === 0 ? "#b9cbd4" : "#e1e9ed"} strokeWidth=".7" /><text x={left - 6} y={y(peak * fraction) + 3} textAnchor="end">{percent.format(peak * fraction)}</text></g>)}
    {bins.map((bin, index) => <rect key={index} x={x(bin.lower) + .6} y={y(bin.count / total)} width={Math.max(.7, x(bin.upper) - x(bin.lower) - 1.2)} height={bottom - y(bin.count / total)} fill={bin.upper <= quantiles.p05 ? "#b6c5cc" : "#6c9ba3"}><title>{currency.format(bin.lower)} à {currency.format(bin.upper)} : {percent.format(bin.count / total)} des scénarios</title></rect>)}
    {markers.map(marker => <line key={marker.label} x1={x(marker.value)} x2={x(marker.value)} y1={top - 3} y2={bottom} stroke={marker.color} strokeWidth="1" strokeDasharray={marker.label === "P50" ? undefined : "3 3"} />)}
    {markerLabels.map(marker => <text key={marker.labels.join("/")} x={Math.max(left + (marker.labels.length > 1 ? 15 : 5), Math.min(right - 5, marker.positions.reduce((sum, value) => sum + value, 0) / marker.positions.length))} y="9" textAnchor="middle" style={{ fill: marker.color }}>{marker.labels.join("/")}</text>)}
    {[minimum, minimum + range / 2, maximum].map((value, index) => <text key={index} x={x(value)} y={bottom + 15} textAnchor={index === 0 ? "start" : index === 2 ? "end" : "middle"}>{compact.format(value)} €</text>)}
    <text x={(left + right) / 2} y="177" textAnchor="middle">{label} simulé · € HT</text>
  </svg>;
}

/** Sensitivity of the conditional expectation, keeping the opportunity assumptions fixed. */
export function ValuationCostChart({ intercept, expectedDays, dayCost, breakEven }: { intercept: number; expectedDays: number; dayCost: number | null; breakEven: number | null }) {
  const chartId = useId();
  const left = 42, right = 267, top = 15, bottom = 125;
  const maxCost = Math.max(1000, (dayCost ?? 0) * 1.4, breakEven != null && Number.isFinite(breakEven) && breakEven > 0 ? breakEven * 1.3 : 0);
  const endpoints = [intercept, intercept - expectedDays * maxCost];
  const low = Math.min(0, ...endpoints), high = Math.max(0, ...endpoints), range = Math.max(1, high - low);
  const x = (cost: number) => left + cost / maxCost * (right - left);
  const y = (profit: number) => bottom - (profit - low) / range * (bottom - top);
  const currentProfit = dayCost == null ? null : intercept - dayCost * expectedDays;
  return <svg viewBox="0 0 280 165" className={styles.chart} role="img" aria-labelledby={`${chartId}-title ${chartId}-description`}>
    <title id={`${chartId}-title`}>Sensibilité du P&amp;L au coût interne journalier</title>
    <desc id={`${chartId}-description`}>Espérance de P&amp;L égale à {currency.format(intercept)} moins {expectedDays.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} journées attendues multipliées par le coût interne d’une journée.{breakEven == null ? "" : ` Seuil de rentabilité : ${currency.format(breakEven)} par jour.`}{currentProfit == null ? "" : ` Au coût retenu de ${currency.format(dayCost!)} par jour : ${currency.format(currentProfit)}.`}</desc>
    {[low, 0, high].filter((value, index, array) => array.indexOf(value) === index).map(value => <g key={value}><line x1={left} x2={right} y1={y(value)} y2={y(value)} stroke={value === 0 ? "#b4c6ce" : "#e1e8ec"} strokeDasharray={value === 0 ? undefined : "2 3"} strokeWidth=".8" /><text x={left - 6} y={y(value) + 3} textAnchor="end">{compact.format(value)}</text></g>)}
    <path d={`M${x(0)},${y(intercept)} L${x(maxCost)},${y(intercept - expectedDays * maxCost)}`} fill="none" stroke="#246d7b" strokeWidth="1.7" />
    {breakEven != null && breakEven >= 0 && breakEven <= maxCost ? <g><circle cx={x(breakEven)} cy={y(0)} r="3" fill="#fff" stroke="#8c654e" strokeWidth="1.2" /><text x={Math.max(left + 12, Math.min(right - 12, x(breakEven)))} y={y(0) - 7} textAnchor="middle" style={{ fill: "#805e49" }}>c*</text></g> : null}
    {currentProfit != null && dayCost != null ? <g><line x1={x(dayCost)} x2={x(dayCost)} y1={y(currentProfit)} y2={bottom} stroke="#7a9aa8" strokeWidth=".7" strokeDasharray="2 3" /><circle cx={x(dayCost)} cy={y(currentProfit)} r="3.2" fill="#176d7a"><title>Coût {currency.format(dayCost)}/jour : E[P&amp;L] = {currency.format(currentProfit)}</title></circle></g> : null}
    {[0, maxCost / 2, maxCost].map((value, index) => <text key={index} x={x(value)} y={bottom + 14} textAnchor={index === 0 ? "start" : index === 2 ? "end" : "middle"}>{compact.format(value)}</text>)}
    <text x={(left + right) / 2} y="158" textAnchor="middle">Coût interne · €/jour</text>
    <text x={left} y="9">E[P&amp;L] · €</text>
  </svg>;
}
