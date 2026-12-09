import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import next from "next";

const { values } = parseArgs({ options: { port: { type: "string", short: "p" } } });
const port = Number(values.port ?? process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port local invalide.");

const hostname = "127.0.0.1";
const host = `${hostname}:${port}`;
const origin = `http://${host}`;
const mapProspectsPath = "/api/prospect-factory/crm/map-prospects";
const enrichmentActivityPath = "/api/prospect-factory/crm/web-enrichment/activity";
const prospectPath = /^\/api\/prospect-factory\/crm\/prospects\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(\/web-enrichment)?$/i;
const proxyHeaders = ["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-port", "x-forwarded-proto", "x-real-ip"];

function isLocalEnrichmentRequest(request) {
  if (request.method !== "GET" && request.method !== "POST") return false;
  if (request.socket.localAddress !== hostname || request.socket.remoteAddress !== hostname) return false;

  const headers = request.headers;
  if (headers.host !== host || headers["sec-fetch-site"] !== "same-origin") return false;
  if (proxyHeaders.some(name => headers[name] !== undefined)) return false;
  if (headers.origin !== origin && (request.method === "POST" || headers.origin !== undefined)) return false;

  const pathname = request.url?.split("?", 1)[0] ?? "";
  if (pathname === mapProspectsPath) return true;
  if (pathname === enrichmentActivityPath) return request.method === "GET";

  const prospect = prospectPath.exec(pathname);
  return Boolean(prospect && (request.method === "GET" || prospect[1]));
}

process.env.WEB_ENRICHMENT_BASE_URL = origin;
const app = next({ dev: true, hostname, port, dir: fileURLToPath(new URL("../", import.meta.url)) });
await app.prepare();
const handle = app.getRequestHandler();

const server = createServer((request, response) => {
  response.setHeader("X-Frame-Options", "SAMEORIGIN");

  // Supply the existing server credential only within the local enrichment workflow.
  const token = process.env.ADMIN_ACCESS_TOKEN?.trim();
  if (token && isLocalEnrichmentRequest(request)) request.headers["x-admin-token"] = token;

  void handle(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});

server.listen(port, hostname, () => process.stdout.write(`Guadeloupe Entreprises · ${origin}\n`));
