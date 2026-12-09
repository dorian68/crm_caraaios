"use client";

import { type ReactNode, useEffect, useState } from "react";
import { CircleAlert, FileText, LoaderCircle } from "lucide-react";
import type { ProspectStrategyReport } from "@/lib/prospect-strategy";
import styles from "./prospect-strategy-view.module.css";

function inlineMarkdown(value: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>]+)/g;
  let position = 0;
  for (const match of value.matchAll(pattern)) {
    nodes.push(value.slice(position, match.index));
    if (match[1]) nodes.push(<strong key={match.index}>{match[1]}</strong>);
    else nodes.push(<a key={match.index} href={match[3] || match[4]} target="_blank" rel="noreferrer">{match[2] || match[4]}</a>);
    position = match.index + match[0].length;
  }
  nodes.push(value.slice(position));
  return nodes;
}

function tableCells(line: string) {
  return line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

/** Render the saved Markdown as React text and elements; embedded HTML remains text. */
export function StrategyMarkdown({ body }: { body: string }) {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  const fence = String.fromCharCode(96).repeat(3);
  for (let index = 0; index < lines.length;) {
    const start = index;
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    if (line.startsWith(fence)) {
      const content: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith(fence)) content.push(lines[index++]);
      index++;
      blocks.push(<pre key={start}><code>{content.join("\n")}</code></pre>);
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const content = inlineMarkdown(heading[2]);
      blocks.push(heading[1].length === 1 ? <h3 key={start}>{content}</h3>
        : heading[1].length === 2 ? <h4 key={start}>{content}</h4> : <h5 key={start}>{content}</h5>);
      index++;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { blocks.push(<hr key={start} />); index++; continue; }
    if (line.includes("|") && lines[index + 1]?.includes("|") && tableCells(lines[index + 1]).every((cell) => /^:?-{3,}:?$/.test(cell))) {
      const headers = tableCells(line);
      const rows: string[][] = [];
      index += 2;
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) rows.push(tableCells(lines[index++]));
      blocks.push(<div key={start} className={styles.tableScroll} tabIndex={0} role="region" aria-label={`Tableau : ${headers.join(", ")}`}>
        <table><thead><tr>{headers.map((cell, column) => <th key={column} scope="col">{inlineMarkdown(cell)}</th>)}</tr></thead>
          <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, column) => <td key={column}>{inlineMarkdown(cell)}</td>)}</tr>)}</tbody></table>
      </div>);
      continue;
    }
    const unordered = /^\s*[-*]\s+/.test(line);
    if (/^\s*>/.test(line)) {
      const quotation: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index])) quotation.push(lines[index++].replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={start}>{inlineMarkdown(quotation.join("\n"))}</blockquote>);
      continue;
    }
    const ordered = /^\s*\d+\.\s+/.test(line);
    if (unordered || ordered) {
      const pattern = unordered ? /^\s*[-*]\s+/ : /^\s*\d+\.\s+/;
      const items: ReactNode[] = [];
      while (index < lines.length && pattern.test(lines[index])) {
        items.push(<li key={index}>{inlineMarkdown(lines[index++].replace(pattern, ""))}</li>);
      }
      blocks.push(unordered ? <ul key={start}>{items}</ul> : <ol key={start}>{items}</ol>);
      continue;
    }
    const paragraph: string[] = [line];
    index++;
    while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|\s*[-*]\s|\s*\d+\.\s)/.test(lines[index])
      && !lines[index].startsWith(fence) && !lines[index].startsWith("|")) paragraph.push(lines[index++]);
    blocks.push(<p key={start}>{inlineMarkdown(paragraph.join("\n"))}</p>);
  }
  return <div className={styles.markdown}>{blocks}</div>;
}

export function ProspectStrategyView({ prospectId }: { prospectId: string }) {
  const [reports, setReports] = useState<ProspectStrategyReport[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const analyses = reports.filter((report) => report.kind === "analysis");
  const notes = reports.filter((report) => report.kind === "note");
  const selected = analyses.find((report) => report.id === selectedId) ?? analyses[0];

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}/strategy`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const payload = await response.json() as { reports?: ProspectStrategyReport[]; error?: string };
        if (!response.ok || !Array.isArray(payload.reports)) throw new Error(payload.error || "Les analyses n’ont pas pu être chargées.");
        if (!controller.signal.aborted) setReports(payload.reports);
      })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Chargement de la stratégie impossible."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [prospectId, retry]);

  return <div className={styles.page} aria-busy={loading}>
    <header className={styles.intro}><span><FileText size={16} aria-hidden="true" /> Dossier du compte</span><h2>Stratégie commerciale</h2><p>Retrouvez les analyses enregistrées pour préparer votre approche.</p></header>
    {loading ? <p className={styles.loading} role="status"><LoaderCircle size={18} aria-hidden="true" /> Chargement des analyses…</p> : null}
    {error ? <div className={styles.error} role="alert"><CircleAlert size={18} aria-hidden="true" /><div><p>{error}</p><button type="button" onClick={() => { setError(null); setLoading(true); setRetry((value) => value + 1); }}>Réessayer</button></div></div> : null}
    {!loading && !error && !reports.length ? <div className={styles.empty}><FileText size={25} aria-hidden="true" /><h3>Aucune analyse stratégique enregistrée</h3><p>Les analyses enregistrées pour cette entreprise apparaîtront ici.</p></div> : null}
    {selected ? <>
      {analyses.length > 1 ? <label className={styles.version}>Version de l’analyse<select value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>{analyses.map((report) => <option key={report.id} value={report.id}>{report.title}</option>)}</select></label> : null}
      <article className={styles.report} aria-label={selected.title}>
        <header className={styles.reportHeader}><strong>{selected.title}</strong><span>{selected.partCount}/{selected.expectedPartCount} partie{selected.expectedPartCount > 1 ? "s" : ""} · {selected.missingParts.length ? "Analyse incomplète" : "Analyse complète"}</span></header>
        {selected.missingParts.length ? <p className={styles.incomplete} role="status">Parties non retrouvées : {selected.missingParts.join(", ")}.</p> : null}
        <StrategyMarkdown body={selected.body} />
        {selected.sourceUrls.length ? <footer className={styles.sources}><strong>Sources associées</strong><ul>{selected.sourceUrls.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}</ul></footer> : null}
      </article>
    </> : null}
    {notes.length ? <section className={styles.notes} aria-label="Compléments et corrections"><h3>Compléments et corrections</h3><p>Ces notes complètent l’analyse et conservent les précisions apportées au dossier.</p>{notes.map((note) => <details key={note.id} className={styles.report}><summary>{note.title}</summary><StrategyMarkdown body={note.body} />{note.sourceUrls.length ? <footer className={styles.sources}><strong>Sources associées</strong><ul>{note.sourceUrls.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}</ul></footer> : null}</details>)}</section> : null}
  </div>;
}
