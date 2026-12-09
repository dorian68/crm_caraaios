"use client";

import { MessageSquareText, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import styles from "./map-prospecting-assistant.module.css";

export function MapProspectingAssistant({ onSearch }: { onSearch: (query: string) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const formId = useId();

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  return <div className={styles.assistant} data-map-assistant-expanded={open}>
    {open ? <form id={formId} className={styles.form} role="search" aria-label="Assistant de prospection"
      onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); close(); }
      }}
      onSubmit={event => {
        event.preventDefault();
        const query = draft.trim();
        if (query.length < 2) return;
        onSearch(query);
        close();
      }}>
      <header>
        <label htmlFor={`${formId}-input`}>Assistant de prospection</label>
        <button type="button" className={styles.close} onClick={close} aria-label="Fermer l’assistant"><X size={17} aria-hidden="true" /></button>
      </header>
      <div className={styles.search}>
        <input ref={input} id={`${formId}-input`} type="search" value={draft} onChange={event => setDraft(event.target.value)} placeholder="Entreprise ou commune" autoComplete="off" maxLength={160} />
        <button type="submit" className={styles.submit} aria-label="Rechercher sur la carte" disabled={draft.trim().length < 2}><Search size={18} aria-hidden="true" /></button>
      </div>
    </form> : <button ref={trigger} type="button" className={styles.trigger} aria-expanded={false} onClick={() => setOpen(true)}>
      <MessageSquareText size={17} aria-hidden="true" /> Assistant de prospection
    </button>}
  </div>;
}
