"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Download, RefreshCw, X } from "lucide-react";
import type { ProspectingPerformance } from "@/lib/prospecting-performance-contract";
import { ProspectSourcingSummary } from "./prospect-sourcing-summary";
import styles from "./prospecting-performance-workspace.module.css";

type Account = ProspectingPerformance["accounts"][number];
type Target = ProspectingPerformance["targets"][number];
type Send = ProspectingPerformance["sends"][number];
type AccountResult = {
  account: Account;
  signalEvidence?: Account | Target;
  signal: string;
  box: string | null | undefined;
  origin: string | null | undefined;
  approached: boolean;
  mature: boolean;
  reply: boolean;
  positive: boolean;
  opposition: boolean;
  bounce: boolean;
  firstSendLink?: string | null;
  firstReplyLink?: string | null;
  recentReturn?: ProspectingPerformance["returns"][number];
};

const endpoint = "/api/prospect-factory/crm/prospecting-performance";
const knownSignals = [
  "Fait daté et documenté",
  "Activité documentée",
  "Signal opérationnel à compléter",
  "Signal à confirmer",
];
const historicalSignal = "À harmoniser";
const unknownSignal = "Non renseigné";
const all = "";
const unknownSector = "Secteur non renseigné";
const unknownSize = "Effectif inconnu";
const unknownTerritory = "Territoire non renseigné";
const broadSizes = [
  [0, 0, "0"],
  [1, 5, "1 à 5"],
  [6, 9, "6 à 9"],
  [10, 19, "10 à 19"],
  [20, 49, "20 à 49"],
  [50, Infinity, "50 et plus"],
] as const;
const humanKinds = new Set(["reply", "positive", "referral", "opposition"]);
const returnLabels: Readonly<Record<string, string>> = { reply: "Réponse humaine", positive: "Intérêt explicite", referral: "Redirection",
  opposition: "Opposition", bounce: "Non-remise directe", delay: "Retard de remise", challenge: "Validation antispam",
  auto: "Réponse automatique", auto_referral: "Redirection automatique" };
const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "Europe/Paris" });
const dateTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });
const quantity = new Intl.NumberFormat("fr-FR");
const percentage = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 });
const horizonChoices = [["48", "48 h"], ["168", "J+7"], ["336", "J+14"]] as const;
const dimensions = [
  ["sector", "Secteur"],
  ["division", "Division APE"],
  ["size", "Taille d’entreprise"],
  ["sectorSize", "Secteur × taille"],
  ["sectorQuality", "Qualité du secteur"],
  ["signal", "Qualité du signal"],
  ["territory", "Territoire"],
  ["box", "Type de boîte"],
  ["origin", "Origine de la sélection"],
] as const;
type Dimension = typeof dimensions[number][0];
const qualityLabels: Record<string, string> = {
  official: "Registre officiel",
  registry: "Registre officiel",
  documented: "Activité documentée",
  indicative: "Indication à vérifier",
  ambiguous: "Activités divergentes",
  unmapped: "Libellé à arbitrer",
  missing: "Non renseigné",
  unknown: "Non renseigné",
};
const pageSize = 25;

function formatCount(value: number) {
  return quantity.format(value);
}

function formatRate(value: number, denominator: number) {
  return denominator ? percentage.format(value / denominator) : "—";
}

function formatDate(value: string | null | undefined) {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? date.format(parsed) : "—";
}

function formatDateTime(value: string | null | undefined) {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? dateTime.format(parsed) : "—";
}

function sourceLink(value: string | null | undefined) {
  return value && /^https?:\/\//i.test(value) ? value : undefined;
}

function signalLabel(value: string | null | undefined) {
  const text = value?.trim();
  if (!text || ["non renseigné", "non documenté", "inconnu", "—"].includes(text.toLowerCase())) return unknownSignal;
  return knownSignals.find((level) => level.toLowerCase() === text.toLowerCase()) ?? historicalSignal;
}

