"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { LoaderCircle, LogIn } from "lucide-react";
import { canAccessProspectCrm, getProspectCrmSession, openProspectCrmSession } from "@/lib/prospect-factory-crm-client";
import styles from "./prospect-web-enrichment.module.css";

export function ProspectCrmSignIn({ submitLabel, onSignedIn, focusOnMount = true }: { submitLabel: string; onSignedIn: () => void; focusOnMount?: boolean }) {
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    if (focusOnMount) input.current?.focus();
    return () => pending.current?.abort();
  }, [focusOnMount]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSubmitting(true);
    setError("");
    try {
      await openProspectCrmSession(token, controller.signal);
      const session = await getProspectCrmSession(controller.signal);
      if (!session.authenticated) throw new Error("La session n’a pas été conservée. Vérifiez que ce site peut utiliser les cookies.");
      if (!canAccessProspectCrm(session.role)) throw new Error("Ce code ne donne pas accès au CRM. Contactez la personne qui gère les accès de votre équipe.");
      if (controller.signal.aborted) return;
      setToken("");
      onSignedIn();
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Connexion au CRM indisponible.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  return <form className={styles.signIn} aria-busy={submitting} onSubmit={event => void signIn(event)}>
    <label>
      Code d’accès de l’équipe
      <input ref={input} type="password" name="password" autoComplete="current-password" maxLength={512}
        required readOnly={submitting} value={token} aria-describedby={error ? errorId : undefined}
        onChange={event => setToken(event.target.value)} />
    </label>
    {error ? <p id={errorId} className={styles.error} role="alert">{error}</p> : null}
    <button className={styles.primary} type="submit" disabled={submitting}>
      {submitting ? <LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> : <LogIn size={16} aria-hidden="true" />}
      {submitting ? "Connexion en cours…" : submitLabel}
    </button>
  </form>;
}
