import type { FoncierBuildingState, FoncierQualificationStatus, FoncierSourceCode, FoncierSourceStatus, FoncierVerificationStatus } from "@/lib/foncier-contract";

export const sourceNames: Record<FoncierSourceCode, string> = { cadastre: "Cadastre", rnb: "Référentiel national des bâtiments", gpu: "Urbanisme", georisques: "Géorisques · informations communales", deal_pprn: "PPRN · périmètres réglementaires", dvf: "Transactions DVF", cartofriches: "Cartofriches", sitadel: "Autorisations d’urbanisme", orthophoto: "Photographie aérienne", lovac: "LOVAC · logements vacants par commune", cangt_vacancy: "CANGT · locaux signalés" };
export const sourceStateNames: Record<FoncierSourceStatus, string> = { not_configured: "Configuration requise", pending: "Non importée", running: "Import en cours", available: "Disponible", stale: "Données anciennes", partial: "Couverture partielle", error: "Import en erreur", out_of_coverage: "Hors couverture connue" };
export const buildingNames: Record<FoncierBuildingState, string> = { unknown: "Couverture du bâti insuffisante", none: "Aucun bâtiment identifié", present: "Bâtiment identifié", low: "Faible emprise bâtie" };
export const qualificationNames: Record<FoncierQualificationStatus, string> = { to_review: "À examiner", researching: "Recherche en cours", to_contact: "À contacter", contacted: "Contact établi", monitoring: "À surveiller", discarded: "Écarté" };
export const verificationNames: Record<FoncierVerificationStatus, string> = { not_verified: "Non vérifiée", in_progress: "Vérification en cours", documented: "Information documentée" };
export const matchNames: Record<string, string> = { intersection: "Intersection géographique", cadastral_reference: "Référence cadastrale explicite", partial_cadastral_reference: "Référence cadastrale partielle · correspondance unique", prefix_absent_unique_match_required: "Référence cadastrale partielle · correspondance unique", parcel_id: "Identifiant cadastral", proximity: "Proximité uniquement", commune: "Échelle communale", address: "Rapprochement par adresse", address_only_unmatched: "Adresse seule · parcelle non rapprochée", rnb_identifier: "Identifiant RNB", multiple_parcels_transaction: "Mutation concernant plusieurs parcelles", conflicting_disposition_values: "Valeurs discordantes dans la source" };
export function sourceState(status: FoncierSourceStatus, completeness?: "available" | "partial" | "unknown") {
  return `${sourceStateNames[status]}${completeness === "partial" && status !== "partial" ? " · couverture partielle" : completeness === "unknown" && status === "available" ? " · couverture à confirmer" : ""}`;
}
export const area = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "Non renseignée" : `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 }).format(value)} m²`;
export const ratio = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "Inconnue" : new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 }).format(value);
export const euro = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "Non renseignée" : new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(value);
export function sourceDate(value: string | null | undefined) {
  if (!value) return "Non renseignée";
  const normalized = /^\d{8}$/.test(value) ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}` : value;
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime()) && /^\d{4}-\d{2}-\d{2}$/.test(normalized) && parsed.toISOString().slice(0, 10) !== normalized) return value;
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "Europe/Paris" }).format(parsed);
}
export function safePublicUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try { const url = new URL(value); return ["https:", "http:"].includes(url.protocol) ? url.href : null; } catch { return null; }
}
