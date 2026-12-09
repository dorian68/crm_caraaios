"use client";

import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { ProspectValuation } from "./prospect-valuation";
import { SalesPipeline } from "./sales-pipeline";
import styles from "./commercial-cockpit.module.css";

type Mode = "valuation" | "deals";

export function initialCommercialMode(): Mode {
  if (typeof window === "undefined") return "deals";
  const params = new URLSearchParams(window.location.search);
  if (params.get("pipelineCreate") === "1" || params.get("pipelineMode") === "deals") return "deals";
  return params.get("pipelineMode") === "valuation" || params.has("valuationProspect") ? "valuation" : "deals";
}

export function CommercialCockpit({ refreshToken, onChanged, onModeChange }: { refreshToken?: number; onChanged?: () => void; onModeChange?: (mode: Mode) => void }) {
  const [mode, setMode] = useState<Mode>(initialCommercialMode);
  const [visited, setVisited] = useState(() => ({ deals: initialCommercialMode() === "deals", valuation: initialCommercialMode() === "valuation" }));
  const id = useId();

  useEffect(() => { onModeChange?.(mode); }, [mode, onModeChange]);

  useEffect(() => {
    const restore = () => { const next = initialCommercialMode(); setVisited(current => ({ ...current, [next]: true })); setMode(next); };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  function select(next: Mode) {
    setMode(next);
    setVisited(current => ({ ...current, [next]: true }));
    const params = new URLSearchParams(window.location.search);
    params.set("pipelineMode", next);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next: Mode = event.key === "Home" ? "deals" : event.key === "End" ? "valuation" : mode === "valuation" ? "deals" : "valuation";
    select(next);
    document.getElementById(`${id}-${next}-tab`)?.focus();
  }

  return <section className={styles.cockpit} aria-label="Analyse et suivi du pipeline">
    <div className={styles.modes} role="tablist" aria-label="Mode du pipeline" onKeyDown={navigate}>
      <button type="button" id={`${id}-deals-tab`} role="tab" tabIndex={mode === "deals" ? 0 : -1} aria-selected={mode === "deals"} aria-controls={`${id}-deals-panel`} onClick={() => select("deals")}>Affaires engagées<span>Suivi commercial</span></button>
      <button type="button" id={`${id}-valuation-tab`} role="tab" tabIndex={mode === "valuation" ? 0 : -1} aria-selected={mode === "valuation"} aria-controls={`${id}-valuation-panel`} onClick={() => select("valuation")}>Prévisions<span>CA et marge estimés</span></button>
    </div>
    <div role="tabpanel" id={`${id}-valuation-panel`} aria-labelledby={`${id}-valuation-tab`} hidden={mode !== "valuation"}>{visited.valuation ? <ProspectValuation active={mode === "valuation"} refreshToken={refreshToken} onChanged={onChanged} /> : null}</div>
    <div role="tabpanel" id={`${id}-deals-panel`} aria-labelledby={`${id}-deals-tab`} hidden={mode !== "deals"}>{visited.deals ? <SalesPipeline active={mode === "deals"} refreshToken={refreshToken} onChanged={onChanged} /> : null}</div>
  </section>;
}
