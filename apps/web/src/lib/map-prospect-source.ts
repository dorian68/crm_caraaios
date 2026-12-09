import "server-only";
import { activeDatasetKind, getCompanyBySiren, getEstablishmentsForCompany } from "@/data/establishment-store";
import { getEnterpriseCompanyBySiren, getEnterpriseLocationsBySiren } from "@/lib/enterprise-db";
import { getWebsiteEnrichmentsBySiren } from "@/lib/website-enrichment-db";
import { getOsmBusinessProfilesBySiren } from "@/lib/osm-business-db";
import { getNafLabel } from "@/lib/naf";
import type { AddProspectInput } from "@/lib/prospect-factory-crm-contract";
import type { MapProspectInput } from "./map-prospect-contract";
import { departmentFromLocation, MAP_TERRITORIES, type MapDepartment } from "./map-territories";

export class MapProspectSourceError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
export type ResolvedMapProspect = {
  siren: string; siret: string; input: AddProspectInput;
  source: { sourceUrl: string; referenceDate: string | null; establishmentCount: number; fieldSources: Record<string, string> };
};
function httpUrl(value: unknown) {
  if (typeof value !== "string") return null;
  try { const url = new URL(value); return ["http:", "https:"].includes(url.protocol) ? url.href : null; } catch { return null; }
}
function text(value: unknown) { return typeof value === "string" && value.trim() ? value.trim() : null; }
function build(input: MapProspectInput, row: {
  siret: string; name: string; commercialName: string | null; commune: string; address: string | null;
  activity: string | null; sector: string | null; employeeRange: string | null;
  department: MapDepartment;
  website?: string | null; phone?: string | null; referenceDate: string | null; establishmentCount: number;
}): ResolvedMapProspect {
  const sourceUrl = `https://annuaire-entreprises.data.gouv.fr/entreprise/${input.siren}`;
  const osm = (getOsmBusinessProfilesBySiren(input.siren) ?? []).filter((r) => !r.siret || r.siret === row.siret);
  const websites = getWebsiteEnrichmentsBySiren(input.siren) ?? [];
  const website = httpUrl(row.website) ?? websites.map((r) => httpUrl(r.final_url ?? r.input_url)).find(Boolean) ?? osm.map((r) => httpUrl(r.website)).find(Boolean) ?? null;
  const osmPhone = osm.find((r) => r.phone);
  const phone = row.phone ?? osmPhone?.phone ?? null;
  const phoneSource = !row.phone && osmPhone ? `https://www.openstreetmap.org/${osmPhone.element_type}/${osmPhone.osm_id}` : null;
  const fieldSources = { identity: sourceUrl, ...(phone ? { phone: phoneSource ?? "Fiche publique locale de la carte ; provenance primaire non renseignée" } : {}), ...(website ? { website } : {}) };
  return {
    siren: input.siren, siret: row.siret,
    source: { sourceUrl, referenceDate: row.referenceDate, establishmentCount: row.establishmentCount, fieldSources },
    input: {
      warehouseId: `map:FR:SIREN:${input.siren}`,
      snapshot: {
        dedupeKey: `FR:SIREN:${input.siren}`, companyName: row.name, commercialName: row.commercialName,
        country: "France", territory: MAP_TERRITORIES[row.department].name, region: MAP_TERRITORIES[row.department].name, city: row.commune,
        vertical: row.sector, recordOrigin: "interactive_map_public", sourceUrls: [...new Set([sourceUrl, website, phone ? phoneSource : null].filter(Boolean))].join("\n"),
        leadScore: 0, certification: "bronze", activityDetail: row.activity, employeeRange: row.employeeRange,
        website, phone
      },
      enrichment: { address: row.address }, qualification: { status: "to_qualify", priority: "normal" }
    }
  };
}

