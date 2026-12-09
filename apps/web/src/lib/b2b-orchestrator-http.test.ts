import { afterAll, beforeAll, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { GET, POST } from "@/app/api/prospect-factory/crm/enrichment/route";
import { POST as work } from "@/app/api/prospect-factory/crm/enrichment/work/route";
import {
  GET as detail,
  PATCH,
} from "@/app/api/prospect-factory/crm/enrichment/[id]/route";
import { GET as markdown } from "@/app/api/prospect-factory/crm/enrichment/[id]/export/route";
import { closeProspectCrmDatabase } from "./prospect-factory-crm-db";

const saved = {
  token: process.env.ADMIN_ACCESS_TOKEN,
  secret: process.env.ADMIN_SESSION_SECRET,
  role: process.env.ADMIN_ROLE,
  db: process.env.PROSPECTS_CRM_DB_PATH,
};
const context = {
  params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }),
};
beforeAll(() => {
  mkdirSync(resolve("tmp"), { recursive: true });
  closeProspectCrmDatabase();
  process.env.PROSPECTS_CRM_DB_PATH = join(
    mkdtempSync(resolve("tmp/b2b-http-")),
    "crm.sqlite",
  );
  process.env.ADMIN_ACCESS_TOKEN = "isolated-token";
  process.env.ADMIN_SESSION_SECRET =
    "isolated-session-secret-with-sufficient-entropy";
  process.env.ADMIN_ROLE = "DATA_ADMIN";
});
afterAll(() => {
  closeProspectCrmDatabase();
  for (const [key, value] of Object.entries({
    ADMIN_ACCESS_TOKEN: saved.token,
    ADMIN_SESSION_SECRET: saved.secret,
    ADMIN_ROLE: saved.role,
    PROSPECTS_CRM_DB_PATH: saved.db,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
const request = (
  method = "GET",
  authorized = false,
  body: unknown = {},
  origin?: string,
) =>
  new NextRequest("http://localhost/api/prospect-factory/crm/enrichment", {
    method,
    headers: {
      ...(authorized ? { "x-admin-token": "isolated-token" } : {}),
      ...(method !== "GET" ? { "content-type": "application/json" } : {}),
      ...(origin ? { origin } : {}),
    },
    ...(method !== "GET" ? { body: JSON.stringify(body) } : {}),
  });
it("refuse toutes les routes sans session avant tout traitement", async () => {
  for (const response of [
    GET(request()),
    POST(request("POST")),
    work(request("POST")),
    detail(request(), context),
    PATCH(request("PATCH"), context),
    markdown(request(), context),
  ])
    expect((await response).status).toBe(401);
});
it("refuse les mutations d’une autre origine", async () => {
  expect(
    (await POST(request("POST", true, {}, "https://untrusted.example"))).status,
  ).toBe(403);
  expect(
    (await work(request("POST", true, {}, "https://untrusted.example"))).status,
  ).toBe(403);
});
it("rejette les paramètres de dépense invalides sans lancer de worker", async () => {
  const response = await POST(
    request("POST", true, {
      idempotencyKey: "test",
      companies: [{ companyName: "Example" }],
      config: { discoverEmployees: true, maxApifyUsd: -10 },
    }),
  );
  expect(response.status).toBe(422);
  const current = await GET(request("GET", true));
  const body = await current.json();
  expect(body.jobs).toHaveLength(0);
  expect(body.settings.sendEnabled).toBe(false);
  expect(JSON.stringify(body)).not.toContain("isolated-token");
});
