"use client";

import { type KeyboardEvent, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import type { EmailReviewCard } from "@/lib/prospect-email-review-contract";
import { emailHasSignature, emailTextWithSignature } from "@/lib/prospect-email-message";
import styles from "./email-review-workspace.module.css";

type Props = {
  card: EmailReviewCard;
  body: string;
  signature?: { html: string; text: string } | null;
  navigation?: { position: number; total: number; onNavigate: (direction: -1 | 1) => void };
  onClose: () => void;
};

export function EmailReadingDialog({ card, body, signature, navigation, onClose }: Props) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (message.current) message.current.scrollTop = 0;
  }, [card.id]);

  const hasPrevious = Boolean(navigation && navigation.position > 1);
  const hasNext = Boolean(navigation && navigation.position < navigation.total);

  function navigate(direction: -1 | 1) {
    if (direction === -1 ? hasPrevious : hasNext) navigation?.onNavigate(direction);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      if (event.altKey) {
        event.preventDefault();
        event.stopPropagation();
      } else if (navigation && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        navigate(event.key === "ArrowLeft" ? -1 : 1);
      }
      return;
    }
    if (event.key !== "Tab") return;
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button, [tabindex='0'], a[href]"))
      .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
    const first = stops[0];
    const last = stops.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return createPortal(
    <div className={styles.readingOverlay} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className={styles.readingDialog} role="dialog" aria-modal="true" aria-labelledby="email-reading-subject" onKeyDown={handleKeyDown}>
        <header className={styles.readingHeader}>
          <div>
            <p>{card.companyName}</p>
            <h2 id="email-reading-subject">{card.subject || "Sans objet"}</h2>
          </div>
          <button ref={closeButton} type="button" className={styles.refresh} onClick={onClose} aria-label="Fermer la lecture de l’e-mail"><X size={21} aria-hidden="true" /></button>
        </header>
        <div className={styles.readingMetadata}>
          <dl className={styles.readingRecipient}>
            <dt>À</dt>
            <dd>{card.recipientEmail || "Adresse e-mail à compléter"}</dd>
          </dl>
          {navigation ? <nav className={styles.readingNavigation} aria-label="Navigation dans les e-mails">
            <button type="button" aria-label="E-mail précédent" title="E-mail précédent" aria-keyshortcuts="ArrowLeft" aria-disabled={!hasPrevious} onClick={() => navigate(-1)}>
              <ArrowLeft size={17} aria-hidden="true" />
            </button>
            <span aria-live="polite" aria-atomic="true">{navigation.position} / {navigation.total}</span>
            <button type="button" aria-label="E-mail suivant" title="E-mail suivant" aria-keyshortcuts="ArrowRight" aria-disabled={!hasNext} onClick={() => navigate(1)}>
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </nav> : null}
        </div>
        <div ref={message} className={styles.readingMessage} tabIndex={0} role="region" aria-label="Message">
          <div>{emailTextWithSignature(body || "Message à compléter", signature?.html ? "" : signature?.text ?? "")}</div>
          {signature?.html && !emailHasSignature(body, signature.text) ? <div className={styles.signatureHtml} role="region" aria-label="Signature Gmail" dangerouslySetInnerHTML={{ __html: signature.html }} /> : null}
          {card.preparation ? <details key={card.id} className={styles.context}>
            <summary>Sources de préparation</summary>
            <p>{card.preparation.signal.fact}</p>
            <p><a href={card.preparation.signal.url} target="_blank" rel="noreferrer">Source du signal</a>
              {card.preparation.signal.publishedAt ? ` · ${card.preparation.signal.publishedAt.slice(0,10)}` : ""}</p>
            <p><a href={card.preparation.address.url} target="_blank" rel="noreferrer">Source de l’adresse professionnelle</a></p>
          </details> : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
