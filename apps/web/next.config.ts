import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Separate opt-in browser-test servers cannot share Next's dev output lock.
  distDir: /^\.next-foncier-[a-z0-9-]+$/.test(process.env.GUAD_TEST_DIST_DIR ?? "") ? process.env.GUAD_TEST_DIST_DIR : ".next",
  typedRoutes: true,
  devIndicators: false,
  allowedDevOrigins: ["127.0.0.1", "192.168.1.136", "192.168.1.72"],
  serverExternalPackages: ["@duckdb/node-api", "playwright", "pdf-parse"],
  outputFileTracingIncludes: {
    "/api/prospect-factory/crm/commercial/knowledge/documents": ["./scripts/commercial-knowledge-docx-worker.mjs", "./scripts/prospect-web-pdf-worker.mjs"],
    "/api/prospect-factory/crm/*": ["./scripts/prospect-web-pdf-worker.mjs", "../../scripts/prospect-web-worker.mjs"],
    "/api/v1/cv-market/runs": ["./scripts/cv-parser-worker.mjs"],
    "/api/v2/employment/profiles/import": ["./scripts/cv-parser-worker.mjs"]
  },
  outputFileTracingExcludes: {
    // Operational land data is mounted at runtime, never shipped with the app.
    "/*": [
      "../../data/foncier*.sqlite*", "./data/foncier*.sqlite*",
      "../../data/foncier-*.json", "./data/foncier-*.json",
      "../../data/foncier-*/**/*", "./data/foncier-*/**/*",
      "../../data/foncier/**/*", "./data/foncier/**/*",
      "../../data/imports/foncier/**/*", "./data/imports/foncier/**/*",
      "../../data/private/foncier*.sqlite*", "./data/private/foncier*.sqlite*"
    ],
    "/api/prospect-factory/*": ["../../data/prospects-db/**/*", "./data/prospects-db/**/*"]
  }
};

export default nextConfig;
