const baseUrl = process.env.GUAD_BASE_URL ?? "http://127.0.0.1:3000";
const endpoint = new URL("/api/health", baseUrl);

let response;
try {
  response = await fetch(endpoint, { signal: AbortSignal.timeout(10_000) });
} catch (error) {
  console.error(`GUAD healthcheck unreachable at ${endpoint}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const body = await response.json().catch(() => null);
if (!response.ok || body?.status !== "ok" || body?.checks?.employmentStorage !== "ok" || body?.checks?.employmentDocumentStorage !== "ok") {
  console.error(`GUAD healthcheck failed with HTTP ${response.status}: ${JSON.stringify(body)}`);
  process.exit(1);
}

console.log(`GUAD healthcheck passed: ${endpoint} (${body.service}, profile storage ${body.checks.employmentStorage}/${body.checks.employmentStorageDriver ?? "legacy"}, document storage ${body.checks.employmentDocumentStorage}, auth ${body.checks.employmentAuthentication ?? "legacy"}, identity-ready ${body.identityReleaseReady === true ? "yes" : "no"}, private-persistence-ready ${body.privatePersistenceReleaseReady === true ? "yes" : "no"}, core-release-ready ${body.releaseReady === true ? "yes" : "no"}, commercial-config-ready ${body.commercialConfigurationReady === true ? "yes" : "no"}, public-production-ready ${body.publicProductionReady === true ? "yes" : "no"})`);
