export class ProspectCrmAccessError extends Error {
  constructor(readonly status: 401 | 403, message: string) {
    super(message);
  }
}

type ProspectCrmSession = { configured: boolean; authenticated: boolean; role: string | null };
const sessionEndpoint = "/api/admin/session";

export function canAccessProspectCrm(role: string | null | undefined) {
  return role === "SUPER_ADMIN" || role === "DATA_ADMIN";
}

export async function getProspectCrmSession(signal?: AbortSignal): Promise<ProspectCrmSession> {
  const unavailable = "La session n’a pas pu être vérifiée. Réessayez dans un instant.";
  const response = await fetch(sessionEndpoint, { cache: "no-store", signal });
  if (!response.ok) throw new Error(unavailable);

  const session = await response.json() as ProspectCrmSession;
  if (typeof session?.configured !== "boolean" || typeof session.authenticated !== "boolean") throw new Error(unavailable);
  return session;
}

export async function openProspectCrmSession(token: string, signal?: AbortSignal) {
  const response = await fetch(sessionEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
    signal
  });
  const session = await response.json().catch(() => null) as { error?: string; role?: string } | null;
  if (response.status === 400 || response.status === 401) throw new Error("Code d’accès incorrect.");
  if (response.status === 503) throw new Error("Contactez l’administrateur pour activer l’accès au CRM.");
  if (!response.ok) throw new Error(session?.error ?? "Connexion indisponible. Réessayez dans un instant.");
  return session;
}

export async function fetchProspectCrmJson<T>(url: string, init?: RequestInit, fallback = "Cette opération n’a pas abouti."): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (response.status === 401) {
    throw new ProspectCrmAccessError(401, "Connectez-vous à Caraaios CRM pour continuer.");
  }

  const data = await response.json() as T & { error?: string };
  if (response.status === 403) throw new ProspectCrmAccessError(403, data.error || fallback);
  if (!response.ok) throw new Error(data.error || fallback);
  return data;
}
