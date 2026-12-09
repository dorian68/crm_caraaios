"use client";

import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CompanyInput } from "@/lib/b2b-orchestrator-contract";
import { sourcingPublicFeedLabels, sourcingPublicFeeds, type SourcingEntry, type SourcingPublicFeed, type SourcingRun } from "@/lib/prospect-sourcing-contract";
import {
  SourcingRunCounts,
  sourcingApi,
  sourcingDate,
  sourcingNumber,
  sourcingStates,
  sourcingTerritories,
} from "./prospect-sourcing-summary";
import styles from "./prospect-sourcing.module.css";

const pageSize = 25;
const categories = {
  target: "Dans la cible",
  surplus: "Cibles supplémentaires",
  outside: "Hors des critères",
  uncertain: "À vérifier",
  existing: "Déjà dans le CRM",
};
const reasons: Record<string, string> = {
  criteria_met: "Les critères sont remplis.",
  target_quota_met: "Entreprise éligible au-delà de l’objectif.",
  activity_missing: "Activité principale non renseignée.",
  activity_outside: "Activité principale hors des codes recherchés.",
  workforce_unknown: "Effectif non renseigné.",
  workforce_overlap: "La tranche d’effectif chevauche les bornes demandées.",
  workforce_outside: "Effectif hors de la tranche demandée.",
  crm_existing_identity: "SIREN ou SIRET déjà rattaché à une fiche.",
  crm_existing_name_commune: "Même raison sociale ou enseigne dans la même commune et le même territoire.",
  crm_existing_name_domain: "Même entreprise et même domaine professionnel.",
  crm_ambiguous_identity: "Rapprochement CRM à confirmer. Identité ou commune à vérifier.",
  official_identity_unconfirmed: "SIREN de la source prioritaire à confirmer dans le registre.",
};
type Page = { run: SourcingRun; entries: SourcingEntry[]; nextCursor: string | null };
type Query = { runId: string; category: keyof typeof categories | ""; cursors: string[] };

function workforceLabel(workforce: SourcingEntry["workforce"]) {
  const { minimum, maximum, year } = workforce;
  const bounds = minimum == null ? "Effectif inconnu"
    : maximum == null ? `${sourcingNumber.format(minimum)} salariés ou plus`
    : minimum === maximum ? `${sourcingNumber.format(minimum)} salarié${minimum === 1 ? "" : "s"}`
    : `${sourcingNumber.format(minimum)} à ${sourcingNumber.format(maximum)} salariés`;
  return year ? `${bounds} · ${year}` : bounds;
}