function sectorLabel(account: Account) {
  return account.sector?.trim() || unknownSector;
}

function sizeLabel(account: Account) {
  const value = account.employeeBand?.trim();
  if (!value || ["inconnu", "non renseigné", "—"].includes(value.toLowerCase())) return unknownSize;
  const parsed = value.match(/^(\d+(?:[ \u00a0\u202f]\d{3})*)(?:\s*(?:à|ou|[-–—])\s*(\d+(?:[ \u00a0\u202f]\d{3})*)|(\s*et plus|\+))?$/i);
  if (!parsed) return value;
  const lower = Number(parsed[1].replace(/\s/g, ""));
  const upper = parsed[2] ? Number(parsed[2].replace(/\s/g, "")) : parsed[3] ? Infinity : lower;
  return broadSizes.find(([from, to]) => lower >= from && upper <= to)?.[2] ?? "Tranche à cheval sur plusieurs classes";
}

function territoryLabel(account: Account) {
  return account.territory?.trim() || unknownTerritory;
}

function sectorProof(account: Account) {
  return account.sectorQuality ? qualityLabels[account.sectorQuality] ?? account.sectorQuality : "Non renseigné";
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string | null) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

function groupLabel(row: AccountResult, dimension: Dimension) {
  switch (dimension) {
    case "sector": return sectorLabel(row.account);
    case "division": return row.account.ape?.trim().match(/^\d{2}/)?.[0] ?? "Division APE non renseignée";
    case "size": return sizeLabel(row.account);
    case "sectorSize": return `${sectorLabel(row.account)} / ${sizeLabel(row.account)}`;
    case "sectorQuality": return sectorProof(row.account);
    case "signal": return row.signal;
    case "territory": return territoryLabel(row.account);
    case "box": return row.box?.trim() || "Type de boîte non renseigné";
    case "origin": return row.origin === "extension" ? "Extension" : row.origin === "selection" ? "Sélection initiale" : row.origin?.trim() || "Origine non renseignée";
  }
}

function projectTargets(targets: Target[], campaign: string, initial?: Send) {
  if (initial) return targets.find((target) => target.campaign === initial.campaign);
  if (campaign) return targets.find((target) => target.campaign === campaign);
  return targets.length === 1 ? targets[0] : undefined;
}

