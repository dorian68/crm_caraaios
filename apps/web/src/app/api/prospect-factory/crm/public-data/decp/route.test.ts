import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("@/lib/business-intelligence", () => ({ getDecpPilotComparison: vi.fn() }));
import { getDecpPilotComparison } from "@/lib/business-intelligence";
import { GET } from "./route";

const reader = vi.mocked(getDecpPilotComparison);
function request(query = "siren=123456789", authorized = true) {
  return new NextRequest(`http://localhost/api/prospect-factory/crm/public-data/decp?${query}`, { headers: authorized ? { "x-admin-token": "simulation-decp-token" } : {} });
}
function comparison() {
  const data = { total: 0, totalAmount: null, latestDate: null, contracts: [] };
  return { siren: "123456789", mode: "pilot" as const, generation: "simulation", legacy: { status: "ok" as const, data }, modern: { status: "ok" as const, data: { ...data, provider: "decp-2022" as const, sourceStatus: "empty" as const } } };
}
beforeEach(() => {
  vi.stubEnv("ADMIN_ACCESS_TOKEN", "simulation-decp-token");
  vi.stubEnv("ADMIN_SESSION_SECRET", "simulation-decp-session-secret-only");
  vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN");
  vi.stubEnv("PUBLIC_DATA_DECP_MODE", "pilot");
  reader.mockReset(); reader.mockResolvedValue(comparison());
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("authenticated DECP comparator", () => {
  it("requires CRM authentication before inspecting parameters or fetching sources", async () => {
    const response = await GET(request("siren=invalid", false));
    expect(response.status).toBe(401); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(reader).not.toHaveBeenCalled();
  });
  it("rejects a moderator even with a valid token", async () => {
    vi.stubEnv("ADMIN_ROLE", "MODERATOR");
    expect((await GET(request())).status).toBe(403); expect(reader).not.toHaveBeenCalled();
  });
  it.each(["", "siren=123", "siren=1234567890", "siren=12345678x", "siren=123456789&siren=987654321", "siren=123456789&mode=serve"])("rejects invalid or ambiguous query %s without upstream reads", async query => {
    const response = await GET(request(query));
    expect(response.status).toBe(422); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(reader).not.toHaveBeenCalled();
  });
  it("returns an explicit disabled state and performs no reads in off", async () => {
    vi.stubEnv("PUBLIC_DATA_DECP_MODE", "off");
    const response = await GET(request());
    expect(response.status).toBe(409); expect(await response.json()).toMatchObject({ code: "DECP_DISABLED" });
    expect(reader).not.toHaveBeenCalled();
  });
  it("returns verified results privately and passes only the exact SIREN to the reader", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ comparison: { siren: "123456789", modern: { status: "ok", data: { total: 0, sourceStatus: "empty" } } } });
    expect(reader).toHaveBeenCalledExactlyOnceWith("123456789");
  });
  it("returns 503 on modern source failure while clearly retaining the separate legacy observation", async () => {
    reader.mockResolvedValue({ ...comparison(), modern: { status: "unavailable", error: "HTTP 429" } });
    const response = await GET(request());
    expect(response.status).toBe(503); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ code: "DECP_UNAVAILABLE", comparison: { legacy: { status: "ok" }, modern: { status: "unavailable" } } });
  });
  it("treats rejected/incoherent modern observations as unavailable, not a verified empty result", async () => {
    const value = comparison();
    reader.mockResolvedValue({ ...value, modern: { status: "ok", data: { ...value.modern.data, sourceStatus: "unavailable" } } });
    expect((await GET(request())).status).toBe(503);
  });
  it("serves modern data when only the deprecated source is unavailable", async () => {
    reader.mockResolvedValue({ ...comparison(), legacy: { status: "unavailable", error: "HTTP 503" } });
    expect((await GET(request())).status).toBe(200);
  });
  it("does not return a result after the source is disabled during the read", async () => {
    reader.mockImplementation(async () => { vi.stubEnv("PUBLIC_DATA_DECP_MODE", "off"); return comparison(); });
    const response = await GET(request());
    expect(response.status).toBe(409); expect(await response.json()).not.toHaveProperty("comparison");
  });
  it("sanitizes unexpected failures", async () => {
    reader.mockRejectedValue(new Error("PRIVATE_INTERNAL_ERROR"));
    const response = await GET(request());
    expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toContain("PRIVATE_INTERNAL_ERROR");
  });
});
