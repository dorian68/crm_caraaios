import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/data/establishment-store", () => ({ activeDatasetKind: "real", getCompanyBySiren: vi.fn(() => null), getEstablishmentsForCompany: vi.fn(() => []) }));
vi.mock("@/lib/enterprise-db", () => ({ getEnterpriseCompanyBySiren: vi.fn(() => null), getEnterpriseLocationsBySiren: vi.fn(() => []) }));
vi.mock("@/lib/website-enrichment-db", () => ({ getWebsiteEnrichmentsBySiren: vi.fn(() => []) }));
vi.mock("@/lib/osm-business-db", () => ({ getOsmBusinessProfilesBySiren: vi.fn(() => []) }));
import { getEnterpriseLocationsBySiren } from "./enterprise-db";
import { resolveMapProspect } from "./map-prospect-source";

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });
describe("map public source resolution", () => {
  it("uses an explicitly supplied official transport without changing the default fetch", async () => {
    const native = vi.fn(); vi.stubGlobal("fetch", native);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ results: [{ siren: "123456789", nom_complet: "SIMULATION Transport officiel", matching_etablissements: [{ siret: "12345678900028", code_postal: "97122", libelle_commune: "Baie-Mahault" }] }] }));
    const result = await resolveMapProspect({ siren: "123456789", siret: "12345678900028" }, undefined, { fetcher });
    expect(result.siret).toBe("12345678900028"); expect(fetcher).toHaveBeenCalledTimes(1); expect(native).not.toHaveBeenCalled();
  });
  it("resolves exact local SIRET with a sourced identity and does not invent contact people", async () => {
    vi.mocked(getEnterpriseLocationsBySiren).mockReturnValueOnce([{ siren: "123456789", siret: "12345678900010", legal_name: "SIMULATION Source locale", trade_name: "SIMULATION Enseigne", commune: "Les Abymes", address: "Adresse simulée", sector: "Services", naf_code: "6201Z", workforce_band: "11", workforce_year: 2024, is_head_office: 1, last_processed_at: "2026-11-01", description: "Description source" }] as ReturnType<typeof getEnterpriseLocationsBySiren>);
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const result = await resolveMapProspect({ siren: "123456789", siret: "12345678900010" });
    expect(result.input.snapshot).toMatchObject({ companyName: "SIMULATION Source locale", country: "France", territory: "Guadeloupe", dedupeKey: "FR:SIREN:123456789" });
    expect(result.input.snapshot.contactName).toBeUndefined();
    expect(result.source.referenceDate).toBe("2026-11-01");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("checks the exact remote registry identifier and refuses a different company", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ results: [{ siren: "987654321", siege: { siret: "98765432100010" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(resolveMapProspect({ siren: "123456789" })).rejects.toMatchObject({ status: 404 });
    expect(new URL(String(fetchMock.mock.calls[0]?.[0])).hostname).toBe("recherche-entreprises.api.gouv.fr");
  });
  it("uses matching establishment from the remote result rather than the headquarters or latest result", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ siren: "123456789", nom_raison_sociale: "SIMULATION Annuaire", siege: { siret: "12345678900010", libelle_commune: "Paris" }, matching_etablissements: [{ siret: "12345678900028", libelle_commune: "Baie-Mahault", code_postal: "97122", adresse: "Adresse simulée" }] }] })));
    const result = await resolveMapProspect({ siren: "123456789", siret: "12345678900028" });
    expect(result.siret).toBe("12345678900028");
    expect(result.input.snapshot.city).toBe("Baie-Mahault");
  });
  it.each([
    ["97209", "97200", "Fort-de-France", "Martinique"],
    ["97302", "97300", "Cayenne", "Guyane française"]
  ])("labels an exact local establishment in commune %s using the public code", async (code, postal, city, territory) => {
    vi.mocked(getEnterpriseLocationsBySiren).mockReturnValueOnce([{
      siren: "123456789", siret: "12345678900010", legal_name: "SIMULATION Compte local",
      commune: city, commune_code: code, postal_code: postal, is_head_office: 1
    }] as ReturnType<typeof getEnterpriseLocationsBySiren>);
    const result = await resolveMapProspect({ siren: "123456789", siret: "12345678900010" });
    expect(result.input.snapshot).toMatchObject({ country: "France", territory, region: territory, city,
      dedupeKey: "FR:SIREN:123456789" });
  });
  it("does not label a metropolitan headquarters as a Guadeloupe establishment", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ siren: "123456789", nom_raison_sociale: "SIMULATION Siège distant", siege: { siret: "12345678900010", libelle_commune: "Paris", code_postal: "75001" }, matching_etablissements: [] }] })));
    await expect(resolveMapProspect({ siren: "123456789", siret: "12345678900010" })).rejects.toMatchObject({ status: 404 });
  });
  it("recovers local establishments when a direct SIREN response contains headquarters only", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ results: [{ siren: "123456789", nom_complet: "SIMULATION Compte régional", siege: { siret: "12345678900010", code_postal: "75001" } }] }))
      .mockResolvedValueOnce(Response.json({ results: [{ siren: "123456789", nom_complet: "SIMULATION Compte régional", matching_etablissements: [{ siret: "12345678900028", code_postal: "97122", libelle_commune: "Baie-Mahault" }] }] }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await resolveMapProspect({ siren: "123456789" });
    expect(result.siret).toBe("12345678900028");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchMock.mock.calls[1]?.[0])).searchParams.get("q")).toBe("SIMULATION Compte régional");
  });
});
