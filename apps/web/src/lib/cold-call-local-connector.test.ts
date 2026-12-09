import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localMeetilyConnection } from "./cold-call-local-connector";
import { GET } from "@/app/api/prospect-factory/calls/connector-local/route";

const directory = mkdtempSync(join(tmpdir(), "caraaios-pairing-simulation-"));
const configPath = join(directory, "connector.json");
const simulatedToken = "simulated-local-connector-token-1234567890";
function config(values = {}) {
  writeFileSync(configPath, JSON.stringify({ version: 1, baseUrl: "http://127.0.0.1:8791", connectorToken: simulatedToken, backend: "community_local", crmOrigin: "http://127.0.0.1:3000", ...values }));
}
beforeEach(() => {
  vi.stubEnv("CARAAIOS_CONNECTOR_CONFIG_PATH", configPath);
  vi.stubEnv("ADMIN_ACCESS_TOKEN", "local-pairing-simulated-admin-token");
  vi.stubEnv("ADMIN_SESSION_SECRET", "local-pairing-simulated-admin-secret");
  vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN");
  config();
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("automatic pairing on the local CRM", () => {
  it("returns credentials only for the exact locally configured CRM origin", () => {
    expect(localMeetilyConnection("http://127.0.0.1:3000")).toMatchObject({ available: true, token: simulatedToken, backend: "community_local" });
    for (const origin of ["https://crm.example.test", "http://localhost:3000", "http://127.0.0.1:3001"]) expect(localMeetilyConnection(origin)).toMatchObject({ available: false });
  });
  it("never discloses credentials or paths for missing or malformed configurations", () => {
    for (const text of ["{", "x".repeat(17_000), "null"]) {
      writeFileSync(configPath, text);
      const result = JSON.stringify(localMeetilyConnection("http://127.0.0.1:3000"));
      expect(result).not.toContain(simulatedToken);
      expect(result).not.toContain(directory);
      expect(JSON.parse(result).available).toBe(false);
    }
    rmSync(configPath);
    expect(localMeetilyConnection("http://127.0.0.1:3000").available).toBe(false);
  });
  it("refuses remote, URL-embedded or malformed connector credentials", () => {
    for (const values of [{ baseUrl: "https://example.test" }, { baseUrl: "http://secret@127.0.0.1:8791" }, { baseUrl: "http://127.0.0.1:8791/path" }, { connectorToken: "short" }, { backend: "unknown" }]) {
      config(values);
      expect(localMeetilyConnection("http://127.0.0.1:3000").available).toBe(false);
    }
  });
  it("requires the CRM data role and denies cross-site credential reads", async () => {
    const path = "http://127.0.0.1:3000/api/prospect-factory/calls/connector-local";
    expect(GET(new NextRequest(path)).status).toBe(401);
    const headers = { "x-admin-token": "local-pairing-simulated-admin-token", host: "127.0.0.1:3000" };
    vi.stubEnv("ADMIN_ROLE", "MODERATOR");
    expect(GET(new NextRequest(path, { headers })).status).toBe(403);
    vi.stubEnv("ADMIN_ROLE", "DATA_ADMIN");
    expect(GET(new NextRequest(path, { headers: { ...headers, origin: "https://attacker.example" } })).status).toBe(403);
    expect(GET(new NextRequest(path, { headers: { ...headers, "sec-fetch-site": "cross-site" } })).status).toBe(403);
    const response = GET(new NextRequest(path, { headers: { ...headers, origin: "http://127.0.0.1:3000" } }));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ available: true, token: simulatedToken });
  });
});
