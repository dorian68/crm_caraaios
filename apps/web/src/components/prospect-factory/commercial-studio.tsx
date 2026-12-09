"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronRight, CircleAlert, FileText, Layers3, LoaderCircle, Plus, Save, Sparkles, Upload, X } from "lucide-react";
import { KNOWLEDGE_BLOCK_DEFINITIONS, type CommercialChannel, type KnowledgeBlock, type KnowledgeBlockDraft, type KnowledgeDocument, type KnowledgeDocumentSummary, type KnowledgeKind, type KnowledgeLibrary, type KnowledgeSourceRef } from "@/lib/commercial-knowledge-contract";
import type { CommercialAsset, CommercialAssetSummary, CommercialGenerationSettings, CommercialOutput } from "@/lib/commercial-generation-contract";
import type { TrackedProspect } from "@/lib/prospect-factory-crm-contract";
import styles from "./commercial-studio.module.css";

type Step = "documents" | "blocks" | "assemble" | "result";
type BlockEditor = KnowledgeBlockDraft & { id?: string; version?: number };
type Account = { companyId: string; companyName: string; country: string };
const steps: Array<[Step, string]> = [["documents", "Documents"], ["blocks", "Blocs"], ["assemble", "Assemblage"], ["result", "Résultat"]];
const channels: Array<[CommercialChannel, string]> = [["cold_call", "Script d’appel"], ["cold_email", "Premier e-mail"], ["follow_up", "Relance"]];
const knowledge = "/api/prospect-factory/crm/commercial/knowledge";
const generations = "/api/prospect-factory/crm/commercial/generations";
const date = (v: string) => new Date(v).toLocaleDateString("fr-FR");
const refKey = (b: { id: string; version: number }) => `${b.id}:${b.version}`;
const clone = <T,>(v: T) => structuredClone(v);
async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const result = await response.json().catch(() => null) as T & { error?: string };
  if (!response.ok) throw new Error(response.status === 401 ? "Session CRM requise pour accéder au studio commercial." : result?.error || "Cette opération n’a pas abouti.");
  if (!result) throw new Error("Le serveur a renvoyé une réponse vide.");
  return result;
}
const body = (value: unknown) => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) });
const blockDraft = (kind: KnowledgeKind = "offer"): BlockEditor => ({ kind, title: "", offerKey: null, fields: {}, allowedChannels: ["cold_call", "cold_email", "follow_up"], sourceMode: "manual", sourceRefs: [] });
const blockPayload = (block: BlockEditor) => ({ kind: block.kind, title: block.title.trim(), offerKey: block.offerKey?.trim() || null, fields: block.fields, allowedChannels: block.allowedChannels, sourceMode: block.sourceMode, sourceRefs: block.sourceMode === "document" ? block.sourceRefs || [] : [] });
const usableBlock = (block: KnowledgeBlock, documents: KnowledgeDocumentSummary[]) => block.status === "validated" && !block.review.blockers.length && block.sourceRefs.every(ref => documents.some(doc => doc.id === ref.documentId && doc.version === ref.version && doc.status === "active"));