/** Client supplies only identifiers; names and coordinates are loaded from trusted public records. */
export async function resolveMapProspect(input: MapProspectInput, signal?: AbortSignal, options: { fetcher?: typeof fetch } = {}): Promise<ResolvedMapProspect> {
  const locations = getEnterpriseLocationsBySiren(input.siren) ?? [];
  const selected = input.siret ? locations.find((r) => r.siret === input.siret) : locations.find((r) => r.is_head_office) ?? locations[0];
  if (selected) {
    const company = getEnterpriseCompanyBySiren(input.siren);
    return build(input, {
      siret: selected.siret, name: company?.legal_name ?? selected.legal_name,
      commercialName: selected.trade_name ?? company?.usual_name ?? null, commune: selected.commune, address: selected.address,
      department: departmentFromLocation(selected.commune_code, selected.postal_code) ?? "971",
      activity: selected.naf_code ? getNafLabel(selected.naf_code) ?? selected.description : selected.description,
      sector: selected.sector, employeeRange: selected.workforce_band ? `Tranche SIRENE ${selected.workforce_band}${selected.workforce_year ? ` (${selected.workforce_year})` : ""}` : null,
      referenceDate: company?.source_reference_date ?? selected.last_processed_at, establishmentCount: locations.length
    });
  }
  const company = getCompanyBySiren(input.siren);
  const seedLocations = company ? getEstablishmentsForCompany(company.id) : [];
  const seed = input.siret ? seedLocations.find((r) => r.siret === input.siret) : seedLocations.find((r) => r.isHeadOffice) ?? seedLocations[0];
  if (seed && company) {
    if (activeDatasetKind === "demo") throw new MapProspectSourceError("Cette fiche de démonstration ne peut pas être ajoutée au CRM de production.", 422);
    return build(input, {
      siret: seed.siret, name: company.raisonSociale, commercialName: seed.enseigne ?? company.nomCommercial ?? null,
      department: "971",
      commune: seed.commune, address: seed.adresseComplete, activity: seed.libelleNaf, sector: seed.secteurNormalise,
      employeeRange: company.trancheEffectif ?? null, website: company.siteWeb, phone: company.telephonePublic,
      referenceDate: null, establishmentCount: seedLocations.length
    });
  }
  // Search can display an Annuaire result not yet present in the local SIRENE mirror.
  const url = new URL("https://recherche-entreprises.api.gouv.fr/search");
  const fetcher = options.fetcher ?? fetch;
  url.searchParams.set("q", input.siret ?? input.siren);
  url.searchParams.set("departement", "971,972,973"); url.searchParams.set("per_page", "1");
  url.searchParams.set("minimal", "true"); url.searchParams.set("include", "siege,matching_etablissements");
  url.searchParams.set("limite_matching_etablissements", "10");
  try {
    const response = await fetcher(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000), headers: { Accept: "application/json" }, cache: "no-store" });
    if (!response.ok) throw new MapProspectSourceError("L’Annuaire des Entreprises est momentanément indisponible. Réessayez.", 503);
    const data = await response.json() as { results?: Array<Record<string, unknown>> };
    let official = data.results?.find((r) => r.siren === input.siren);
    if (!official) throw new MapProspectSourceError("Cette entreprise n’a pas été retrouvée dans les données publiques.", 404);
    // Direct SIREN lookup returns headquarters only, even with the department filter.
    // A second textual lookup can recover the local establishments; identity is still checked exactly.
    if (!input.siret && (!Array.isArray(official.matching_etablissements) || !official.matching_etablissements.length) && (text(official.nom_raison_sociale) ?? text(official.nom_complet))) {
      url.searchParams.set("q", String(official.nom_raison_sociale ?? official.nom_complet));
      url.searchParams.set("per_page", "25"); url.searchParams.set("limite_matching_etablissements", "100");
      const localReply = await fetcher(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000), headers: { Accept: "application/json" }, cache: "no-store" });
      if (localReply.ok) {
        const local = await localReply.json() as { results?: Array<Record<string, unknown>> };
        official = local.results?.find((r) => r.siren === input.siren) ?? official;
      }
    }
    const seat = typeof official.siege === "object" && official.siege ? official.siege as Record<string, unknown> : null;
    const matching = Array.isArray(official.matching_etablissements) ? official.matching_etablissements as Array<Record<string, unknown>> : [];
    const candidates = [...matching, ...(seat ? [seat] : [])];
    const locationDepartment = (r?: Record<string, unknown>) => departmentFromLocation(text(r?.commune), text(r?.code_postal));
    const location = input.siret ? candidates.find((r) => r.siret === input.siret)
      : candidates.find((r) => locationDepartment(r) && r.etat_administratif === "A") ?? candidates.find((r) => locationDepartment(r));
    const siret = text(location?.siret);
    const department = locationDepartment(location);
    if (!location || !department || !siret || !/^\d{14}$/.test(siret) || !siret.startsWith(input.siren)) throw new MapProspectSourceError("L’établissement sélectionné n’a pas été retrouvé dans les territoires de la carte. Actualisez la carte.", 404);
    return build(input, {
      siret, name: text(official.nom_raison_sociale) ?? text(official.nom_complet) ?? `Entreprise ${input.siren}`,
      commercialName: text(location.nom_commercial), commune: text(location.libelle_commune) ?? MAP_TERRITORIES[department].name,
      department,
      address: text(location.adresse), activity: text(official.activite_principale) ? getNafLabel(String(official.activite_principale)) ?? String(official.activite_principale) : null,
      sector: null, employeeRange: text(official.tranche_effectif_salarie), referenceDate: text(official.date_mise_a_jour_rne),
      establishmentCount: typeof official.nombre_etablissements === "number" ? official.nombre_etablissements : matching.length || 1
    });
  } catch (error) {
    if (error instanceof MapProspectSourceError) throw error;
    throw new MapProspectSourceError("La vérification des données publiques n’a pas abouti. Réessayez dans un instant.", 503);
  }
}
