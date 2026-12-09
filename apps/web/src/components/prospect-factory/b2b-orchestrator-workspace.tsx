"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  FileText,
  LoaderCircle,
  Pause,
  Play,
  Search,
  Upload,
  X,
} from "lucide-react";
import {
  parseCompanyList,
  SECTION_TITLES,
  wordCount,
  type CompanyInput,
  type PipelineJob,
  type PipelineItem,
  type PipelineConfig,
} from "@/lib/b2b-orchestrator-contract";
import type { SourcingEntry, SourcingRun } from "@/lib/prospect-sourcing-contract";
import styles from "./b2b-orchestrator-workspace.module.css";
import { ProspectSourcingPanel } from "./prospect-sourcing-panel";
import { sourcingApi, sourcingNumber } from "./prospect-sourcing-summary";
import { StrategyMarkdown } from "./prospect-strategy-view";
type Account = CompanyInput & {
  companyId: string;
  companyName: string;
  contacts: number;
  status: string;
};
type Settings = {
  codexInstalled: boolean;
  apifyConfigured: boolean;
  model: string;
};
const stageLabels = {
  collect: "Données collaborateurs",
  research: "Recherche et stratégie",
  verify: "Vérification des preuves",
  apply: "Enregistrement CRM",
  done: "Dossier enregistré",
};
const stateLabels = {
  queued: "En attente",
  running: "En cours",
  completed: "Dossier finalisé",
  needs_enrichment: "À enrichir",
  failed: "À reprendre",
  cancelled: "Annulé",
};
const queuePageSize = 25;
const queueScopes = {
  all: "Tous les dossiers",
  pending: "Reste à traiter",
  queued: "En attente",
  running: "En cours",
  blocked: "À compléter ou reprendre",
  drafted: "Brouillons préparés",
  completed: "Dossiers finalisés",
  cancelled: "Annulés",
};
type QueueScope = keyof typeof queueScopes;
const jobLabels: Record<PipelineJob["state"], string> = {
  active: "Actif", paused: "En pause", completed: "Terminé", cancelled: "Annulé",
};
function inQueueScope(item: PipelineItem, scope: QueueScope) {
  const blocked = item.state === "needs_enrichment" || item.state === "failed";
  switch (scope) {
    case "all": return true;
    case "pending": return blocked || item.state === "queued" || item.state === "running";
    case "blocked": return blocked;
    case "drafted": return item.receipts.matchingPrepared === true;
    default: return item.state === scope;
  }
}
function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}
const date = (v: string) =>
  new Date(v).toLocaleString("fr-FR", {
    timeZone: "Europe/Paris",
    dateStyle: "medium",
    timeStyle: "short",
  });
