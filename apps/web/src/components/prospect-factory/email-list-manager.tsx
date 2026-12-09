"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, CircleAlert, Download, LoaderCircle, Upload, X } from "lucide-react";
import type { EmailListPreview, EmailListStatus } from "@/lib/prospect-email-list-contract";
import styles from "./email-review-workspace.module.css";

type Props={open:boolean;status:EmailListStatus|undefined;onClose:()=>void;onImported:(status:EmailListStatus)=>void};
export function EmailListManager({open,status,onClose,onImported}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [content,setContent]=useState("");
  const [name,setName]=useState("Ma liste d’emails");
  const [preview,setPreview]=useState<EmailListPreview|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  useEffect(()=>{const element=dialog.current;if(open && element && !element.open) element.showModal();if(!open && element?.open) element.close();},[open]);
  const invalidate=()=>{setPreview(null);setError("");setNotice("");};
  const readFile=async(file:File|undefined)=>{
    if(!file) return;
    invalidate();
    if(file.size>600_000) {setError("Le fichier dépasse 600 Ko. Découpez votre liste en plusieurs fichiers.");return;}
    try {
      const buffer=await file.arrayBuffer();let decoded:string;
      try {decoded=new TextDecoder("utf-8",{fatal:true}).decode(buffer);} catch {decoded=new TextDecoder("windows-1252").decode(buffer);}
      setContent(decoded);setName(file.name.slice(0,180));
    } catch {setError("Impossible de lire ce fichier. Vous pouvez aussi coller son contenu.");}
  };
  const submit=async(action:"preview"|"import")=>{
    if(busy || !content.trim() || !name.trim()) return;
    setBusy(true);setError("");setNotice("");
    try {
      const response=await fetch("/api/prospect-factory/crm/email-review/email-lists",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,name,content})});
      const result=await response.json();
      if(!response.ok) throw new Error(result.error || "L’import n’a pas abouti.");
      setPreview(result.preview);
      if(action==="import") {onImported(result.status);setNotice(result.idempotent ? "Cette liste était déjà importée. Aucun doublon n’a été ajouté." : `${result.preview.accepted} adresse${result.preview.accepted>1 ? "s importées" : " importée"}. Vous pouvez les retrouver depuis chaque carte.`);setContent("");setPreview(null);}
    } catch(caught) {setError(caught instanceof Error ? caught.message : "L’import n’a pas abouti.");}
    finally {setBusy(false);}
  };
  const download=()=>{
    const url=URL.createObjectURL(new Blob(["\uFEFFPrénom;Nom;Entreprise;Email\r\n"],{type:"text/csv;charset=utf-8"}));
    const link=document.createElement("a");link.href=url;link.download="modele-liste-emails.csv";link.click();URL.revokeObjectURL(url);
  };
  return <dialog ref={dialog} className={styles.listDialog} aria-labelledby="email-list-title" aria-describedby="email-list-description" onCancel={(event)=>{event.preventDefault();if(!busy) onClose();}}>
    <div className={styles.listDialogHeader}><div><span className={styles.eyebrow}>Recherche dans vos contacts</span><h2 id="email-list-title">Ma liste d’emails</h2></div><button type="button" className={styles.refresh} aria-label="Fermer ma liste d’emails" disabled={busy} onClick={onClose}><X size={20}/></button></div>
    <p id="email-list-description" className={styles.listHelp}>Importez votre fichier ou collez des cellules depuis Excel. La recherche utilise le nom et l’entreprise ; les correspondances incertaines restent à choisir.</p>
    <div className={styles.libraryStatus}><strong>{status?.totalEntries ?? 0} adresse{status?.totalEntries===1 ? " disponible" : "s disponibles"}</strong>{status?.lists.length ? <span>{status.lists.length} liste{status.lists.length>1 ? "s" : ""} enregistrée{status.lists.length>1 ? "s" : ""}</span> : <span>Votre liste sera conservée dans le CRM.</span>}</div>
    {status?.lists.length ? <details className={styles.savedLists}><summary>Listes déjà importées</summary><ul>{status.lists.map((list)=><li key={list.id}><span>{list.name}</span><small>{list.entries} adresses</small></li>)}</ul></details> : null}
    {error ? <p className={styles.listError} role="alert"><CircleAlert size={16}/>{error}</p> : null}
    {notice ? <p className={styles.listSuccess} role="status"><CheckCircle2 size={16}/>{notice}</p> : null}
    <form className={styles.listForm} onSubmit={(event)=>{event.preventDefault();void submit(preview ? "import" : "preview");}}>
      <div className={styles.fileRow}><label className={styles.fileLabel}><Upload size={16}/> Choisir un fichier<input type="file" aria-label="Fichier de contacts" accept=".csv,.tsv,.txt,.json,.md,text/csv,text/tab-separated-values,text/plain,application/json" disabled={busy} onChange={(event)=>{void readFile(event.target.files?.[0]);event.target.value="";}}/></label><button type="button" className={styles.secondary} disabled={busy} onClick={download}><Download size={14}/> Modèle CSV</button></div>
      <p className={styles.listHelp}>CSV, TSV, TXT, JSON ou tableau Markdown · 600 Ko maximum. Une adresse par ligne est acceptée, avec sélection manuelle du résultat.</p>
      <label>Nom de la liste<input value={name} maxLength={180} required disabled={busy} onChange={(event)=>{setName(event.target.value);invalidate();}}/></label>
      <label>Contenu de la liste<textarea value={content} rows={7} maxLength={600_000} disabled={busy} placeholder={"Prénom;Nom;Entreprise;Email\nAlice;Martin;Acme;alice@acme.fr"} onChange={(event)=>{setContent(event.target.value);invalidate();}}/></label>
      {preview ? <section className={styles.importPreview} aria-label="Aperçu de l’import"><strong>{preview.accepted} adresse{preview.accepted>1 ? "s" : ""} à importer</strong><span>{preview.duplicates} doublon{preview.duplicates>1 ? "s" : ""} ignoré{preview.duplicates>1 ? "s" : ""} · {preview.rejected} ligne{preview.rejected>1 ? "s" : ""} invalide{preview.rejected>1 ? "s" : ""}</span><ul>{preview.sample.map((entry,index)=><li key={index}><strong>{entry.name || "Nom non renseigné"}{entry.company ? ` · ${entry.company}` : ""}</strong><span>{entry.email}</span></li>)}</ul>{preview.issues.map((issue,index)=><p key={index}>Ligne {issue.row} : {issue.reason}</p>)}</section> : null}
      <footer className={styles.listDialogActions}><button type="button" className={styles.secondary} disabled={busy} onClick={onClose}>Fermer</button><button type="submit" className={styles.primary} disabled={busy || !content.trim() || !name.trim()}>{busy ? <LoaderCircle size={15} className={styles.spin}/> : <Upload size={15}/>} {preview ? `Importer ${preview.accepted} adresse${preview.accepted>1 ? "s" : ""}` : "Prévisualiser la liste"}</button></footer>
    </form>
  </dialog>;
}
