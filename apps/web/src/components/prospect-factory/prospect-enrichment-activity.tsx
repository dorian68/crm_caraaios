"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronDown, CircleAlert, Clock3, LoaderCircle, Search } from "lucide-react";
import { usePathname } from "next/navigation";
import { fetchProspectCrmJson, ProspectCrmAccessError } from "@/lib/prospect-factory-crm-client";
import type { TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import { describeWebEnrichment, webEnrichmentInProgress, type WebEnrichmentActivity, type WebEnrichmentResponse } from "@/lib/prospect-web-enrichment-contract";
import { ProspectCrmSignIn } from "./prospect-crm-sign-in";
import { ProspectEnrichmentContext, enrichmentTaskKey, webEnrichmentUrl, type EnrichmentReviewTarget, type EnrichmentTarget } from "./prospect-enrichment-context";
import { ProspectWebEnrichmentReview } from "./prospect-web-enrichment";
import styles from "./prospect-web-enrichment.module.css";

type LaunchAttempt = { target: EnrichmentTarget; requestId: string; error?: Error };
const trackedActivityKey = "guad:web-enrichment:tracked";

function rememberActivity() {
  try { window.localStorage.setItem(trackedActivityKey, "1"); } catch { /* The current page can still follow the search. */ }
}

function activityLabel(run: WebEnrichmentActivity) {
  if (run.state === "queued") return "En attente";
  if (run.state === "running") return run.progress?.phase || "Recherche en cours";
  if (run.state === "failed") return "Recherche interrompue";
  if (run.mode === "contacts" && run.candidateCount === 0) return "Aucune coordonnée trouvée";
  if (run.candidateCount === 0) return "Aucune nouvelle information trouvée";
  return `${run.candidateCount} information${run.candidateCount > 1 ? "s" : ""} à consulter`;
}

export function ProspectEnrichmentProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [activity, setActivity] = useState<WebEnrichmentActivity[]>([]);
  const [attempts, setAttempts] = useState<LaunchAttempt[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [review, setReview] = useState<EnrichmentReviewTarget | null>(null);
  const launches = useRef(new Set<string>());
  const checking = useRef(false);
  const revision = useRef(0);
  const listeners = useRef(new Map<string, Set<(prospect: TrackedProspect) => void>>());

  const refresh = useCallback(async () => {
    if (checking.current) return;
    checking.current = true;
    const before = revision.current;
    try {
      const result = await fetchProspectCrmJson<{ activity: WebEnrichmentActivity[] }>("/api/prospect-factory/crm/web-enrichment/activity", { signal: AbortSignal.timeout(8000) });
      if (!Array.isArray(result.activity)) throw new Error("Le suivi est temporairement indisponible.");
      if (before === revision.current) {
        setActivity(result.activity);
        if (result.activity.length) rememberActivity();
      }
      setUnavailable(false);
    } catch (error) {
      if (before !== revision.current) return;
      if (error instanceof ProspectCrmAccessError) {
        setActivity([]);
        setUnavailable(false);
      } else setUnavailable(true);
    } finally {
      checking.current = false;
    }
  }, []);

  const watching = activity.some(run => webEnrichmentInProgress(run.state));
  useEffect(() => {
    const onFocus = () => {
      let tracked = false;
      try { tracked = window.localStorage.getItem(trackedActivityKey) === "1"; } catch { /* Continue on the map. */ }
      if (pathname === "/" || tracked) void refresh();
    };
    const initial = window.setTimeout(onFocus, 0);
    window.addEventListener("focus", onFocus);
    return () => { window.clearTimeout(initial); window.removeEventListener("focus", onFocus); };
  }, [pathname, refresh]);

  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => { void refresh(); }, 2500);
    return () => window.clearInterval(timer);
  }, [refresh, watching]);

  const subscribeApplied = useCallback((prospectId: string, listener: (prospect: TrackedProspect) => void) => {
    const subscriptions = listeners.current;
    const scoped = subscriptions.get(prospectId) ?? new Set();
    scoped.add(listener);
    subscriptions.set(prospectId, scoped);
    return () => {
      scoped.delete(listener);
      if (!scoped.size) subscriptions.delete(prospectId);
    };
  }, []);

  const showResults = useCallback((target: EnrichmentReviewTarget) => setReview(target), []);
  const closeResults = useCallback(() => setReview(null), []);

  async function launch(target: EnrichmentTarget, requestId = crypto.randomUUID()) {
    setExpanded(true);
    const launchKey = enrichmentTaskKey(target.prospectId ?? target.key, target.mode);
    if (launches.current.has(launchKey)) return;
    launches.current.add(launchKey);
    const saveAttempt = (error?: Error) => setAttempts(current => [
      { target, requestId, error }, ...current.filter(item => item.target.key !== target.key || item.target.mode !== target.mode)
    ]);
    saveAttempt();
    try {
      const prospectId = target.prospectId ?? (await target.ensureProspect?.())?.id;
      if (!prospectId) throw new Error("Cette entreprise n’a pas pu être ajoutée au suivi commercial.");
      const url = webEnrichmentUrl(prospectId);
      const previous = target.refresh ? null : (await fetchProspectCrmJson<WebEnrichmentResponse>(webEnrichmentUrl(prospectId, target.mode))).run;
      const run = previous ?? (await fetchProspectCrmJson<WebEnrichmentResponse>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", requestId, mode: target.mode, ...(target.website ? { website: target.website } : {}) })
      })).run;
      if (!run) throw new Error("La recherche n’a pas démarré. Vous pouvez réessayer.");

      rememberActivity();
      revision.current++;
      setActivity(current => [describeWebEnrichment(run, target.companyName), ...current.filter(item => item.prospectId !== prospectId || item.mode !== target.mode)]);
      setUnavailable(false);
      setAttempts(current => current.filter(item => item.target.key !== target.key || item.target.mode !== target.mode));
      void refresh();
    } catch (error) {
      saveAttempt(error instanceof Error && !(error instanceof TypeError) ? error : new Error("La recherche n’a pas démarré. Vous pouvez réessayer."));
    } finally {
      launches.current.delete(launchKey);
    }
  }

  const activeRuns = activity.filter(run => webEnrichmentInProgress(run.state));
  const finishedRuns = activity.filter(run => !webEnrichmentInProgress(run.state));
  const activeCount = activeRuns.length + attempts.filter(attempt => !attempt.error).length;
  const errors = attempts.filter(attempt => attempt.error).length;
  const readyCount = finishedRuns.filter(run => run.state !== "failed").length;
  const label = [activeCount ? `${activeCount} en cours` : "", readyCount ? `${readyCount} recherche${readyCount > 1 ? "s terminées" : " terminée"}` : "", errors ? "Action requise" : ""].filter(Boolean).join(" · ") || "Recherches récentes";

  return <ProspectEnrichmentContext.Provider value={{
    activity,
    pendingKeys: attempts.flatMap(({ target }) => [target.key, ...(target.prospectId ? [target.prospectId] : [])].map(key => enrichmentTaskKey(key, target.mode))),
    start: target => { void launch(target); },
    showActivity: () => { setExpanded(true); void refresh(); },
    showResults,
    subscribeApplied
  }}>
    {children}
    {activity.length || attempts.length ? <aside className={styles.activityWidget} aria-label="Suivi des enrichissements" data-testid="enrichment-activity">
      <button className={styles.activityToggle} type="button" aria-expanded={expanded} aria-controls="web-enrichment-activity"
        onClick={() => { setExpanded(value => !value); if (!expanded) void refresh(); }}>
        <Search size={18} aria-hidden="true" />
        <span><strong>Enrichissements</strong><small role="status">{label}</small></span>
        <ChevronDown size={18} aria-hidden="true" className={expanded ? undefined : styles.activityChevronUp} />
      </button>
      {expanded ? <div id="web-enrichment-activity" className={styles.activityContent}>
        {unavailable ? <p className={styles.activityNotice} role="status">Le suivi est temporairement indisponible.</p> : null}
        <ul className={styles.activityList}>
          {attempts.map(({ target, error, requestId }) => <li key={enrichmentTaskKey(target.key, target.mode)} className={styles.activityRow}>
            {error ? <CircleAlert size={17} aria-hidden="true" /> : <LoaderCircle size={17} className={styles.spin} aria-hidden="true" />}
            <div>
              <strong>{target.companyName}</strong>
              <small>{error?.message ?? (target.mode === "contacts" ? "Recherche de coordonnées en préparation…" : "Préparation de la recherche…")}</small>
              {error instanceof ProspectCrmAccessError && error.status === 401 ? <ProspectCrmSignIn submitLabel={target.mode === "contacts" ? "Se connecter et chercher les coordonnées" : "Se connecter et enrichir"}
                focusOnMount={false} onSignedIn={() => { void launch(target, requestId); }} /> : error ? <button className={styles.activityLink} type="button" onClick={() => void launch(target, requestId)}>Réessayer</button> : null}
            </div>
          </li>)}
          {[...activeRuns, ...finishedRuns].map(run => <li key={run.id} className={styles.activityRow}>
            {run.state === "queued" ? <Clock3 size={17} aria-hidden="true" /> : run.state === "running" ? <LoaderCircle size={17} className={styles.spin} aria-hidden="true" /> : run.state === "failed" ? <CircleAlert size={17} aria-hidden="true" /> : <CheckCircle2 size={17} aria-hidden="true" />}
            <div>
              <strong>{run.companyName}</strong>
              <small>{activityLabel(run)}</small>
              {!webEnrichmentInProgress(run.state) ? <button className={styles.activityLink} type="button" aria-haspopup="dialog" onClick={() => showResults(run)}>
                {run.state === "failed" ? "Voir le détail" : run.mode === "contacts" ? "Voir les coordonnées" : "Voir les résultats"}
              </button> : null}
            </div>
          </li>)}
        </ul>
      </div> : null}
    </aside> : null}
    {review ? <ProspectWebEnrichmentReview key={enrichmentTaskKey(review.prospectId, review.mode)} {...review} onClose={closeResults} onApplied={prospect => {
      listeners.current.get(prospect.id)?.forEach(listener => listener(prospect));
      void refresh();
    }} /> : null}
  </ProspectEnrichmentContext.Provider>;
}