function distinctCompanyInputs(inputs: CompanyInput[]) {
  const seen = new Set<string>();
  return inputs.filter(({ companyId }) => {
    if (!companyId) return true;
    if (seen.has(companyId)) return false;
    seen.add(companyId);
    return true;
  });
}
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const data = await r.json();
  if (!r.ok)
    throw new Error(
      r.status === 401
        ? "Ouvrez d’abord votre session CRM, puis revenez ici."
        : (data.error ?? "Cette opération n’a pas abouti."),
    );
  return data;
}
export function B2bOrchestratorWorkspace() {
  const [jobs, setJobs] = useState<PipelineJob[]>([]),
    [settings, setSettings] = useState<Settings | null>(null),
    [error, setError] = useState(""),
    [text, setText] = useState(""),
    [query, setQuery] = useState(""),
    [accounts, setAccounts] = useState<Account[]>([]),
    [selected, setSelected] = useState<Record<string, Account>>({}),
    [sourced, setSourced] = useState<Record<string, CompanyInput>>({}),
    [active, setActive] = useState<string | null>(null),
    [collection, setCollection] = useState(""),
    [collections, setCollections] = useState<SourcingRun[]>([]),
    [queueScope, setQueueScope] = useState<QueueScope>("all"),
    [queueQuery, setQueueQuery] = useState(""),
    [queuePage, setQueuePage] = useState(1),
    [lastRead, setLastRead] = useState<string | null>(null),
    [loadError, setLoadError] = useState(""),
    [busy, setBusy] = useState(false),
    [preview, setPreview] = useState<PipelineItem | null>(null);
  const [config, setConfig] = useState<PipelineConfig>({
    campaign: "auto",
    mode: "auto",
    discoverEmployees: false,
    maxProfiles: 25,
    maxApifyUsd: 0,
    perCompanyApifyUsd: 0.15,
  });
  const file = useRef<HTMLInputElement>(null),
    launchKey = useRef<string | null>(null),
    dialog = useRef<HTMLDivElement>(null),
    runHeading = useRef<HTMLHeadingElement>(null),
    readVersion = useRef({ value: 0 });
  const load = useCallback(async () => {
    const version = ++readVersion.current.value;
    try {
      const d = await api<{ jobs: PipelineJob[]; settings: Settings }>(
        "/api/prospect-factory/crm/enrichment",
        { signal: AbortSignal.timeout(20_000) },
      );
      if (version !== readVersion.current.value) return;
      setJobs(d.jobs);
      setSettings(d.settings);
      setLastRead(new Date().toISOString());
      setLoadError("");
    } catch (e) {
      if (version === readVersion.current.value) setLoadError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const versions = readVersion.current;
    async function poll() {
      if (document.visibilityState === "visible") await load();
      if (!stopped) timer = setTimeout(poll, 8000);
    }
    const resume = () => {
      if (document.visibilityState === "visible") void load();
    };
    timer = setTimeout(poll, 0);
    document.addEventListener("visibilitychange", resume);
    return () => {
      stopped = true;
      versions.value++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams(window.location.search);
      const requested = params.get("sourcingRun");
      if (requested) setCollection(requested);
      const status = params.get("preparationScope");
      if (status && Object.hasOwn(queueScopes, status)) setQueueScope(status as QueueScope);
      void sourcingApi<{ runs: SourcingRun[] }>("", { signal: controller.signal })
        .then(({ runs }) => { if (!controller.signal.aborted) setCollections(runs); })
        .catch(() => { /* Preparation remains available when the collection names cannot be loaded. */ });
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, []);
  useEffect(() => {
    if (!preview) return;
    const previous = document.activeElement as HTMLElement | null,
      overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreview(null);
      if (event.key === "Tab") {
        const controls = Array.from(
          dialog.current?.querySelectorAll<HTMLElement>(
            "button,summary,a[href],input,select,textarea,[tabindex='0']",
          ) ?? [],
        ).filter((e) => e.getClientRects().length > 0);
        const first = controls[0],
          last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, [preview]);
  useEffect(() => {
    const abort = new AbortController(),
      timer = setTimeout(() => {
        void api<{ companies: Account[] }>(
          `/api/prospect-factory/crm/enrichment/accounts?q=${encodeURIComponent(query)}`,
          { signal: abort.signal },
        )
          .then((d) => setAccounts(d.companies))
          .catch(() => {});
      }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [query]);
  let parsed: CompanyInput[] = [],
    parseError = "";
  try {
    parsed = parseCompanyList(text);
  } catch (e) {
    parseError = (e as Error).message;
  }
  const manual = [...Object.values(selected).map((a) => ({ companyId: a.companyId })), ...parsed];
  const companies = distinctCompanyInputs([...Object.values(sourced), ...manual]);
  const count = companies.length;
  const collectionIds = [...new Set(jobs.flatMap((job) =>
    job.items.flatMap((item) => item.input.sourcingRunId ? [item.input.sourcingRunId] : []),
  ))];
  if (collection && !collectionIds.includes(collection)) collectionIds.push(collection);
  const collectionName = (id: string) => collections.find((run) => run.id === id)?.request.name ?? "Collecte " + id.slice(0, 8);
  const scopedJobs = collection ? jobs.filter((job) =>
    job.items.some((item) => item.input.sourcingRunId === collection),
  ) : jobs;
  const job = scopedJobs.find((entry) => entry.id === active);
  const items = (job ? [job] : scopedJobs).flatMap((entry) =>
    entry.items.filter((item) => !collection || item.input.sourcingRunId === collection),
  );
  const queryKey = searchable(queueQuery);
  const filtered = items.filter((item) => inQueueScope(item, queueScope) &&
    (!queryKey || searchable([item.input.companyName, item.input.registrySiren, item.input.companyId].filter(Boolean).join(" ")).includes(queryKey)));
  const pages = Math.max(1, Math.ceil(filtered.length / queuePageSize));
  const pageNumber = Math.min(queuePage, pages);
  const offset = (pageNumber - 1) * queuePageSize;

  function changeQueueFilters(nextCollection: string, nextScope: QueueScope) {
    if (nextCollection !== collection) setActive(null);
    setCollection(nextCollection);
    setQueueScope(nextScope);
    setQueuePage(1);
    const url = new URL(window.location.href);
    if (nextCollection) url.searchParams.set("sourcingRun", nextCollection);
    else url.searchParams.delete("sourcingRun");
    if (nextScope === "all") url.searchParams.delete("preparationScope");
    else url.searchParams.set("preparationScope", nextScope);
    window.history.replaceState(window.history.state, "", url);
  }
  function addSourced(entries: SourcingEntry[]) {
    const updated = { ...sourced };
    for (const { siren, companyInput } of entries) updated[siren] = companyInput;
    if (distinctCompanyInputs([...Object.values(updated), ...manual]).length > 100) {
      return "Choisissez au plus 100 entreprises par lot. La collecte reste disponible pour les suivants.";
    }
    launchKey.current = null;
    setSourced(updated);
  }
  async function launch() {
    setError("");
    if (parseError) {
      setError(parseError);
      return;
    }
    if (!count) {
      setError("Ajoutez au moins une entreprise.");
      return;
    }
    setBusy(true);
    try {
      launchKey.current ??= crypto.randomUUID();
      const d = await api<{ job: PipelineJob }>(
        "/api/prospect-factory/crm/enrichment",
        {
          method: "POST",
          body: JSON.stringify({
            idempotencyKey: launchKey.current,
            companies,
            config,
          }),
        },
      );
      changeQueueFilters("", "all");
      setActive(d.job.id);
      setQueueQuery("");
      setPreview(null);
      window.requestAnimationFrame(() => {
        runHeading.current?.focus({ preventScroll: true });
        runHeading.current?.scrollIntoView({ block: "start" });
      });
      setText("");
      setSelected({});
      setSourced({});
      launchKey.current = null;
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function control(action: string) {
    if (!job) return;
    setBusy(true);
    try {
      await api(`/api/prospect-factory/crm/enrichment/${job.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      });
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function show(item: PipelineItem) {
    try {
      const d = await api<{ job: PipelineJob }>(
        `/api/prospect-factory/crm/enrichment/${item.jobId}`,
      );
      setPreview(d.job.items.find((i) => i.id === item.id) ?? null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <main className={styles.shell}>
      <header className={styles.topbar}>
        <Link href="/prospects?workspace=tracking&crmView=prospecting">
          <ArrowLeft size={17} /> Retour au pilotage
        </Link>
        <span>
          <span className={styles.dot} /> CARAAIOS / PROSPECTION
        </span>
        <Link href="/prospects?workspace=tracking&crmView=emails">
          Ouvrir le matching <ArrowRight size={16} />
        </Link>
      </header>
      <section className={styles.intro}>
        <div>
          <h1>Préparation des lots</h1>
          <p>
            Recherche de sources publiques, qualification des interlocuteurs et préparation des messages à partir d’une liste d’entreprises.
          </p>
        </div>
        <div className={styles.promise}>
          <Check size={20} />
          <div>
            <strong>Messages à valider</strong>
            <p>Ce processus n’envoie et ne programme aucun e-mail.</p>
          </div>
        </div>
      </section>
      {error && (
        <div className={styles.error} role="alert">
          {error}
          <button onClick={() => setError("")} aria-label="Fermer le message">
            <X size={18} />
          </button>
        </div>
      )}
      <nav className={styles.jumpLinks} aria-label="Préparation des prospects">
        <a href="#lots">Consulter les dossiers à traiter</a>
        <a href="#nouveau-lot">Préparer un nouveau lot</a>
      </nav>
      <div className={styles.builder} id="nouveau-lot">
        <section className={styles.card}>
          <div className={styles.cardHeading}>
            <span className={styles.step}>01</span>
            <div>
              <h2>Les entreprises à traiter</h2>
              <p>Liste libre, fichier CSV, sélection CRM ou recherche dans Sirene.</p>
            </div>
          </div>
          <label className={styles.label} htmlFor="companies">
            Un nom par ligne
          </label>
          <textarea
            id="companies"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              launchKey.current = null;
            }}
            placeholder={"Entreprise A\nEntreprise B\nEntreprise C"}
            rows={6}
          />
          <div className={styles.importRow}>
            <button type="button" onClick={() => file.current?.click()}>
              <Upload size={15} /> Importer un CSV
            </button>
            <span>
              {parsed.length} entreprise{parsed.length > 1 ? "s" : ""} dans la
              liste
            </span>
          </div>
          <input
            ref={file}
            hidden
            type="file"
            accept=".csv,.txt"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                if (f.size > 250000) {
                  setError("Le fichier doit faire moins de 250 Ko.");
                  return;
                }
                setText(await f.text());
                launchKey.current = null;
              }
              e.target.value = "";
            }}
          />
          {parseError && <p className={styles.errorText}>{parseError}</p>}
          <details className={styles.crmPicker}>
            <summary>
              Choisir dans le CRM <ChevronDown size={16} />
            </summary>
            <div className={styles.search}>
              <Search size={16} />
              <input
                aria-label="Rechercher une entreprise CRM"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Rechercher un compte…"
              />
            </div>
            <div className={styles.accounts}>
              {accounts.map((a) => (
                <label key={a.companyId}>
                  <input
                    type="checkbox"
                    checked={Boolean(selected[a.companyId])}
                    onChange={(e) => {
                      setSelected((v) => {
                        const next = { ...v };
                        if (e.target.checked) next[a.companyId] = a;
                        else delete next[a.companyId];
                        return next;
                      });
                      launchKey.current = null;
                    }}
                  />
                  <span>
                    <strong>{a.companyName}</strong>
                    <small>
                      {a.country} · {a.contacts} contacts existants
                    </small>
                  </span>
                </label>
              ))}
            </div>
          </details>
          <ProspectSourcingPanel selected={sourced} onSelect={addSourced} />
          {Object.keys(selected).length > 0 && (
            <div className={styles.chips}>
              {Object.values(selected).map((a) => (
                <button
                  key={a.companyId}
                  onClick={() => {
                    setSelected((v) => {
                      const n = { ...v };
                      delete n[a.companyId];
                      return n;
                    });
                    launchKey.current = null;
                  }}
                >
                  {a.companyName}
                  <X size={12} />
                </button>
              ))}
            </div>
          )}
          {Object.keys(sourced).length ? (
            <details className={styles.crmPicker} open>
              <summary>{Object.keys(sourced).length} issues du sourcing <ChevronDown size={16} aria-hidden="true" /></summary>
              <div className={styles.chips}>
                {Object.entries(sourced).map(([siren, account]) => <button
                  type="button" key={siren} aria-label={`Retirer ${account.companyName ?? siren} du lot`}
                  onClick={() => {
                    setSourced((current) => {
                      const remaining = { ...current };
                      delete remaining[siren];
                      return remaining;
                    });
                    launchKey.current = null;
                  }}
                >{account.companyName ?? siren}<X size={12} aria-hidden="true" /></button>)}
              </div>
            </details>
          ) : null}
          <details className={styles.help}>
            <summary>Format CSV accepté</summary>
            <code>company_name,website,country,linkedin_company_url</code>
            <p>
              Le nom suffit pour démarrer la résolution. Un site officiel ou une
              URL LinkedIn d’entreprise aide à éviter les homonymes.
            </p>
          </details>
        </section>
        <section className={`${styles.card} ${styles.config}`}>
          <div className={styles.cardHeading}>
            <span className={styles.step}>02</span>
            <div>
              <h2>Le cadre de recherche</h2>
              <p>Le même niveau d’exigence pour chaque compte.</p>
            </div>
          </div>
          <label className={styles.label}>
            Angle commercial
            <select
              value={config.campaign}
              onChange={(e) => {
                setConfig((c) => ({
                  ...c,
                  campaign: e.target.value as PipelineConfig["campaign"],
                }));
                launchKey.current = null;
              }}
            >
              <option value="auto">Évaluer Finance et Grands comptes</option>
              <option value="A">Finance & Accounting</option>
              <option value="B">Partenariats & Key Accounts</option>
            </select>
          </label>
          <div className={styles.deliverables}>
            {[
              "Analyse stratégique en 12 sections",
              "Signaux sourcés et contrôlés",
              "Champion et sponsor potentiels",
              "Premier message de moins de 100 mots",
              "Preuves et signature dans les cartes à relire",
            ].map((s) => (
              <div key={s}>
                <Check size={15} />
                {s}
              </div>
            ))}
          </div>
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={config.discoverEmployees}
              disabled={!settings?.apifyConfigured}
              onChange={(e) => {
                setConfig((c) => ({
                  ...c,
                  discoverEmployees: e.target.checked,
                  maxApifyUsd: e.target.checked
                    ? Math.max(c.maxApifyUsd, 1)
                    : 0,
                }));
                launchKey.current = null;
              }}
            />
            <span>
              <strong>Compléter les collaborateurs avec Apify</strong>
              <small>
                {settings?.apifyConfigured
                  ? "ScrapeForge · aucun compte LinkedIn personnel"
                  : "Clé Apify à configurer sur le serveur"}
              </small>
            </span>
          </label>
          {config.discoverEmployees && (
            <div className={styles.budgets}>
              <label>
                Budget total maximal ($)
                <input
                  type="number"
                  min="0.05"
                  max="100"
                  step="0.05"
                  value={config.maxApifyUsd}
                  onChange={(e) => {
                    setConfig((c) => ({
                      ...c,
                      maxApifyUsd: Number(e.target.value),
                    }));
                    launchKey.current = null;
                  }}
                />
              </label>
              <label>
                Profils max. / entreprise
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={config.maxProfiles}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setConfig((c) => ({ ...c, maxProfiles: n }));
                    launchKey.current = null;
                  }}
                />
              </label>
              <label>
                Plafond / entreprise ($)
                <input
                  type="number"
                  min="0.05"
                  max="5"
                  step="0.05"
                  value={config.perCompanyApifyUsd}
                  onChange={(e) => {
                    setConfig((c) => ({
                      ...c,
                      perCompanyApifyUsd: Number(e.target.value),
                    }));
                    launchKey.current = null;
                  }}
                />
              </label>
              <p>
                Le plafond est transmis à Apify. Un compte peut être
                partiellement collecté si ce plafond est atteint. Tous les
                profils reçus sont conservés.
              </p>
            </div>
          )}
          <button
            className={styles.launch}
            onClick={() => void launch()}
            disabled={
              busy ||
              !count ||
              count > 100 ||
              Boolean(parseError) ||
              !settings?.codexInstalled
            }
          >
            {busy ? (
              <LoaderCircle size={18} className={styles.spin} />
            ) : (
              <Play size={17} />
            )}{" "}
            Préparer un lot
            <ArrowRight size={18} />
          </button>
          <p className={styles.selectionCount} aria-live="polite">
            {count > 100 ? `${count} entreprises sélectionnées. La limite est de 100 par lot.`
              : count ? `${count} entreprise${count > 1 ? "s sélectionnées" : " sélectionnée"}`
              : "Ajoutez les entreprises à préparer."}
          </p>
          <p className={styles.runtime}>
            {settings?.codexInstalled
              ? "Moteur Codex local disponible"
              : settings ? "Moteur Codex local indisponible" : "Vérification du moteur local…"}
            . Le worker continue si l’onglet est fermé ; Windows et le serveur
            local doivent rester allumés.
          </p>
        </section>
      </div>
      <section id="lots" className={styles.runs} aria-labelledby="preparation-follow-up">
        <div className={styles.sectionHeading}>
          <div>
            <h2 id="preparation-follow-up" ref={runHeading} tabIndex={-1}>Dossiers de préparation</h2>
            {lastRead && <p>Dernier relevé le {date(lastRead)} · heure de Paris</p>}
          </div>
          <button type="button" onClick={() => void load()}>Actualiser la file</button>
        </div>
        {loadError && <p className={styles.error} role="alert">{loadError}{lastRead ? " Le relevé précédent reste affiché." : ""}</p>}
        {!lastRead && !loadError && <p role="status">Chargement des dossiers…</p>}
        {lastRead && !jobs.length ? (
          <div className={styles.empty}>
            <FileText size={28} aria-hidden="true" />
            <h3>Aucun lot de préparation</h3>
            <a href="#nouveau-lot">Préparer un lot</a>
          </div>
        ) : null}
        {jobs.length > 0 && (
          <div className={styles.runDetail}>
            <div className={styles.queueControls}>
              <label>Collecte
                <select value={collection} onChange={(event) => changeQueueFilters(event.target.value, queueScope)}>
                  <option value="">Tous les lots affichés</option>
                  {collectionIds.map((id) => <option key={id} value={id}>{collectionName(id)}</option>)}
                </select>
              </label>
              <label>Lot de préparation
                <select value={job?.id ?? ""} onChange={(event) => { setActive(event.target.value || null); setQueuePage(1); }}>
                  <option value="">Tous les lots de ce périmètre</option>
                  {scopedJobs.map((entry, index) => <option key={entry.id} value={entry.id}>
                    Lot {scopedJobs.length - index} · {sourcingNumber.format(entry.items.length)} dossiers · {jobLabels[entry.state]}
                  </option>)}
                </select>
              </label>
              <label>État du dossier
                <select value={queueScope} onChange={(event) => changeQueueFilters(collection, event.target.value as QueueScope)}>
                  {Object.entries(queueScopes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <label>Rechercher un dossier
                <input type="search" value={queueQuery} placeholder="Entreprise ou SIREN"
                  onChange={(event) => { setQueueQuery(event.target.value); setQueuePage(1); }} />
              </label>
            </div>
            <div className={styles.queueCounts} aria-label="Compteurs de préparation">
              {(["pending", "queued", "running", "blocked", "drafted"] as const).map((scope) => (
                <button key={scope} type="button" aria-pressed={queueScope === scope}
                  onClick={() => changeQueueFilters(collection, queueScope === scope ? "all" : scope)}>
                  <strong>{sourcingNumber.format(items.filter((item) => inQueueScope(item, scope)).length)}</strong>
                  <span>{queueScopes[scope]}</span>
                </button>
              ))}
            </div>
            {job && (
              <div className={styles.runHeading}>
                <p>{jobLabels[job.state]} · Créé le {date(job.createdAt)}</p>
                <div className={styles.actions}>
                  {job.items.some((item) => item.receipts.matchingPrepared) ? (
                    <Link href={`/prospects?workspace=tracking&crmView=emails&crmEmailTab=review&crmEmailBatch=${job.id}`}>
                      Ouvrir les brouillons à relire
                    </Link>
                  ) : null}
                  {job.state === "active" ? (
                    <button
                      disabled={busy}
                      onClick={() => void control("pause")}
                    >
                      <Pause size={14} /> Pause
                    </button>
                  ) : job.state === "paused" ? (
                    <button
                      disabled={busy}
                      onClick={() => void control("resume")}
                    >
                      <Play size={14} /> Reprendre
                    </button>
                  ) : null}
                  {job.items.some((i) => i.state === "failed") && (
                    <button
                      disabled={busy}
                      onClick={() => void control("retry")}
                    >
                      Reprendre les erreurs
                    </button>
                  )}
                  {["active", "paused"].includes(job.state) && (
                    <button
                      disabled={busy}
                      onClick={() => void control("cancel")}
                    >
                      Arrêter
                    </button>
                  )}
                  <a
                    href={`/api/prospect-factory/crm/enrichment/${job.id}/export`}
                  >
                    Exporter .md
                  </a>
                </div>
              </div>
            )}
            <p className={styles.queueTally}>
              {sourcingNumber.format(filtered.length)} dossier{filtered.length === 1 ? "" : "s"}
              {filtered.length !== items.length ? ` sur ${sourcingNumber.format(items.length)}` : ""} dans ce périmètre
            </p>
            <div className={styles.items}>
              {filtered.slice(offset, offset + queuePageSize).map((item) => {
                const companyId = item.prospectId ?? item.input.companyId;
                const matchingNote = typeof item.receipts.matchingSkipped === "string" ? item.receipts.matchingSkipped : null;
                return <article key={item.id}>
                  <div className={styles.itemName}>
                    <strong>{item.input.companyName ?? "Entreprise du CRM"}</strong>
                    <small>{[item.input.registrySiren ? "SIREN " + item.input.registrySiren : null, stageLabels[item.stage]].filter(Boolean).join(" · ")}</small>
                  </div>
                  <span className={`${styles.state} ${styles[item.state]}`}>
                    {item.state === "running" && <LoaderCircle size={13} className={styles.spin} aria-hidden="true" />}
                    {stateLabels[item.state]}
                  </span>
                  <div className={styles.itemActions}>
                    <button type="button" onClick={() => void show(item)}>Voir le dossier</button>
                    {companyId && (
                      <Link href={`/prospects?workspace=tracking&crmView=market&crmDrawer=${companyId}&crmDrawerTab=strategy`}>
                        Fiche CRM <ArrowRight size={13} />
                      </Link>
                    )}
                    {item.receipts.matchingPrepared === true && (
                      <Link href={`/prospects?workspace=tracking&crmView=emails&crmEmailTab=review&crmEmailBatch=${item.jobId}`}>
                        Brouillons du lot <ArrowRight size={13} />
                      </Link>
                    )}
                  </div>
                  {item.error && <p className={styles.itemError}>{item.error}</p>}
                  {matchingNote && matchingNote !== item.error && <p className={styles.itemInfo}>{matchingNote}</p>}
                </article>;
              })}
            </div>
            {!filtered.length && (
              <div className={styles.noMatches}>
                <p>{items.length ? "Aucun dossier pour ces filtres." : "Aucun dossier de préparation pour cette collecte."}</p>
                {!items.length && collection && (
                  <Link href={`/prospects/enrichment?sourcingRun=${encodeURIComponent(collection)}#sourcing`}>
                    Voir les entreprises collectées
                  </Link>
                )}
              </div>
            )}
            {pages > 1 && <nav aria-label="Pagination des dossiers" className={styles.queuePagination}>
              <button type="button" disabled={pageNumber === 1} onClick={() => setQueuePage(pageNumber - 1)}>Précédent</button>
              <span>Page {pageNumber} sur {pages}</span>
              <button type="button" disabled={pageNumber === pages} onClick={() => setQueuePage(pageNumber + 1)}>Suivant</button>
            </nav>}
          </div>
        )}
      </section>
      {preview && (
        <div
          ref={dialog}
          className={styles.overlay}
          role="dialog"
          aria-modal="true"
          aria-label="Dossier de prospection"
          onClick={() => setPreview(null)}
        >
          <section
            className={styles.preview}
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <div>
                <p className={styles.eyebrow}>DOSSIER DE PROSPECTION</p>
                <h2>{preview.input.companyName}</h2>
              </div>
              <button
                onClick={() => setPreview(null)}
                aria-label="Fermer le dossier"
              >
                <X size={22} />
              </button>
            </header>
            {preview.audit && (
              <p
                className={`${styles.audit} ${!preview.audit.passed ? styles.auditRejected : ""}`}
              >
                {preview.audit.passed ? "Audit validé" : "Audit à reprendre"} ·{" "}
                {preview.audit.summary}
              </p>
            )}
            {preview.audit && !preview.audit.passed && (
              <div className={styles.itemError}>
                <strong>Résultat non enregistré dans le CRM</strong>
                <ul>
                  {preview.audit.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              </div>
            )}
            {preview.research ? (
              <>
                <p>{preview.research.businessSummary}</p>
                <section className={styles.targetSummary}>
                  <h3>Interlocuteurs proposés</h3>
                  {preview.research.targets.map((t) => (
                    <p key={t.role}>
                      <strong>
                        {t.role === "entry_point"
                          ? "Point d’entrée"
                          : t.role === "potential_champion"
                            ? "Champion potentiel"
                            : "Sponsor potentiel"}
                      </strong>
                      <br />
                      {(
                        preview.receipts.targetDetails as
                          { contactRef: string; name: string }[] | undefined
                      )?.find((x) => x.contactRef === t.contactRef)?.name ??
                        preview.research!.people.find(
                          (x) => x.ref === t.contactRef,
                        )?.name ??
                        t.contactRef}
                      <br />
                      {t.rationale}
                    </p>
                  ))}
                </section>
                {preview.research.sections
                  .slice()
                  .sort((a, b) => a.number - b.number)
                  .map((s) => (
                    <details key={s.number}>
                      <summary>
                        {s.number}. {SECTION_TITLES[s.number - 1]}
                        <ChevronDown size={16} />
                      </summary>
                      <div className={styles.strategy}>
                        <StrategyMarkdown body={s.body} />
                      </div>
                      {s.sourceIds.map((id) => {
                        const source = preview.research!.sources.find(
                          (x) => x.id === id,
                        );
                        return (
                          source && (
                            <a
                              className={styles.source}
                              key={id}
                              href={source.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {source.title} ↗
                            </a>
                          )
                        );
                      })}
                    </details>
                  ))}
                {preview.research.email && (
                  <section className={styles.email}>
                    <h3>
                      {preview.audit?.passed &&
                      preview.research.verdict === "ready"
                        ? "Premier message à relire"
                        : "Brouillon non validé"}{" "}
                      · {wordCount(preview.research.email.body)} mots
                    </h3>
                    <strong>Objet : {preview.research.email.subject}</strong>
                    <div className={styles.prose}>
                      {preview.research.email.body}
                    </div>
                  </section>
                )}
                <p className={styles.itemInfo}>
                  {preview.research.limitations}
                </p>
              </>
            ) : (
              <p>
                Les résultats apparaîtront dès que la recherche sera terminée.
              </p>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