function buildResults(data: ProspectingPerformance, campaign: string, hours: number) {
  const cutoff = data.gmailAsOf ? Date.parse(data.gmailAsOf) : -Infinity;
  const sends = data.sends.filter((send) => !campaign || send.campaign === campaign);
  const targets = data.targets.filter((target) => !campaign || target.campaign === campaign);
  const sendsByAccount = groupBy(sends, (send) => send.accountId);
  const targetsByAccount = groupBy(targets, (target) => target.accountId);
  const returnsBySend = groupBy(data.returns, (reply) => reply.sendId);
  const resultRows: AccountResult[] = [];

  for (const account of data.accounts) {
    const accountSends = sendsByAccount.get(account.id) ?? [];
    const accountTargets = targetsByAccount.get(account.id) ?? [];
    if (campaign && !accountSends.length && !accountTargets.length) continue;
    let first: Send | undefined;
    let firstTime = Infinity;
    let firstInitial: Send | undefined;
    let firstInitialTime = Infinity;
    for (const send of accountSends) {
      const time = Date.parse(send.at);
      if (!Number.isFinite(time)) continue;
      if (time < firstTime || (time === firstTime && (!first || send.id < first.id))) {
        first = send;
        firstTime = time;
      }
      if (send.phase === "initial" && (time < firstInitialTime || (time === firstInitialTime && (!firstInitial || send.id < firstInitial.id)))) {
        firstInitial = send;
        firstInitialTime = time;
      }
    }
    if (!campaign && firstInitial) {
      first = firstInitial;
      firstTime = firstInitialTime;
    }

    const target = projectTargets(accountTargets, campaign, first);
    const signalEvidence = target ?? (!campaign && !first ? account : undefined);
    const signal = signalLabel(signalEvidence?.signal ?? first?.signal);
    const horizon = firstTime + hours * 3_600_000;
    const mature = Boolean(first) && horizon <= cutoff;
    let reply = false;
    let positive = false;
    let opposition = false;
    let bounce = false;
    let firstReplyTime = Infinity;
    let firstReplyLink: string | null | undefined;
    let recentReturn: AccountResult["recentReturn"];
    if (first) {
      for (const send of accountSends) {
        const sentAt = Date.parse(send.at);
        if (send.campaign !== first.campaign || sentAt < firstTime) continue;
        for (const event of returnsBySend.get(send.id) ?? []) {
          const occurredAt = Date.parse(event.at);
          if (!(occurredAt >= sentAt)) continue;
          if (occurredAt > cutoff && (!recentReturn || occurredAt > Date.parse(recentReturn.at))) recentReturn = event;
          if (!mature || occurredAt > horizon) continue;
          if (humanKinds.has(event.kind)) {
            reply = true;
            if (occurredAt < firstReplyTime) {
              firstReplyTime = occurredAt;
              firstReplyLink = event.link;
            }
          }
          if (event.kind === "positive") positive = true;
          if (event.kind === "opposition") opposition = true;
          if (event.kind === "bounce" && send.id === first.id) bounce = true;
        }
      }
    }
    resultRows.push({ account, signalEvidence, signal, box: target?.box ?? first?.box, origin: target?.origin,
      approached: Boolean(first), mature, reply, positive, opposition, bounce, firstSendLink: first?.link, firstReplyLink, recentReturn });
  }

  const accounts = new Set(data.accounts.map((account) => account.id));
  const unattributed = sends.filter((send) => !send.accountId || !accounts.has(send.accountId)).length;
  return { rows: resultRows, sendCount: sends.length, unattributed };
}

function summarize(rows: AccountResult[]) {
  const result = { companies: rows.length, sector: 0, sectorReview: 0, sectorConflicts: 0, resolvedConflicts: 0, size: 0, documented: 0,
    dated: 0, signalReview: 0, signalUnknown: 0, historical: 0, approached: 0, mature: 0, replies: 0,
    positives: 0, oppositions: 0, bounces: 0 };
  for (const row of rows) {
    const proof = row.account.sectorQuality;
    if (proof === "official" || proof === "registry" || proof === "documented") result.sector++;
    else result.sectorReview++;
    if (resolvedSectorConflict(row.account)) result.resolvedConflicts++;
    else if (row.account.sectorConflict || row.account.sectorReview?.originalConflict) result.sectorConflicts++;
    if (sizeLabel(row.account) !== unknownSize) result.size++;
    if (row.signal === knownSignals[0]) result.dated++;
    if (row.signal === knownSignals[0] || row.signal === knownSignals[1]) result.documented++;
    if (row.signal === knownSignals[2] || row.signal === knownSignals[3]) result.signalReview++;
    if (row.signal === unknownSignal) result.signalUnknown++;
    if (row.signal === historicalSignal) result.historical++;
    if (row.approached) result.approached++;
    if (row.mature) result.mature++;
    if (row.reply) result.replies++;
    if (row.positive) result.positives++;
    if (row.opposition) result.oppositions++;
    if (row.bounce) result.bounces++;
  }
  return result;
}

function resolvedSectorConflict(account: Account) {
  return Boolean(account.sectorReview?.status === "verified" && (account.sectorConflict || account.sectorReview.originalConflict));
}

function matchesSectorProof(account: Account, proof: string) {
  switch (proof) {
    case "": return true;
    case "conflict": return Boolean(account.sectorConflict || account.sectorReview?.originalConflict) && !resolvedSectorConflict(account);
    case "resolved_conflict": return resolvedSectorConflict(account);
    case "review_insufficient": return account.sectorReview?.status === "insufficient";
    default: return sectorProof(account) === proof;
  }
}