export function ProspectSourcingPanel({
  selected,
  onSelect,
}: {
  selected: Readonly<Record<string, CompanyInput>>;
  onSelect: (companies: SourcingEntry[]) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<SourcingRun[]>();
  const [query, setQuery] = useState<Query>();
  const [page, setPage] = useState<{ query: Query; result: Page }>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const [selectionNotice, setSelectionNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const launch = useRef<{ key: string; payload: string } | undefined>(undefined);
  const collection = useRef<AbortController | null>(null);

  useEffect(() => {
    const reveal = () => {
      if (window.location.hash === "#sourcing") setOpen(true);
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => {
      window.removeEventListener("hashchange", reveal);
      collection.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void sourcingApi<{ runs: SourcingRun[] }>("", { signal: controller.signal }).then(({ runs: next }) => {
      if (controller.signal.aborted) return;
      setRuns(next);
      const requested = new URLSearchParams(window.location.search).get("sourcingRun");
      const run = next.find((item) => item.id === requested) ?? next[0];
      if (run) setQuery((current) => current ?? { runId: run.id, category: "target", cursors: [] });
    }).catch((failure) => {
      if (!controller.signal.aborted) setError((failure as Error).message);
    });
    return () => controller.abort();
  }, [open, attempt]);

  useEffect(() => {
    if (!open || !query) return;
    const controller = new AbortController();
    const parameters = new URLSearchParams({ limit: String(pageSize) });
    const after = query.cursors.at(-1);
    if (after) parameters.set("after", after);
    if (query.category) parameters.set("classification", query.category);
    void sourcingApi<Page>(`/${encodeURIComponent(query.runId)}?${parameters}`, { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) {
        setPage({ query, result });
        setPageError("");
      }
    }).catch((failure) => {
      if (!controller.signal.aborted) setPageError((failure as Error).message);
    });
    return () => controller.abort();
  }, [open, query, attempt]);

  function remember(run: SourcingRun) {
    setRuns((previous) => [run, ...(previous ?? []).filter((item) => item.id !== run.id)]);
  }

  async function collect(start: (signal: AbortSignal) => Promise<SourcingRun>) {
    if (collection.current) return;
    const controller = new AbortController();
    collection.current = controller;
    setWorking(true);
    setError("");
    setSelectionNotice("");
    try {
      let run = await start(controller.signal);
      remember(run);
      setQuery({ runId: run.id, category: "target", cursors: [] });
      while (run.state === "running" && !controller.signal.aborted) {
        ({ run } = await sourcingApi<{ run: SourcingRun }>(`/${encodeURIComponent(run.id)}/advance`, {
          method: "POST",
          body: "{}",
          signal: controller.signal,
        }));
        if (!controller.signal.aborted) remember(run);
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError((failure as Error).message);
    } finally {
      collection.current = null;
      if (!controller.signal.aborted) {
        setWorking(false);
        setAttempt((value) => value + 1);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const optionalNumber = (name: string) => data.get(name) === "" ? undefined : Number(data.get(name));
    const employeeMin = optionalNumber("employeeMin");
    const employeeMax = optionalNumber("employeeMax");
    const priorityFeeds = data.getAll("priorityFeeds") as SourcingPublicFeed[];
    if (employeeMin != null && employeeMax != null && employeeMin > employeeMax) {
      setError("L’effectif minimum doit être inférieur ou égal au maximum.");
      return;
    }
    const request = {
      name: String(data.get("name")).trim(),
      territory: String(data.get("territory")),
      activityCodes: String(data.get("activityCodes")).toUpperCase().split(/[\s,;]+/).filter(Boolean),
      employeeMin,
      employeeMax,
      targetCount: Number(data.get("targetCount")),
      ...(priorityFeeds.length ? {priorityFeeds} : {}),
    };
    const payload = JSON.stringify(request);
    if (launch.current?.payload !== payload) launch.current = { payload, key: crypto.randomUUID() };
    const idempotencyKey = launch.current.key;
    void collect(async (signal) => {
      const { run } = await sourcingApi<{ run: SourcingRun }>("", {
        method: "POST", body: JSON.stringify({ idempotencyKey, request }), signal,
      });
      launch.current = undefined;
      return run;
    });
  }

  function changeQuery(value: Query) {
    setQuery(value);
    setPageError("");
    setSelectionNotice("");
  }

  function addToBatch(entries: SourcingEntry[]) {
    const message = onSelect(entries);
    setSelectionNotice(message ?? `${sourcingNumber.format(entries.length)} entreprise${entries.length > 1 ? "s ajoutées" : " ajoutée"} à la préparation.`);
  }

  const current = runs?.find((run) => run.id === query?.runId);
  const activePage = page?.query === query ? page?.result : undefined;
  const canPrepare = (entry: SourcingEntry) => ["target", "surplus"].includes(entry.classification) && !entry.crmMatch && !entry.crmCompanyId;
  const availableTargets = activePage?.entries.filter((entry) => entry.classification === "target" && canPrepare(entry) && !selected[entry.siren]) ?? [];
  return <details id="sourcing" className={styles.searchSection} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><span><Search size={16} aria-hidden="true" /> Rechercher des entreprises</span><ChevronDown size={16} aria-hidden="true" /></summary>
    <p className={styles.muted}>Collecte sur le registre local Sirene. Le quota porte sur les entreprises nouvelles dans le CRM. Chaque entreprise relevée est conservée avec la raison de son classement.</p>
    <form className={styles.criteria} onSubmit={submit}>
      <label className={styles.wide}>Nom de la collecte <input name="name" required maxLength={140} placeholder="Ex. PME du bâtiment et de la logistique" /></label>
      <label>Territoire <select name="territory" defaultValue="971">
        {Object.entries(sourcingTerritories).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>
      <label>Objectif d’entreprises <input type="number" name="targetCount" required min={1} max={10_000} defaultValue={50} /></label>
      <label className={styles.wide}>Codes d’activité NAF <input name="activityCodes" placeholder="Ex. 43, 49, 62" aria-describedby="sourcing-naf-example" /></label>
      <p className={styles.wide} id="sourcing-naf-example">Saisissez des codes ou préfixes séparés par des virgules. Une liste vide inclut tous les secteurs.</p>
      <label>Effectif minimum <input type="number" name="employeeMin" min={0} /></label>
      <label>Effectif maximum <input type="number" name="employeeMax" min={0} /></label>
      <p className={styles.wide}>L’effectif correspond à l’entreprise entière. Une tranche qui chevauche une borne reste à vérifier.</p>
      <fieldset className={`${styles.wide} ${styles.priority}`} aria-describedby="sourcing-priority-hint">
        <legend>Sources à examiner en premier</legend>
        <p id="sourcing-priority-hint">Choisissez les sources pertinentes pour la cible. Sirene vérifie les critères et complète la collecte dans tous les secteurs.</p>
        <div>
          {sourcingPublicFeeds.map((source) => <label key={source}>
            <input name="priorityFeeds" value={source} type="checkbox" disabled={working} />
            {sourcingPublicFeedLabels[source]}
          </label>)}
        </div>
      </fieldset>
      <button className={styles.primary} type="submit" disabled={working}>{working ? "Collecte en cours…" : "Lancer la collecte"}</button>
    </form>
    {error ? <div className={styles.error} role="alert">
      {error}{" "}<button className={styles.subtle} type="button" disabled={working} onClick={() => {
        setError("");
        setAttempt((value) => value + 1);
      }}>Actualiser l’historique</button>
    </div> : null}
    {!runs && open && !error ? <p className={styles.muted} role="status">Chargement des collectes…</p> : null}
    {runs?.length === 0 ? <p className={styles.muted}>Aucune collecte enregistrée.</p> : null}
    {runs?.length && query && current ? <div className={styles.results}>
      <label>Collecte <select value={query.runId} onChange={(event) => changeQuery({ runId: event.target.value, category: "target", cursors: [] })}>
        {runs.map((run) => <option key={run.id} value={run.id}>{run.request.name} · {sourcingDate(run.createdAt)}</option>)}
      </select></label>
      <div className={styles.heading}>
        <div>
          <strong aria-live="polite">{working && current.state === "running" ? "Collecte en cours" : sourcingStates[current.state]}</strong>
          <p>{sourcingTerritories[current.request.territory]}{current.request.activityCodes.length ? ` · NAF ${current.request.activityCodes.join(", ")}` : ""}</p>
          <p>{current.source.name}{current.source.referenceDate ? ` · relevé du ${sourcingDate(current.source.referenceDate)}` : ""}</p>
          {current.source.priority ? <p>{current.source.priority.selected.map((source) => sourcingPublicFeedLabels[source]).join(" · ")} · relevé du {sourcingDate(current.source.priority.observedAt)} · {sourcingNumber.format(current.source.priority.candidates)} SIREN observés</p> : null}
          {!current.noveltyPolicy ? <p>Collecte historique. Le quota d’origine pouvait inclure des entreprises déjà dans le CRM.</p> : null}
        </div>
        {current.state === "running" && !working ? <button className={styles.secondary} type="button" onClick={() => void collect(async () => current)}>Reprendre la collecte</button> : null}
        {current.backgroundError ? <p className={styles.error} role="status">{current.backgroundError}</p> : null}
      </div>
      <SourcingRunCounts run={current} />
      <div className={styles.tools}>
        <label>Entreprises collectées <select value={query.category} onChange={(event) => {
          changeQuery({ runId: query.runId, category: event.target.value as Query["category"], cursors: [] });
        }}>
          <option value="">Tous les résultats · {sourcingNumber.format(current.counts.total)}</option>
          {Object.entries(categories).filter(([key]) => key !== "existing" || current.noveltyPolicy).map(([key, label]) => <option value={key} key={key}>{label} · {sourcingNumber.format(current.counts[key as keyof typeof categories] ?? 0)}</option>)}
        </select></label>
        {availableTargets.length > 1 ? <button className={styles.secondary} type="button" onClick={() => addToBatch(availableTargets)}>Ajouter les {availableTargets.length} cibles affichées</button> : null}
      </div>
      {selectionNotice ? <p className={styles.muted} role="status">{selectionNotice}</p> : null}
      {pageError ? <div className={styles.error} role="alert">{pageError}{" "}
        <button className={styles.subtle} type="button" onClick={() => {
          setPageError("");
          setAttempt((value) => value + 1);
        }}>Réessayer</button>
      </div> : null}
      {!activePage && !pageError ? <p className={styles.muted} role="status">Chargement des entreprises…</p> : null}
      {activePage?.entries.length === 0 ? <p className={styles.muted}>Aucune entreprise pour ce filtre.</p> : null}
      {activePage?.entries.length ? <ul className={styles.companies}>
        {activePage.entries.map((entry) => <li key={entry.siren}>
          <div className={styles.company}>
            <strong>{entry.companyName}</strong>
            <small>{[entry.city, entry.activityCode && `APE de l’entreprise ${entry.activityCode}`, workforceLabel(entry.workforce)].filter(Boolean).join(" · ")}</small>
            <small>{categories[entry.classification]}{entry.reasonCodes.map((code) => reasons[code]).filter(Boolean).map((text) => ` · ${text}`)}</small>
            {!entry.reasonCodes.includes("official_identity_unconfirmed") ? <a href={entry.sourceUrl} target="_blank" rel="noreferrer">Source du SIREN {entry.siren}</a> : <small>SIREN observé {entry.siren}</small>}
            {entry.establishmentActivityCode && entry.establishmentActivityCode !== entry.activityCode ? <a href={entry.establishmentSourceUrl} target="_blank" rel="noreferrer">Établissement · {entry.establishmentActivityCode}</a> : null}
            {entry.feedEvidence?.length ? <details className={styles.evidence}>
              <summary>Sources complémentaires</summary>
              {entry.feedEvidence.map((item, index) => <p key={`${item.source}:${item.url}:${index}`}>
                <a href={item.url} target="_blank" rel="noreferrer">{sourcingPublicFeedLabels[item.source]}</a> · {item.claim}
                <br /><small>Relevé du {sourcingDate(item.observedAt)}{item.referenceDate ? ` · Date du document ${sourcingDate(item.referenceDate)}` : ""}</small>
              </p>)}
            </details> : null}
          </div>
          {canPrepare(entry) ? <button className={styles.secondary} type="button" disabled={Boolean(selected[entry.siren])}
            aria-label={selected[entry.siren] ? `${entry.companyName} dans le lot` : `Ajouter ${entry.companyName} au lot`}
            onClick={() => addToBatch([entry])}>{selected[entry.siren] ? "Dans le lot" : "Ajouter au lot"}</button> :
            (entry.crmMatch?.kind === "ambiguous" && entry.classification !== "uncertain" ? <small>Identité CRM à vérifier</small> :
              entry.crmCompanyId && entry.classification !== "existing" ? <small>Déjà dans le CRM</small> : null)}
        </li>)}
      </ul> : null}
      {query.cursors.length || activePage?.nextCursor ? <nav className={styles.pagination} aria-label="Pages des résultats de sourcing">
        <button className={styles.secondary} type="button" disabled={!query.cursors.length} onClick={() => changeQuery({ ...query, cursors: query.cursors.slice(0, -1) })}>Précédente</button>
        <span>Page {query.cursors.length + 1}</span>
        <button className={styles.secondary} type="button" disabled={!activePage?.nextCursor} onClick={() => {
          if (activePage?.nextCursor) changeQuery({ ...query, cursors: [...query.cursors, activePage.nextCursor] });
        }}>Suivante <ChevronRight size={15} aria-hidden="true" /></button>
      </nav> : null}
    </div> : null}
  </details>;
}