export function CommercialStudio() {
  const [step, setStep] = useState<Step>("assemble");
  const [assemblyMode, setAssemblyMode] = useState<"automatic" | "manual">("automatic");
  const [library, setLibrary] = useState<KnowledgeLibrary>({ documents: [], blocks: [], definitions: KNOWLEDGE_BLOCK_DEFINITIONS });
  const [assets, setAssets] = useState<CommercialAssetSummary[]>([]);
  const [settings, setSettings] = useState<CommercialGenerationSettings | null>(null);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState("");
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [docTitle, setDocTitle] = useState(""), [docText, setDocText] = useState(""), [docDate, setDocDate] = useState("");
  const [file, setFile] = useState<File | null>(null), [document, setDocument] = useState<KnowledgeDocument | null>(null);
  const [documentTarget, setDocumentTarget] = useState<KnowledgeDocumentSummary | null>(null);
  const [documentVersions, setDocumentVersions] = useState<KnowledgeDocumentSummary[]>([]);
  const [proposals, setProposals] = useState<KnowledgeBlockDraft[]>([]), [proposalWarnings, setProposalWarnings] = useState<string[]>([]);
  const [editor, setEditor] = useState<BlockEditor>(() => blockDraft());
  const [savedBlock, setSavedBlock] = useState<KnowledgeBlock | null>(null), [blockBaseline, setBlockBaseline] = useState(() => JSON.stringify(blockPayload(blockDraft())));
  const [sourceDocId, setSourceDocId] = useState(""), [sourceDocument, setSourceDocument] = useState<KnowledgeDocument | null>(null), [sourceExcerpt, setSourceExcerpt] = useState("");
  const [channel, setChannel] = useState<CommercialChannel>("cold_call"), [offerKey, setOfferKey] = useState("");
  const [selected, setSelected] = useState<string[]>([]), [frozenBlocks, setFrozenBlocks] = useState<KnowledgeBlock[]>([]);
  const [objective, setObjective] = useState(""), [mode, setMode] = useState<"template" | "ai">("template");
  const [accountQuery, setAccountQuery] = useState(""), [accounts, setAccounts] = useState<Account[]>([]), [prospectId, setProspectId] = useState("");
  const [prospect, setProspect] = useState<TrackedProspect | null>(null), [contactId, setContactId] = useState("");
  const [asset, setAsset] = useState<CommercialAsset | null>(null), [output, setOutput] = useState<CommercialOutput | null>(null), [assetTitle, setAssetTitle] = useState("");
  const [readyAsset, setReadyAsset] = useState<CommercialAsset | null>(null);
  const fileRef = useRef<HTMLInputElement>(null), generationRequest = useRef<{ fingerprint: string; id: string } | null>(null), blockRequest = useRef<{ fingerprint: string; id: string } | null>(null);
  const navigationEpoch = useRef(0);
  const assetDrafts = useRef(new Map<string, { title: string; output: CommercialOutput }>());
  const blockDirty = blockBaseline !== "" && blockBaseline !== JSON.stringify(blockPayload(editor));
  const outputDirty = Boolean(asset && output && (asset.title !== assetTitle || JSON.stringify(asset.output) !== JSON.stringify(output)));
  const pendingApproval = Boolean(asset?.assembly?.pendingApprovalRefs.length && !asset.assembly.approvedAt);

  const load = useCallback(async () => {
    const [catalog, history] = await Promise.all([api<KnowledgeLibrary>(knowledge), api<{ assets: CommercialAssetSummary[]; settings: CommercialGenerationSettings }>(generations)]);
    setLibrary(catalog); setAssets(history.assets); setSettings(history.settings);
  }, []);
  useEffect(() => {
    let alive = true;
    const frame = window.requestAnimationFrame(() => {
      const parameters = new URLSearchParams(window.location.search), initialChannel = parameters.get("channel"), initialProspect = parameters.get("prospectId");
      if (channels.some(([key]) => key === initialChannel)) { setChannel(initialChannel as CommercialChannel); setStep("assemble"); }
      if (initialProspect) setProspectId(initialProspect);
      if (parameters.get("contactId")) setContactId(parameters.get("contactId")!);
      void load().catch(caught => { if (alive) setError((caught as Error).message); }).finally(() => { if (alive) setLoading(false); });
    });
    return () => { alive = false; window.cancelAnimationFrame(frame); };
  }, [load]);
  useEffect(() => {
    const abort = new AbortController(), timer = window.setTimeout(() => {
      void api<{ companies: Account[] }>(`/api/prospect-factory/crm/enrichment/accounts?q=${encodeURIComponent(accountQuery)}`, { signal: abort.signal }).then(result => setAccounts(result.companies)).catch(() => {});
    }, 250);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [accountQuery]);
  useEffect(() => {
    if (!prospectId) return;
    const abort = new AbortController();
    void api<{ prospect: TrackedProspect }>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(prospectId)}`, { signal: abort.signal }).then(result => { if (!abort.signal.aborted) { setProspect(result.prospect); setContactId(current => result.prospect.contacts.some(c => c.id === current) ? current : ""); } }).catch(caught => { if (!abort.signal.aborted) setError((caught as Error).message); });
    return () => abort.abort();
  }, [prospectId]);
  useEffect(() => {
    if (!sourceDocId) return;
    const abort = new AbortController();
    void api<{ document: KnowledgeDocument }>(`${knowledge}/documents/${sourceDocId}`, { signal: abort.signal }).then(result => { if (!abort.signal.aborted) setSourceDocument(result.document); }).catch(caught => { if (!abort.signal.aborted) setError((caught as Error).message); });
    return () => abort.abort();
  }, [sourceDocId]);
  useEffect(() => {
    if (!blockDirty && !outputDirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", beforeUnload); return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [blockDirty, outputDirty]);

  const definition = library.definitions.find(d => d.kind === editor.kind) || KNOWLEDGE_BLOCK_DEFINITIONS[0];
  const optionalFields = definition.fields.filter(field => !field.required);
  const renderBlockField = (field: (typeof definition.fields)[number]) => <label key={field.key}>{field.label}{field.required ? <span className={styles.required}>Requis</span> : null}{field.options ? <select value={editor.fields[field.key] || ""} onChange={event => setEditor({ ...editor, fields: { ...editor.fields, [field.key]: event.target.value } })}><option value="">Choisir</option>{field.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select> : field.multiline ? <textarea value={editor.fields[field.key] || ""} rows={3} onChange={event => setEditor({ ...editor, fields: { ...editor.fields, [field.key]: event.target.value } })} placeholder={field.placeholder} maxLength={12000} /> : <input value={editor.fields[field.key] || ""} onChange={event => setEditor({ ...editor, fields: { ...editor.fields, [field.key]: event.target.value } })} placeholder={field.placeholder} maxLength={12000} />}</label>;
  const availableBlocks = useMemo(() => {
    const all = new Map<string, KnowledgeBlock>();
    for (const block of [...frozenBlocks, ...library.blocks]) all.set(refKey(block), block);
    return [...all.values()].filter(block => usableBlock(block, library.documents) && block.allowedChannels.includes(channel) && (!offerKey || !block.offerKey || block.offerKey === offerKey));
  }, [library.blocks, library.documents, frozenBlocks, channel, offerKey]);
  const selectedBlocks = availableBlocks.filter(block => selected.includes(refKey(block)));
  const missing = (["offer", "value_proposition", "audience"] as const).filter(kind => !selectedBlocks.some(block => block.kind === kind));
  const offers = [...new Set(library.blocks.filter(block => usableBlock(block, library.documents) && block.offerKey).map(block => block.offerKey!))];
  const invalidBlocks = library.blocks.filter(block => block.status === "validated" && block.review.blockers.length > 0 && block.allowedChannels.includes(channel) && (!offerKey || !block.offerKey || block.offerKey === offerKey));
  const labelFor = (kind: KnowledgeKind) => library.definitions.find(item => item.kind === kind)?.label || kind;

  async function perform(label: string, task: () => Promise<void>) {
    if (busy) return;
    setBusy(label); setError(""); setNotice(""); setReadyAsset(null);
    try { await task(); } catch (caught) { setError(caught instanceof Error ? caught.message : "L’opération n’a pas abouti."); } finally { setBusy(""); }
  }
  function changeStep(next: Step) { navigationEpoch.current++; setStep(next); setError(""); setNotice(""); }
  function changeAssemblyMode(next: "automatic" | "manual") { navigationEpoch.current++; setAssemblyMode(next); if (next === "automatic") setOfferKey(""); }
  function editBlock(block?: KnowledgeBlock | KnowledgeBlockDraft, kind: KnowledgeKind = "offer") {
    const next = block ? clone(block) : blockDraft(kind);
    setEditor(next); setSavedBlock(block && "id" in block ? block : null); setBlockBaseline(JSON.stringify(blockPayload(next))); setSourceDocId(""); setSourceExcerpt(""); setSourceDocument(null); blockRequest.current = null; changeStep("blocks");
  }
  async function selectDocument(id: string, version?: number) {
    await perform("document", async () => {
      const result = await api<{ document: KnowledgeDocument; versions: KnowledgeDocumentSummary[] }>(`${knowledge}/documents/${id}${version ? `?version=${version}` : ""}`);
      setDocument(result.document); setDocumentVersions(result.versions); setProposals([]); setProposalWarnings([]);
    });
  }
  async function importDocument(event: FormEvent) {
    event.preventDefault();
    await perform("import", async () => {
      let result: { document: KnowledgeDocument };
      const title = docTitle.trim() || file?.name.replace(/\.[^.]+$/, "") || "";
      if (file) { const form = new FormData(); form.set("title", title); form.set("file", file); if (docDate) form.set("sourceDate", docDate); if (documentTarget) { form.set("documentId", documentTarget.id); form.set("expectedVersion", String(documentTarget.version)); } result = await api(`${knowledge}/documents`, { method: "POST", body: form }); }
      else result = await api(`${knowledge}/documents`, { method: "POST", ...body({ title, text: docText, ...(docDate ? { sourceDate: docDate } : {}), ...(documentTarget ? { documentId: documentTarget.id, expectedVersion: documentTarget.version } : {}) }) });
      await load(); setDocument(result.document); setDocumentVersions([result.document]); setDocumentTarget(null); setDocTitle(""); setDocText(""); setDocDate(""); setFile(null); if (fileRef.current) fileRef.current.value = ""; setNotice("Document importé.");
    });
  }
  async function proposeBlocks() {
    if (!document) return;
    await perform("proposals", async () => { const result = await api<{ drafts: KnowledgeBlockDraft[]; warnings: string[] }>(`${knowledge}/documents/${document.id}/proposals`, { method: "POST", ...body({ version: document.version }) }); setProposals(result.drafts); setProposalWarnings(result.warnings); });
  }
  async function saveBlock(event: FormEvent) {
    event.preventDefault();
    await perform("block", async () => {
      const payload = blockPayload(editor);
      const fingerprint = JSON.stringify(payload);
      if (blockRequest.current?.fingerprint !== fingerprint) blockRequest.current = { fingerprint, id: crypto.randomUUID() };
      const result = editor.id ? await api<{ block: KnowledgeBlock }>(`${knowledge}/blocks/${editor.id}`, { method: "PATCH", ...body({ action: "update", expectedVersion: editor.version, title: payload.title, offerKey: payload.offerKey, fields: payload.fields, allowedChannels: payload.allowedChannels, sourceMode: payload.sourceMode, sourceRefs: payload.sourceRefs }) }) : await api<{ block: KnowledgeBlock }>(`${knowledge}/blocks`, { method: "POST", ...body({ ...payload, requestId: blockRequest.current.id }) });
      setEditor(clone(result.block)); setSavedBlock(result.block); setBlockBaseline(JSON.stringify(blockPayload(result.block))); blockRequest.current = null; await load(); setNotice("Brouillon enregistré. Examine les points à vérifier avant de le valider.");
    });
  }
  async function blockAction(action: "validate" | "archive") {
    if (!savedBlock) return;
    await perform(action, async () => { const result = await api<{ block: KnowledgeBlock }>(`${knowledge}/blocks/${savedBlock.id}`, { method: "PATCH", ...body({ action, expectedVersion: savedBlock.version }) }); setEditor(clone(result.block)); setSavedBlock(result.block); setBlockBaseline(JSON.stringify(blockPayload(result.block))); await load(); setNotice(action === "validate" ? "Bloc validé et disponible pour l’assemblage." : "Bloc archivé. Les productions précédentes conservent leur version."); });
  }
  function addSource() {
    if (!sourceDocument || !sourceExcerpt.trim()) return;
    const ref: KnowledgeSourceRef = { documentId: sourceDocument.id, version: sourceDocument.version, excerpt: sourceExcerpt.trim() };
    if (!(editor.sourceRefs || []).some(r => JSON.stringify(r) === JSON.stringify(ref))) setEditor({ ...editor, sourceMode: "document", sourceRefs: [...(editor.sourceRefs || []), ref] });
    setSourceExcerpt("");
  }
  function openAsset(next: CommercialAsset) {
    if (asset && output) assetDrafts.current.set(asset.id, { title: assetTitle, output: clone(output) });
    setAsset(next); setReadyAsset(null); const draft = assetDrafts.current.get(next.id); setAssetTitle(draft?.title || next.title); setOutput(clone(draft?.output || next.output)); changeStep("result");
  }
  function reuseAsset(next: CommercialAsset) {
    setAssemblyMode("manual"); setFrozenBlocks(clone(next.snapshot.blocks)); setSelected(next.blockRefs.map(ref => `${ref.blockId}:${ref.version}`)); setChannel(next.channel); setObjective(next.objective); setMode(next.mode); setOfferKey(next.snapshot.blocks.find(block => block.kind === "offer")?.offerKey || ""); setProspectId(next.snapshot.prospect?.id || ""); if (prospect?.id !== next.snapshot.prospect?.id) setProspect(null); setContactId(next.snapshot.prospect?.contact?.id || ""); changeStep("assemble");
  }
  async function selectAsset(item: CommercialAssetSummary, reuse = false) {
    await perform("asset", async () => {
      const epoch = navigationEpoch.current;
      const result = await api<{ asset: CommercialAsset }>(`${generations}/${encodeURIComponent(item.id)}`);
      if (navigationEpoch.current === epoch) {
        if (reuse) reuseAsset(result.asset);
        else openAsset(result.asset);
      } else {
        setReadyAsset(result.asset); setNotice("Production prête. La saisie en cours reste affichée.");
      }
    });
  }
  async function generate() {
    await perform("generation", async () => {
      const epoch = navigationEpoch.current;
      const automatic = assemblyMode === "automatic";
      const context = { channel, ...(prospectId ? { prospectId } : {}), ...(contactId ? { contactId } : {}) };
      const input = automatic ? { ...context, ...(objective.trim() ? { objective: objective.trim() } : {}), ...(offerKey ? { offerKey } : {}) } : { ...context, blockRefs: selectedBlocks.map(block => ({ blockId: block.id, version: block.version })), objective, mode };
      const fingerprint = JSON.stringify({ automatic, input }); if (generationRequest.current?.fingerprint !== fingerprint) generationRequest.current = { fingerprint, id: crypto.randomUUID() };
      const result = await api<{ asset: CommercialAsset; settings: CommercialGenerationSettings }>(`${generations}${automatic ? "/automatic" : ""}`, { method: "POST", ...body({ ...input, requestId: generationRequest.current.id }) });
      generationRequest.current = null; setSettings(result.settings);
      if (navigationEpoch.current === epoch) openAsset(result.asset);
      else { setReadyAsset(result.asset); setNotice("Production prête. La saisie en cours reste affichée."); }
      await load();
    });
  }
  async function saveOutput() {
    if (!asset || !output) return;
    await perform("output", async () => { const result = await api<{ asset: CommercialAsset }>(`${generations}/${asset.id}`, { method: "PATCH", ...body({ expectedVersion: asset.version, title: assetTitle, output }) }); assetDrafts.current.delete(asset.id); setAsset(result.asset); setAssetTitle(result.asset.title); setOutput(clone(result.asset.output)); await load(); setNotice("Nouvelle version du brouillon enregistrée."); });
  }
  async function applyOutput(approveSelectedBlocks = false) {
    if (!asset) return;
    await perform("apply", async () => { const result = await api<{ asset: CommercialAsset }>(`${generations}/${asset.id}/apply`, { method: "POST", ...body({ expectedVersion: asset.version, ...(approveSelectedBlocks ? { approveSelectedBlocks: true } : {}) }) }); assetDrafts.current.delete(asset.id); setAsset(result.asset); setOutput(clone(result.asset.output)); await load(); setNotice(result.asset.channel === "cold_call" ? "Playbook enregistré pour les prochains appels." : "Brouillon enregistré dans la fiche CRM du prospect."); });
  }

  return <main className={styles.shell}>
    <header className={styles.header}><Link href="/prospects?workspace=tracking"><ArrowLeft size={17} /> Retour au CRM</Link><span><Layers3 size={18} aria-hidden="true" /> Studio commercial</span></header>
    <section className={styles.intro}><div><h1>Studio commercial</h1><p>Préparation de scripts d’appel, d’e-mails et de relances à partir de documents et de blocs commerciaux.</p></div></section>
    <nav className={styles.steps} aria-label="Étapes du studio">{steps.map(([key, label], index) => <button type="button" key={key} aria-current={step === key ? "step" : undefined} onClick={() => changeStep(key)}><span>{index + 1}</span>{label}{index < steps.length - 1 ? <ChevronRight size={14} aria-hidden="true" /> : null}</button>)}</nav>
    {error ? <div className={styles.error} role="alert"><CircleAlert size={17} /><span>{error}</span><button type="button" aria-label="Fermer le message" onClick={() => setError("")}><X size={16} /></button>{/session CRM/.test(error) ? <Link href="/prospects">Ouvrir la session CRM</Link> : null}</div> : null}
    {notice ? <p className={styles.notice} role="status"><Check size={17} /> {notice}{readyAsset ? <button type="button" className={styles.textButton} onClick={() => openAsset(readyAsset)}>Ouvrir le résultat</button> : null}</p> : null}
    {loading ? <p className={styles.loading}><LoaderCircle size={19} className={styles.spin} /> Chargement du studio…</p> : null}
    {!loading && step === "documents" ? <div className={styles.twoColumns}>
      <section className={styles.card}><div className={styles.sectionHeading}><div><span>1 · Documents</span><h2>Importer un document</h2></div><Upload size={20} aria-hidden="true" /></div><p className={styles.muted}>Documents de référence : offres, propositions de valeur et scripts d’appel.</p><form onSubmit={event => void importDocument(event)} className={styles.form}>
        {documentTarget ? <p className={styles.warning}>Nouvelle version de « {documentTarget.title} » <button type="button" className={styles.textButton} onClick={() => { setDocumentTarget(null); setDocTitle(""); setDocText(""); }}>Annuler</button></p> : null}<label>Titre du document<input value={docTitle} onChange={event => setDocTitle(event.target.value)} maxLength={240} placeholder="Ex. : Offre Reporting Operations" required={!file} /></label>
        <label>Fichier<input ref={fileRef} type="file" accept=".txt,.md,.markdown,.pdf,.docx" onChange={event => { const next = event.target.files?.[0] || null; setFile(next); if (next && !docTitle) setDocTitle(next.name.replace(/\.[^.]+$/, "")); }} /><small>Texte, Markdown, PDF texte ou Word · 8 Mo maximum</small></label>
        {!file ? <label>Ou coller le contenu<textarea value={docText} onChange={event => setDocText(event.target.value)} rows={8} placeholder="Coller le texte du document." minLength={20} required /></label> : <p className={styles.fileSelected}><FileText size={15} />{file.name}<button type="button" aria-label="Retirer le fichier sélectionné" onClick={() => { setFile(null); if (fileRef.current) fileRef.current.value = ""; }}><X size={14} /></button></p>}
        <details className={styles.details}><summary>Date du document, si connue</summary><label>Date<input type="date" value={docDate} onChange={event => setDocDate(event.target.value)} /></label></details>
        <button className={styles.primary} type="submit" disabled={Boolean(busy) || (!file && !docText.trim())}>{busy === "import" ? <LoaderCircle className={styles.spin} size={16} /> : <Upload size={16} />} Importer le document</button>
      </form></section>
      <section className={styles.card}><div className={styles.sectionHeading}><div><span>Bibliothèque</span><h2>Documents de référence</h2></div><span className={styles.count}>{library.documents.length}</span></div>{!library.documents.length ? <p className={styles.empty}>Aucun document importé. Les blocs issus des documents restent à valider.</p> : <div className={styles.list}>{library.documents.map(doc => <button className={document?.id === doc.id ? styles.selectedItem : ""} key={doc.id} type="button" onClick={() => void selectDocument(doc.id)}><FileText size={17} /><span><strong>{doc.title}</strong><small>v{doc.version} · {doc.format.toUpperCase()} · {date(doc.updatedAt)}</small></span><ChevronRight size={15} /></button>)}</div>}
        {document ? <div className={styles.documentPreview}><div className={styles.sectionHeading}><h3>{document.title}</h3><select aria-label="Version du document" value={document.version} onChange={event => void selectDocument(document.id, Number(event.target.value))}>{documentVersions.map(version => <option value={version.version} key={version.version}>Version {version.version}</option>)}</select></div>{document.warnings.map((warning, index) => <p className={styles.warning} key={index}>{warning}</p>)}<details className={styles.details}><summary>Lire le texte importé · {document.characterCount.toLocaleString("fr-FR")} caractères</summary><pre>{document.text}</pre></details><button type="button" className={styles.textButton} onClick={() => { setDocumentTarget(document); setDocTitle(document.title); setDocText(document.text); setDocDate(document.sourceDate || ""); }}>Importer une nouvelle version</button><button type="button" className={styles.primary} disabled={Boolean(busy)} onClick={() => void proposeBlocks()}>{busy === "proposals" ? <LoaderCircle size={16} className={styles.spin} /> : <Layers3 size={16} />} Proposer des blocs</button>{proposalWarnings.map((warning, index) => <p className={styles.muted} key={index}>{warning}</p>)}{proposals.length ? <div className={styles.proposals}>{proposals.map((proposal, index) => <article key={index}><span>{labelFor(proposal.kind)}</span><h4>{proposal.title}</h4><p>{Object.values(proposal.fields).filter(Boolean).length} champ(s) repéré(s) · à compléter</p><button type="button" className={styles.textButton} onClick={() => editBlock(proposal)}>Compléter ce bloc <ArrowRight size={14} /></button></article>)}</div> : null}</div> : null}
      </section>
    </div> : null}

    {!loading && step === "blocks" ? <div className={styles.blockLayout}>
      <aside className={styles.card}><div className={styles.sectionHeading}><h2>Blocs commerciaux</h2><button type="button" className={styles.iconButton} aria-label="Créer un bloc" onClick={() => editBlock()}><Plus size={18} /></button></div>{library.blocks.length ? <div className={styles.list}>{library.blocks.map(block => <button type="button" key={block.id} className={editor.id === block.id ? styles.selectedItem : ""} onClick={() => editBlock(block)}><span className={`${styles.statusDot} ${block.status === "validated" ? styles.validDot : ""}`} /><span><strong>{block.title}</strong><small>{labelFor(block.kind)} · v{block.version} · {block.status === "validated" ? block.review.blockers.length ? "À revalider" : "Validé" : block.status === "archived" ? "Archivé" : "Brouillon"}</small></span></button>)}</div> : <p className={styles.empty}>Aucun bloc enregistré. Offre, cible et proposition de valeur sont nécessaires à l’assemblage manuel.</p>}</aside>
      <section className={styles.card}><div className={styles.sectionHeading}><div><span>{editor.id ? `Version ${editor.version}` : "Nouveau bloc"}</span><h2>{editor.title || "Nouveau bloc"}</h2></div>{savedBlock?.status === "validated" && !savedBlock.review.blockers.length && !blockDirty ? <span className={styles.validBadge}><Check size={13} /> Validé</span> : <span className={styles.draftBadge}>Brouillon</span>}</div>
        <form onSubmit={event => void saveBlock(event)} className={styles.form}><fieldset className={styles.resultFields} disabled={Boolean(busy)}><div className={styles.fieldGrid}><label>Type de bloc<select value={editor.kind} disabled={Boolean(editor.id)} onChange={event => { setEditor(blockDraft(event.target.value as KnowledgeKind)); setSavedBlock(null); setBlockBaseline(JSON.stringify(blockPayload(blockDraft(event.target.value as KnowledgeKind)))); }}>{library.definitions.map(d => <option value={d.kind} key={d.kind}>{d.label}</option>)}</select></label><label>Nom<input required value={editor.title} onChange={event => setEditor({ ...editor, title: event.target.value })} maxLength={240} placeholder="Un nom précis pour retrouver ce bloc" /></label></div><p className={styles.muted}>{definition.description}</p>
          <label>Offre associée<input value={editor.offerKey || ""} onChange={event => setEditor({ ...editor, offerKey: event.target.value })} maxLength={180} placeholder="Ex. : Reporting Operations — vide pour un bloc partagé" /></label>
          {definition.fields.filter(field => field.required).map(renderBlockField)}
          {optionalFields.length ? <details className={styles.details} key={`optional:${editor.id || editor.kind}:${editor.version || 0}`} open={optionalFields.some(field => Boolean(editor.fields[field.key]?.trim()))}><summary>Informations complémentaires · facultatif</summary>{optionalFields.map(renderBlockField)}</details> : null}
          <fieldset className={styles.checkGroup}><legend>Utilisable pour</legend>{channels.map(([key, label]) => <label key={key}><input type="checkbox" checked={editor.allowedChannels.includes(key)} onChange={event => setEditor({ ...editor, allowedChannels: event.target.checked ? [...editor.allowedChannels, key] : editor.allowedChannels.filter(item => item !== key) })} />{label}</label>)}</fieldset>
          <details className={styles.details} key={`provenance:${editor.id || editor.kind}:${editor.version || 0}`}><summary>Provenance du bloc{editor.sourceRefs?.length ? ` · ${editor.sourceRefs.length} extrait(s)` : ""}</summary><label>Origine<select value={editor.sourceMode} onChange={event => setEditor({ ...editor, sourceMode: event.target.value as BlockEditor["sourceMode"] })}><option value="manual">Saisie manuelle à valider</option><option value="document">Extrait de document</option></select></label>{editor.sourceMode === "document" ? <><div className={styles.sourceList}>{(editor.sourceRefs || []).map((ref, index) => <article key={index}><strong>{library.documents.find(d => d.id === ref.documentId)?.title || "Document source"} · v{ref.version}</strong><p>{ref.excerpt}</p><button type="button" className={styles.textButton} onClick={() => setEditor({ ...editor, sourceRefs: editor.sourceRefs?.filter((_, at) => at !== index) })}>Retirer cet extrait</button></article>)}</div><label>Document<select value={sourceDocId} onChange={event => { setSourceDocId(event.target.value); setSourceDocument(null); setSourceExcerpt(""); }}><option value="">Choisir un document</option>{library.documents.map(doc => <option key={doc.id} value={doc.id}>{doc.title} · v{doc.version}</option>)}</select></label>{sourceDocument ? <><details className={styles.details}><summary>Lire le document source</summary><pre>{sourceDocument.text}</pre></details><label>Extrait exact<textarea rows={3} value={sourceExcerpt} onChange={event => setSourceExcerpt(event.target.value)} placeholder="Copie le passage qui justifie ce bloc." /></label><button type="button" className={styles.secondary} disabled={!sourceExcerpt.trim()} onClick={addSource}>Ajouter cet extrait</button></> : null}</> : null}</details>
          <div className={styles.actions}><button className={styles.primary} type="submit" disabled={Boolean(busy) || !editor.title.trim() || !editor.allowedChannels.length}>{busy === "block" ? <LoaderCircle size={16} className={styles.spin} /> : <Save size={16} />} Enregistrer le brouillon</button>{savedBlock && (savedBlock.status !== "validated" || savedBlock.review.blockers.length > 0) ? <button type="button" className={styles.secondary} disabled={Boolean(busy) || blockDirty || savedBlock.review.blockers.length > 0 || savedBlock.status === "archived"} onClick={() => void blockAction("validate")}><Check size={16} /> Valider pour la génération</button> : null}</div>
          {blockDirty && savedBlock ? <p className={styles.muted}>Enregistrement des modifications requis avant validation.</p> : null}
        </fieldset></form>
        {savedBlock ? <section className={styles.review} aria-label="Contrôle du bloc"><h3>{savedBlock.review.blockers.length ? "À compléter avant validation" : "Points de relecture"}</h3>{savedBlock.review.blockers.map((issue, index) => <p className={styles.errorText} key={`block-${index}`}>{issue.message}</p>)}{savedBlock.review.warnings.map((issue, index) => <p className={styles.warning} key={`warning-${index}`}>{issue.message}</p>)}{savedBlock.review.questions.map((question, index) => <p key={`question-${index}`}>{question}</p>)}{!savedBlock.review.blockers.length && !savedBlock.review.warnings.length && !savedBlock.review.questions.length ? <p>Vérifier les affirmations, les limites et les autorisations avant validation.</p> : null}{savedBlock.status !== "archived" ? <details className={styles.details}><summary>Autres actions</summary><button type="button" className={styles.textButton} disabled={Boolean(busy) || blockDirty} onClick={() => void blockAction("archive")}>Archiver ce bloc</button></details> : null}</section> : null}
      </section>
    </div> : null}

    {!loading && step === "assemble" ? <div className={styles.assemblyLayout}>
      <section className={styles.card}>
        <div className={styles.sectionHeading}><div><span>3 · Assemblage {assemblyMode === "automatic" ? "automatique" : "personnalisé"}</span><h2>{assemblyMode === "automatic" ? "Assemblage automatique" : "Assemblage personnalisé"}</h2></div><Layers3 size={20} /></div>
        <p className={styles.muted}>{assemblyMode === "automatic" ? "Sélection automatique des blocs et préparation d’un brouillon à relire." : "Sélectionner les blocs validés et leur version."}</p>
        <div className={styles.fieldGrid}>
          <label>Format<select value={channel} onChange={event => { navigationEpoch.current++; setChannel(event.target.value as CommercialChannel); setSelected(current => current.filter(key => [...library.blocks, ...frozenBlocks].some(block => refKey(block) === key && block.allowedChannels.includes(event.target.value as CommercialChannel)))); }}>{channels.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          {assemblyMode === "manual" ? <label>Offre<select value={offerKey} onChange={event => { navigationEpoch.current++; const chosen = event.target.value; setOfferKey(chosen); setSelected(library.blocks.filter(block => usableBlock(block, library.documents) && block.allowedChannels.includes(channel) && (!chosen || !block.offerKey || block.offerKey === chosen)).map(refKey)); }}><option value="">Choisir les blocs manuellement</option>{offers.map(offer => <option key={offer} value={offer}>{offer}</option>)}</select></label> : null}
        </div>
        <label>Objectif du message{assemblyMode === "automatic" ? " (facultatif)" : ""}<textarea value={objective} onChange={event => { navigationEpoch.current++; setObjective(event.target.value); }} rows={2} maxLength={2000} placeholder={assemblyMode === "automatic" ? "Objectif proposé automatiquement si ce champ reste vide." : "Ex. : vérifier la pertinence du sujet et proposer un échange de découverte."} /></label>
        {assemblyMode === "manual" ? <>
          {availableBlocks.length ? <div className={styles.moduleGrid}>{availableBlocks.map(block => <label className={`${styles.moduleCard} ${selected.includes(refKey(block)) ? styles.moduleSelected : ""}`} key={refKey(block)}><input type="checkbox" checked={selected.includes(refKey(block))} onChange={event => { navigationEpoch.current++; setSelected(current => event.target.checked ? [...current, refKey(block)] : current.filter(key => key !== refKey(block))); }} /><span><small>{labelFor(block.kind)} · v{block.version}</small><strong>{block.title}</strong><span>{block.offerKey || "Bloc partagé"}</span><em>{block.sourceRefs.length ? `${block.sourceRefs.length} extrait(s) source` : "Saisie validée"}</em></span></label>)}</div> : <div className={styles.empty}><Layers3 size={25} /><h3>Aucun bloc validé disponible</h3><p>Assemblage manuel : offre, cible et proposition de valeur requises.</p><button className={styles.secondary} type="button" onClick={() => editBlock()}>Créer un bloc</button></div>}
          {invalidBlocks.length ? <details className={styles.details}><summary>Blocs à revalider · {invalidBlocks.length}</summary>{invalidBlocks.map(block => <p key={block.id}>{block.title} · {block.review.blockers.map(issue => issue.message).join(" ")} <button type="button" className={styles.textButton} onClick={() => editBlock(block)}>Revoir ce bloc</button></p>)}</details> : null}
          {missing.length ? <p className={styles.warning}>À sélectionner : {missing.map(labelFor).join(", ")}.</p> : <p className={styles.ready}><Check size={15} /> Blocs requis sélectionnés.</p>}
        </> : !library.blocks.length ? <p className={styles.warning}>Ajouter un document ou un bloc avant de préparer un brouillon.</p> : null}
        <button className={styles.textButton} type="button" onClick={() => changeAssemblyMode(assemblyMode === "automatic" ? "manual" : "automatic")}>{assemblyMode === "automatic" ? "Personnaliser l’assemblage" : "Revenir au mode automatique"} <ArrowRight size={14} /></button>
      </section>
      <aside className={styles.card}><div className={styles.sectionHeading}><h2>Contexte et génération</h2></div><details className={styles.details} open={Boolean(prospectId)}><summary>Adapter à un prospect{prospect ? ` · ${prospect.snapshot.commercialName || prospect.snapshot.companyName}` : " (facultatif)"}</summary><label>Rechercher une entreprise<input value={accountQuery} onChange={event => { navigationEpoch.current++; setAccountQuery(event.target.value); }} placeholder="Nom du compte CRM" /></label><label>Entreprise<select value={prospectId} onChange={event => { navigationEpoch.current++; setProspectId(event.target.value); if (prospect?.id !== event.target.value) setProspect(null); setContactId(""); }}><option value="">Modèle sans prospect</option>{prospect && !accounts.some(a => a.companyId === prospect.id) ? <option value={prospect.id}>{prospect.snapshot.companyName}</option> : null}{accounts.map(account => <option key={account.companyId} value={account.companyId}>{account.companyName}</option>)}</select></label>{prospect ? <label>Contact<select value={contactId} onChange={event => { navigationEpoch.current++; setContactId(event.target.value); }}><option value="">Entreprise uniquement</option>{prospect.contacts.map(contact => <option key={contact.id} value={contact.id}>{contact.name} · {contact.verifiedTitle || contact.inputTitle || "Fonction à confirmer"}</option>)}</select></label> : null}</details>
        {channel !== "cold_call" && !prospectId ? <p className={styles.muted}>Sans entreprise associée, le résultat reste un modèle dans le studio. Sélectionner une entreprise pour créer son brouillon CRM.</p> : null}
        {assemblyMode === "manual" ? <><details className={styles.details}><summary>{selectedBlocks.length} bloc(s) dans cet assemblage</summary><div className={styles.snapshot}>{selectedBlocks.map(block => <article key={refKey(block)}><strong>{block.title} · v{block.version}</strong>{Object.entries(block.fields).filter(([, value]) => value).map(([key, value]) => <p key={key}><small>{library.definitions.find(d => d.kind === block.kind)?.fields.find(f => f.key === key)?.label || key}</small>{value}</p>)}</article>)}</div></details><label>Mode de préparation<select value={mode} onChange={event => { navigationEpoch.current++; setMode(event.target.value as "template" | "ai"); }}><option value="template">Trame modulaire à compléter</option><option value="ai" disabled={!settings?.configured}>Génération avec l’IA</option></select></label></> : null}
        <p className={styles.muted}>{settings?.configured ? "Le brouillon reste à relire et à valider avant utilisation." : settings?.message || "Vérification du service de préparation…"}</p>
        {(assemblyMode === "automatic" || mode === "ai") && settings?.configured ? <p className={styles.dataNote}>{assemblyMode === "automatic" ? "Blocs commerciaux enregistrés" : "Les blocs sélectionnés"} et le contexte choisi sont transmis au fournisseur configuré lors de la préparation demandée.</p> : null}
        <button className={styles.primary} type="button" disabled={Boolean(busy) || (assemblyMode === "automatic" ? !settings?.configured || !library.blocks.some(block => block.status !== "archived") || Boolean(objective.trim() && objective.trim().length < 3) : Boolean(missing.length) || objective.trim().length < 3 || !selectedBlocks.length || mode === "ai" && !settings?.configured)} onClick={() => void generate()}>{busy === "generation" ? <LoaderCircle className={styles.spin} size={16} /> : <Sparkles size={16} />}{busy === "generation" ? "Préparation en cours…" : assemblyMode === "automatic" ? "Préparer le brouillon" : mode === "ai" ? "Générer le brouillon" : "Créer la trame"}</button>
        {assets.length ? <details className={styles.details}><summary>Réutiliser une production précédente · {assets.length}</summary><div className={styles.list}>{assets.slice(0, 20).map(item => <button type="button" key={item.id} onClick={() => void selectAsset(item, true)}><span><strong>{item.title}</strong><small>{channels.find(([key]) => key === item.channel)?.[1]} · {date(item.updatedAt)}</small></span><ArrowRight size={14} /></button>)}</div></details> : null}
      </aside>
    </div> : null}

    {!loading && step === "result" ? asset && output ? <div className={styles.resultLayout}>
      <section className={styles.card}><div className={styles.sectionHeading}><div><span>4 · Résultat · version {asset.version}</span><h2>{asset.channel === "cold_call" ? "Script d’appel" : "Message"}</h2></div><span className={styles.draftBadge}>{asset.mode === "ai" ? "Brouillon IA" : "Trame modulaire"}</span></div><p className={styles.muted}>{asset.mode === "template" ? "Cette trame utilise les blocs sélectionnés. Compléter les formulations avant utilisation." : "Relis les formulations et leurs sources avant de les enregistrer dans le CRM."}</p><div className={styles.form}><fieldset className={styles.resultFields} disabled={asset.state === "applied" || busy === "output" || busy === "apply"}><label>Titre<input value={assetTitle} onChange={event => setAssetTitle(event.target.value)} maxLength={220} /></label>{asset.channel !== "cold_call" ? <><label>Objet<input value={output.subject} onChange={event => setOutput({ ...output, subject: event.target.value })} maxLength={300} /></label><label>Message<textarea rows={12} value={output.body} onChange={event => setOutput({ ...output, body: event.target.value })} maxLength={15000} /></label></> : output.playbook ? <><div className={styles.fieldGrid}><label>Nom du playbook<input value={output.playbook.name} onChange={event => setOutput({ ...output, playbook: { ...output.playbook!, name: event.target.value } })} /></label><label>Persona<input value={output.playbook.persona} onChange={event => setOutput({ ...output, playbook: { ...output.playbook!, persona: event.target.value } })} /></label></div><label>Objectif de l’appel<textarea rows={2} value={output.playbook.objective} onChange={event => setOutput({ ...output, playbook: { ...output.playbook!, objective: event.target.value } })} /></label><div className={styles.scenarios}>{output.playbook.scenarios.map((scenario, index) => { const update = (patch: Partial<typeof scenario>) => setOutput({ ...output, playbook: { ...output.playbook!, scenarios: output.playbook!.scenarios.map((item, at) => at === index ? { ...item, ...patch } : item) } }); return <details key={scenario.id} open={index === 0}><summary>{scenario.name}</summary><label>Nom de la situation<input value={scenario.name} onChange={event => update({ name: event.target.value })} /></label><label>Formulation<textarea rows={3} value={scenario.phrase} onChange={event => update({ phrase: event.target.value })} /></label><label>Question suivante<input value={scenario.question} onChange={event => update({ question: event.target.value })} /></label><details className={styles.details}><summary>Conditions, transitions et références</summary><label>Étape<input value={scenario.stage} onChange={event => update({ stage: event.target.value })} /></label><label>Conditions d’utilisation<textarea rows={2} value={scenario.conditions} onChange={event => update({ conditions: event.target.value })} /></label><label>Enchaînements possibles<select multiple size={Math.min(5, output.playbook!.scenarios.length)} value={scenario.transitions} onChange={event => update({ transitions: [...event.target.selectedOptions].map(option => option.value) })}>{output.playbook!.scenarios.filter(item => item.id !== scenario.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Informations à recueillir<textarea rows={2} value={scenario.collect.join("\n")} onChange={event => update({ collect: event.target.value.split("\n").filter(Boolean) })} /></label><label>Résultats possibles<textarea rows={2} value={scenario.outcomes.join("\n")} onChange={event => update({ outcomes: event.target.value.split("\n").filter(Boolean) })} /></label><label>Références autorisées<textarea rows={2} value={scenario.evidence.join("\n")} onChange={event => update({ evidence: event.target.value.split("\n").filter(Boolean) })} /></label><button className={styles.textButton} type="button" disabled={output.playbook!.scenarios.length <= 1} onClick={() => setOutput({ ...output, playbook: { ...output.playbook!, scenarios: output.playbook!.scenarios.filter(item => item.id !== scenario.id).map(item => ({ ...item, transitions: item.transitions.filter(id => id !== scenario.id) })) } })}>Retirer cette situation du brouillon</button></details></details>; })}</div><button type="button" className={styles.secondary} onClick={() => setOutput({ ...output, playbook: { ...output.playbook!, scenarios: [...output.playbook!.scenarios, { id: `scenario_${crypto.randomUUID().slice(0, 8)}`, name: "Nouvelle situation", stage: "À préciser", conditions: "", phrase: "", question: "", collect: [], transitions: [], outcomes: [], evidence: [] }] } })}><Plus size={15} /> Ajouter une situation</button></> : <label>Script<textarea rows={12} value={output.body} onChange={event => setOutput({ ...output, body: event.target.value })} /></label>}<label>Prochaine étape recherchée<input value={output.nextStep} onChange={event => setOutput({ ...output, nextStep: event.target.value })} maxLength={2000} /></label></fieldset><div className={styles.actions}><button type="button" className={styles.primary} disabled={Boolean(busy) || !outputDirty || asset.state === "applied"} onClick={() => void saveOutput()}><Save size={16} /> Enregistrer le brouillon</button><button type="button" className={styles.secondary} onClick={() => reuseAsset(asset)}><Layers3 size={16} /> Réutiliser l’assemblage</button></div>{asset.state === "applied" ? <p className={styles.muted}>Cette version est déjà enregistrée. Réutiliser l’assemblage pour préparer une nouvelle production.</p> : null}</div></section>
      <aside className={styles.card}><div className={styles.sectionHeading}><h2>Relecture et destination</h2></div>{asset.review.blockers.map((issue, index) => <p className={styles.errorText} key={index}>{issue}</p>)}{asset.review.warnings.map((issue, index) => <p className={styles.warning} key={index}>{issue}</p>)}{asset.snapshot.prospect ? <p className={styles.contextName}><strong>{asset.snapshot.prospect.companyName}</strong>{asset.snapshot.prospect.contact ? <span>{asset.snapshot.prospect.contact.name} · {asset.snapshot.prospect.contact.title || "Fonction à confirmer"}</span> : null}</p> : <p className={styles.muted}>Modèle sans prospect associé.</p>}<>{asset.assembly ? <details className={styles.details}><summary>Blocs sélectionnés automatiquement · {asset.assembly.selections.length} blocs</summary><p className={styles.muted}>{asset.assembly.rationale}</p><div className={styles.snapshot}>{asset.assembly.selections.map(selection => <article key={`${selection.blockId}:${selection.version}`}><strong>{asset.snapshot.blocks.find(block => block.id === selection.blockId && block.version === selection.version)?.title || "Bloc source"} · v{selection.version}</strong><p>{selection.reason}</p>{asset.assembly!.pendingApprovalRefs.some(ref => ref.blockId === selection.blockId && ref.version === selection.version) && !asset.assembly!.approvedAt ? <span>À valider avec la production</span> : null}</article>)}</div></details> : null}</><details className={styles.details}><summary>Sources de cette production · {asset.snapshot.blocks.length} blocs</summary><div className={styles.snapshot}>{asset.snapshot.blocks.map(block => <article key={refKey(block)}><strong>{block.title} · v{block.version}</strong><span>{labelFor(block.kind)}</span>{block.sourceRefs.map((ref, index) => <p key={index}><small>{asset.snapshot.documents.find(doc => doc.id === ref.documentId && doc.version === ref.version)?.title || "Document"} · v{ref.version}</small>{ref.excerpt}</p>)}</article>)}</div></details>{output.claims.length ? <details className={styles.details}><summary>Affirmations utilisées · {output.claims.length}</summary>{output.claims.map((claim, index) => <article className={styles.claim} key={index}><strong>{claim.text}</strong><p>{claim.excerpt}</p><small>{asset.snapshot.blocks.find(block => block.id === claim.blockId)?.title || "Bloc source"}</small></article>)}</details> : null}
        {asset.application ? <div className={styles.applied}><Check size={18} /><strong>Enregistré dans le CRM</strong>{asset.application.playbookId ? <Link href="/prospects/appels">Ouvrir les playbooks d’appel <ArrowRight size={14} /></Link> : asset.application.prospectId ? <Link href={`/prospects?workspace=tracking&crmDrawer=${encodeURIComponent(asset.application.prospectId)}&crmDrawerTab=copywriting`}>Ouvrir le brouillon e-mail <ArrowRight size={14} /></Link> : null}</div> : <><p className={styles.muted}>{asset.channel === "cold_call" ? "L’enregistrement crée un playbook pour les prochains appels." : asset.snapshot.prospect ? "L’enregistrement crée un brouillon dans la fiche prospect." : "Entreprise requise pour créer un brouillon CRM."}</p>{pendingApproval ? <p className={styles.warning}>{asset.assembly!.pendingApprovalRefs.length} bloc(s) source à relire : leur validation sera appliquée avec l’enregistrement final.</p> : null}{outputDirty ? <p className={styles.warning}>Brouillon modifié. Enregistrer les modifications avant de continuer.</p> : null}<button className={styles.primary} type="button" disabled={Boolean(busy) || outputDirty || asset.review.blockers.length > 0 || asset.channel !== "cold_call" && !asset.snapshot.prospect} onClick={() => void applyOutput(pendingApproval)}>{busy === "apply" ? <LoaderCircle className={styles.spin} size={16} /> : <Check size={16} />}{pendingApproval ? "Valider les blocs et enregistrer" : asset.channel === "cold_call" ? "Enregistrer comme playbook" : "Créer le brouillon CRM"}</button></>}
        {assets.length > 1 ? <details className={styles.details}><summary>Productions</summary><div className={styles.list}>{assets.filter(item => item.id !== asset.id).slice(0, 15).map(item => <button type="button" key={item.id} onClick={() => void selectAsset(item)}><span><strong>{item.title}</strong><small>{date(item.updatedAt)} · v{item.version}</small></span></button>)}</div></details> : null}
      </aside>
    </div> : <section className={styles.card}><div className={styles.empty}><Sparkles size={27} /><h2>Aucune production sélectionnée</h2><p>Sélectionner un assemblage pour préparer une production.</p><button type="button" className={styles.primary} onClick={() => changeStep("assemble")}>Ouvrir l’assemblage <ArrowRight size={15} /></button></div>{assets.length ? <div className={styles.list}>{assets.map(item => <button type="button" key={item.id} onClick={() => void selectAsset(item)}><span><strong>{item.title}</strong><small>{channels.find(([key]) => key === item.channel)?.[1]} · {date(item.updatedAt)}</small></span><ChevronRight size={15} /></button>)}</div> : null}</section> : null}
  </main>;
}