function sortAlphabetically(left: string, right: string) {
  return left.localeCompare(right, "fr-FR", { numeric: true });
}

function metricValue(count: number, denominator: number) {
  return denominator ? `${formatCount(count)} / ${formatCount(denominator)} · ${formatRate(count, denominator)}` : "—";
}

function prospectHref(id: string) {
  const query = new URLSearchParams({ workspace: "tracking", crmView: "prospecting", crmDrawer: id, crmDrawerTab: "tracking" });
  return `/prospects?${query}`;
}

function exportSegments(rows: { name: string; scores: ReturnType<typeof summarize> }[], hours: string) {
  const csvEscape = (value: string | number) => {
    const text = String(value).replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""');
    return `"${text}"`;
  };
  const headings = ["Segment", "Recul en heures", "Entreprises", "Secteurs sourcés", "Effectifs connus", "Signaux documentés",
    "Approchées", "Avec recul complet", "Réponses humaines", "Intérêts", "Oppositions", "Non-remises"];
  const data = rows.map(({ name, scores }) => [name, hours, scores.companies, scores.sector, scores.size, scores.documented,
    scores.approached, scores.mature, scores.replies, scores.positives, scores.oppositions, scores.bounces]);
  const content = [headings, ...data].map((row) => row.map(csvEscape).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "pilotage-prospection-segments.csv";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function Metric({ label, value, note }: { label: string; value: string; note: string }) {
  return <div className={styles.metric}><span>{label}</span><strong>{value}</strong><small>{note}</small></div>;
}

export function ProspectingPerformanceWorkspace({ refreshToken = 0, onOpenAccount }: { refreshToken?: number; onOpenAccount: (id: string) => void }) {
  const [attempt, setAttempt] = useState(0);
  const request = `${refreshToken}:${attempt}`;
  const [result, setResult] = useState<{ request: string; data?: ProspectingPerformance; error?: string }>();
  const [campaign, setCampaign] = useState(all);
  const [hours, setHours] = useState("48");
  const [territory, setTerritory] = useState(all);
  const [signal, setSignal] = useState(all);
  const [proof, setProof] = useState(all);
  const [dimension, setDimension] = useState<Dimension>("sector");
  const [segment, setSegment] = useState<string>();
  const [page, setPage] = useState(1);
  const detailRef = useRef<HTMLDivElement>(null);
  const segmentButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) throw new Error("Votre session ne permet plus d’accéder à ce relevé.");
          throw new Error("Le relevé de prospection est indisponible.");
        }
        const data = await response.json() as ProspectingPerformance;
        if (!controller.signal.aborted) setResult({ request, data });
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = error instanceof Error && !(error instanceof TypeError) ? error.message : "Le relevé n’a pas pu être rechargé.";
        setResult((previous) => ({ request, data: previous?.data, error: message }));
      } finally {
        loading = false;
      }
    }
    const refreshVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    void refresh();
    const timer = window.setInterval(refreshVisible, 30_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [request]);

  const data = result?.data;
  const loading = result?.request !== request;
  const report = useMemo(() => data ? buildResults(data, campaign, Number(hours)) : null, [data, campaign, hours]);
  const territories = useMemo(() => Array.from(new Set(report?.rows.map((row) => territoryLabel(row.account)))).sort(sortAlphabetically), [report]);
  const proofs = useMemo(() => Array.from(new Set(report?.rows.map((row) => sectorProof(row.account)))).sort(sortAlphabetically), [report]);
  const visible = useMemo(() => (report?.rows ?? []).filter((row) =>
    (!territory || territoryLabel(row.account) === territory) && (!signal || row.signal === signal) &&
    matchesSectorProof(row.account, proof)), [report, territory, signal, proof]);
  const total = useMemo(() => summarize(visible), [visible]);
  const recentReturns = visible.filter((row) => row.recentReturn).length;
  const groups = useMemo(() => Array.from(groupBy(visible, (row) => groupLabel(row, dimension)), ([name, rows]) => ({
    name, rows, scores: summarize(rows),
  })).sort((left, right) => right.scores.companies - left.scores.companies || sortAlphabetically(left.name, right.name)), [visible, dimension]);
  const selected = groups.find((group) => group.name === segment);
  const members = useMemo(() => [...(selected?.rows ?? [])].sort((a, b) => sortAlphabetically(a.account.name, b.account.name)), [selected]);
  const totalPages = Math.max(1, Math.ceil(members.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const memberOffset = (currentPage - 1) * pageSize;
  const dimensionName = dimensions.find(([key]) => key === dimension)?.[1];

  function resetDetail() {
    setSegment(undefined);
    setPage(1);
  }

  function closeSegment() {
    resetDetail();
    window.requestAnimationFrame(() => segmentButtonRef.current?.focus());
  }

  function openSegment(name: string, button: HTMLButtonElement) {
    if (segment === name) {
      closeSegment();
      return;
    }
    segmentButtonRef.current = button;
    setSegment(name);
    setPage(1);
    window.requestAnimationFrame(() => detailRef.current?.focus());
  }

  return <section className={styles.workspace} aria-labelledby="prospecting-performance-title" aria-busy={loading}>
    <header className={styles.heading}>
      <div>
        <h2 id="prospecting-performance-title">Pilotage de la prospection</h2>
        {data ? <p>Fiches et envois confirmés actualisés le {formatDateTime(data.crmAsOf)} · Relevé des retours Gmail au {formatDateTime(data.gmailAsOf)} (heure de Paris)</p> : null}
      </div>
      <button type="button" className={styles.button} onClick={() => setAttempt((value) => value + 1)} disabled={loading}>
        <RefreshCw size={15} aria-hidden="true" /> Recharger le relevé
      </button>
    </header>
    {result?.error ? <p className={styles.notice} role="alert">{result.error}{data ? " Le relevé précédent reste affiché." : ""}</p> : null}
    <ProspectSourcingSummary refreshToken={request} />
    {!data && loading ? <p className={styles.notice} role="status">Chargement du relevé de prospection…</p> : null}
    {data && report ? <>
      <fieldset className={styles.filters}>
        <legend>Périmètre du relevé</legend>
        <label>Campagne<select value={campaign} onChange={(event) => {
          setCampaign(event.target.value); setTerritory(all); setSignal(all); setProof(all); resetDetail();
        }}>
          <option value={all}>Toutes les entreprises CRM</option>
          {data.campaigns.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <label>Recul<select value={hours} onChange={(event) => setHours(event.target.value)}>
          {horizonChoices.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Territoire<select value={territory} onChange={(event) => { setTerritory(event.target.value); resetDetail(); }}>
          <option value={all}>Tous les territoires</option>
          {territories.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        <label>Qualité du signal<select value={signal} onChange={(event) => { setSignal(event.target.value); resetDetail(); }}>
          <option value={all}>Tous les niveaux</option>
          {[...knownSignals, historicalSignal, unknownSignal].map((name) => <option key={name}>{name}</option>)}
        </select></label>
        <label>Preuve du secteur<select value={proof} onChange={(event) => { setProof(event.target.value); resetDetail(); }}>
          <option value={all}>Toutes les preuves</option>
          <option value="conflict">Écarts à vérifier</option>
          <option value="resolved_conflict">Écarts arbitrés</option>
          <option value="review_insufficient">Dossiers revus, preuve insuffisante</option>
          {proofs.map((name) => <option key={name}>{name}</option>)}
        </select></label>
      </fieldset>

      <div className={styles.metrics} aria-label="Résultats de prospection">
        <Metric label="Entreprises" value={formatCount(total.companies)} note={`${formatCount(total.approached)} approchées · ${formatCount(total.companies - total.approached)} sans envoi confirmé${total.mature ? ` · ${formatCount(total.mature)} avec recul complet` : ""}`} />
        <Metric label="Réponses humaines" value={formatRate(total.replies, total.mature)} note={`${formatCount(total.replies)} entreprises répondantes${total.mature ? ` / ${formatCount(total.mature)}` : ""}`} />
        <Metric label="Intérêts explicites" value={formatRate(total.positives, total.mature)} note={`${formatCount(total.positives)} intérêts · ${formatCount(total.oppositions)} oppositions`} />
        <Metric label="Non-remises directes" value={formatRate(total.bounces, total.mature)} note={`${formatCount(total.bounces)} premiers messages en échec${total.mature ? ` / ${formatCount(total.mature)}` : ""}`} />
      </div>
      {total.companies && !total.mature ? <p className={styles.notice} role="status">Aucun premier envoi confirmé avec le recul sélectionné.</p> : null}
      {recentReturns > 0 ? <p className={styles.notice}>{formatCount(recentReturns)} {recentReturns === 1 ? "entreprise a un retour" : "entreprises ont un retour"} rapproché dans le CRM depuis le relevé Gmail. Les taux conservent le recul du relevé.</p> : null}

      <div className={styles.quality} aria-label="Qualité des données">
        <Metric label="Secteurs sourcés" value={formatRate(total.sector, total.companies)} note={[`${formatCount(total.sector)} sur ${formatCount(total.companies)}`, `${formatCount(total.sectorReview)} sans preuve suffisante`, total.resolvedConflicts ? `${formatCount(total.resolvedConflicts)} écarts arbitrés` : null, total.sectorConflicts ? `${formatCount(total.sectorConflicts)} écarts à vérifier` : null].filter(Boolean).join(" · ")} />
        <Metric label="Effectifs renseignés" value={formatRate(total.size, total.companies)} note={`${formatCount(total.size)} sur ${formatCount(total.companies)}`} />
        <Metric label="Signaux documentés" value={formatRate(total.documented, total.companies)} note={`${formatCount(total.documented)} sur ${formatCount(total.companies)} dont ${formatCount(total.dated)} faits datés`} />
        <Metric label="Signaux à revoir" value={formatCount(total.signalReview)} note={`${formatCount(total.historical)} à harmoniser · ${formatCount(total.signalUnknown)} non renseignés`} />
      </div>

      <section className={styles.panel} aria-labelledby="prospecting-segments-title">
        <div className={styles.panelHeading}>
          <div><h3 id="prospecting-segments-title">Analyse par segment</h3><p>Sélectionnez un segment pour retrouver les entreprises et leurs sources.</p></div>
          <div className={styles.actions}>
            <label>Dimension<select value={dimension} onChange={(event) => { setDimension(event.target.value as Dimension); resetDetail(); }}>
              {dimensions.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select></label>
            <button type="button" className={styles.button} onClick={() => exportSegments(groups, hours)} disabled={!groups.length}>
              <Download size={15} aria-hidden="true" /> Exporter les segments
            </button>
          </div>
        </div>
        {groups.length ? <div className={styles.tableWrap} role="region" aria-label="Tableau des segments" tabIndex={0}>
          <table><thead><tr>
            <th scope="col">{dimensionName}</th><th scope="col">Entreprises</th><th scope="col">Approchées</th><th scope="col">Recul complet</th>
            <th scope="col">Signaux documentés</th><th scope="col">Réponses</th><th scope="col">Intérêts</th><th scope="col">Oppositions</th><th scope="col">Non-remises</th>
          </tr></thead><tbody>
            {groups.map(({ name, scores }) => <tr key={name}>
              <th scope="row"><button type="button" className={styles.segmentLink} aria-expanded={segment === name} onClick={(event) => openSegment(name, event.currentTarget)}>
                {name}<ChevronRight size={14} aria-hidden="true" />
              </button></th>
              <td>{formatCount(scores.companies)}</td><td>{formatCount(scores.approached)}</td><td>{formatCount(scores.mature)}</td>
              <td>{metricValue(scores.documented, scores.companies)}</td><td>{metricValue(scores.replies, scores.mature)}</td>
              <td>{metricValue(scores.positives, scores.mature)}</td><td>{scores.mature ? formatCount(scores.oppositions) : "—"}</td>
              <td>{metricValue(scores.bounces, scores.mature)}</td>
            </tr>)}
          </tbody></table>
        </div> : <p className={styles.notice}>Aucune entreprise pour ce périmètre.</p>}
      </section>

      {selected ? <div className={styles.panel} ref={detailRef} tabIndex={-1} role="region" aria-labelledby="prospecting-accounts-title">
        <div className={styles.panelHeading}><div>
          <h3 id="prospecting-accounts-title">{selected.name}</h3>
          <p>{formatCount(members.length)} {members.length === 1 ? "entreprise" : "entreprises"}</p>
        </div><button type="button" className={styles.button} onClick={closeSegment}><X size={15} aria-hidden="true" /> Fermer le détail</button></div>
        <div className={styles.tableWrap} role="region" aria-label="Entreprises du segment" tabIndex={0}>
          <table><thead><tr><th scope="col">Entreprise</th><th scope="col">Secteur</th><th scope="col">Effectif</th><th scope="col">Signal</th><th scope="col">Premier contact</th></tr></thead>
            <tbody>{members.slice(memberOffset, memberOffset + pageSize).map((row) => {
              const { account, signalEvidence } = row;
              const sectorUrl = sourceLink(account.sectorUrl);
              const oppositionUrl = sourceLink(account.commercialOppositionUrl);
              const signalUrl = sourceLink(signalEvidence?.signalUrl);
              const employeeUrl = sourceLink(account.employeeUrl);
              const sentUrl = sourceLink(row.firstSendLink);
              const replyUrl = sourceLink(row.firstReplyLink);
              const recentReturnUrl = sourceLink(row.recentReturn?.link);
              const dateKind = signalEvidence?.signalDateType;
              const signalDateType = dateKind === "event" ? "Événement" : dateKind === "publication de modification" ? "Publication de modification" : dateKind === "publication" ? "Publication" : "Date source";
              return <tr key={account.id}>
                <th scope="row"><a href={prospectHref(account.id)} onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onOpenAccount(account.id);
                }}>{account.name}</a>
                  <small>{[account.siren && `SIREN ${account.siren}`, account.city, account.territory].filter(Boolean).join(" · ")}</small>
                  {account.commercialOpposition ? <small>{oppositionUrl ? <a href={oppositionUrl} target="_blank" rel="noopener noreferrer">Opposition à la prospection publiée</a> : "Opposition à la prospection publiée"}</small> : null}
                </th>
                <td>{sectorLabel(account)}<small>{[account.ape, sectorProof(account), account.sectorSource].filter(Boolean).join(" · ")}</small>
                  {(account.sectorConflict || account.sectorReview) && account.sectorRaw ? <small>Libellé d’origine · {account.sectorRaw}</small> : null}
                  {sectorUrl ? <small><a href={sectorUrl} target="_blank" rel="noopener noreferrer">Source du secteur</a></small> : null}
                  {account.sectorReview ? <details>
                    <summary>{resolvedSectorConflict(account) ? "Écart arbitré" : account.sectorReview.status === "verified" ? "Secteur vérifié" : "Preuve insuffisante"} · {formatDate(account.sectorReview.at)}</summary>
                    <small>{account.sectorReview.proof}</small>
                    <small>{account.sectorReview.identity}</small>
                    {account.sectorReview.url && account.sectorReview.url !== sectorUrl ? <small><a href={account.sectorReview.url} target="_blank" rel="noopener noreferrer">Source de la vérification</a></small> : null}
                    {account.sectorReview.relatedUrls.map((url, index) => url ? <small key={url}><a href={url} target="_blank" rel="noopener noreferrer">Source complémentaire {index + 1}</a></small> : null)}
                  </details> : null}</td>
                <td>{sizeLabel(account)}
                  {account.employeeBand && account.employeeBand !== sizeLabel(account) && sizeLabel(account) !== unknownSize ? <small>Tranche d’origine · {account.employeeBand}</small> : null}
                  {account.employeeYear || account.employeeScope ? <small>{[account.employeeScope === "legal_unit" ? "Unité légale" : account.employeeScope === "scope_unverified" ? "Périmètre à confirmer" : account.employeeScope, account.employeeYear && `Millésime ${account.employeeYear}`].filter(Boolean).join(" · ")}</small> : null}
                  {employeeUrl ? <small><a href={employeeUrl} target="_blank" rel="noopener noreferrer">Source de l’effectif</a></small> : null}</td>
                <td>{row.signal}{signalEvidence?.signalDate ? <small>{signalDateType} · {formatDate(signalEvidence.signalDate)}</small> : null}
                  {signalUrl ? <small><a href={signalUrl} target="_blank" rel="noopener noreferrer">Source du signal</a></small> : null}</td>
                <td>{row.approached ? row.mature ? "Recul complet" : "Recul en cours" : "Aucun départ confirmé"}
                  {row.mature && (row.reply || row.bounce) ? <small>{row.opposition ? "Opposition" : row.positive ? "Intérêt explicite" : row.reply ? "Réponse humaine" : "Non-remise directe"}</small> : null}
                  {sentUrl ? <small><a href={sentUrl} target="_blank" rel="noopener noreferrer">Voir le premier envoi</a></small> : null}
                  {replyUrl ? <small><a href={replyUrl} target="_blank" rel="noopener noreferrer">Voir la première réponse humaine</a></small> : null}
                  {row.recentReturn ? <small>{recentReturnUrl
                    ? <a href={recentReturnUrl} target="_blank" rel="noopener noreferrer">{returnLabels[row.recentReturn.kind] ?? "Retour rapproché"}</a>
                    : returnLabels[row.recentReturn.kind] ?? "Retour rapproché"} · {formatDateTime(row.recentReturn.at)}</small> : null}</td>
              </tr>;
            })}</tbody></table>
        </div>
        {totalPages > 1 ? <div className={styles.pagination}>
          <span>Page {formatCount(currentPage)} sur {formatCount(totalPages)}</span>
          <button type="button" className={styles.button} onClick={() => setPage(currentPage - 1)} disabled={currentPage === 1}>Précédent</button>
          <button type="button" className={styles.button} onClick={() => setPage(currentPage + 1)} disabled={currentPage === totalPages}>Suivant</button>
        </div> : null}
      </div> : null}

      <details className={styles.method}>
        <summary>Périmètre et méthode</summary>
        <p>Le recul démarre au premier envoi confirmé de la campagne sélectionnée, y compris pour un lot de relances. Toutes campagnes confondues, chaque entreprise compte une fois. Le calcul prend son premier message initial confirmé, ou son premier départ confirmé si aucun message initial n’est disponible. Les réponses dans la même campagne et la non-remise du message de départ se mesurent sur les entreprises ayant le recul complet.</p>
        <p>Le relevé contient {formatCount(report.sendCount)} envois confirmés dans la campagne sélectionnée{report.unattributed ? `, dont ${formatCount(report.unattributed)} à rapprocher d’une entreprise CRM` : ""}.</p>
        {data.latestLinkedActivityAt ? <p>Dernière activité CRM rapprochée le {formatDateTime(data.latestLinkedActivityAt)}.</p> : null}
      </details>
    </> : null}
  </section>;
}
