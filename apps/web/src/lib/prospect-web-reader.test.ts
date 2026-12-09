import { describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { createWebReader, extractPdfDocument } from "./prospect-web-reader";
import type { PublicResource } from "./prospect-web-network";

function resource(url: string, body: string | Buffer, type = "text/html", status = 200): PublicResource {
  return { url, status, body: Buffer.isBuffer(body) ? body : Buffer.from(body), contentType: type, headers: {} };
}
function pdfFixture(text: string) {
  const content = `BT /F1 12 Tf 40 760 Td (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
  let value = "%PDF-1.4\n"; const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(value)); value += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(value);
  value += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(value);
}

describe("bounded public document reader", () => {
  it("extracts a real PDF in an isolated process, preserving page numbers", async () => {
    const bytes = pdfFixture("SIMULATION Company contact sales@simulation.example");
    const parsed = await extractPdfDocument(bytes, 1);
    expect(parsed.text).toContain("sales@simulation.example");
    expect(parsed.pageCount).toBe(1);
    expect(parsed.pages[0]).toMatchObject({ pageNumber: 1 });
    const reader = createWebReader({ fetchResource: async url => url.endsWith("robots.txt") ? resource(url, "User-agent: *\nAllow: /", "text/plain") : resource(url, bytes, "application/pdf") });
    try { const doc = await reader.read("https://simulation.example/company.pdf"); expect(doc.kind).toBe("pdf"); expect(doc.html).toContain("sales@simulation.example"); expect(reader.metrics().pdfDocuments).toBe(1); }
    finally { await reader.close(); }
  }, 25_000);

  it("discovers nested sitemaps, prioritises useful URLs and honours per-site robots", async () => {
    const seen: string[] = [];
    const reader = createWebReader({ fetchResource: async url => {
      seen.push(url);
      if (url.endsWith("robots.txt")) return resource(url, "User-agent: *\nDisallow: /private\nSitemap: https://maps.simulation.example/index.xml", "text/plain");
      if (url.endsWith("index.xml")) return resource(url, '<sitemapindex><sitemap><loc>https://maps.simulation.example/company.xml.gz</loc></sitemap></sitemapindex>', "application/xml");
      if (url.endsWith("company.xml.gz")) return resource(url, gzipSync('<urlset><url><loc>https://simulation.example/news</loc></url><url><loc>https://simulation.example/contact</loc></url><url><loc>https://simulation.example/private/team</loc></url><url><loc>https://other.example/unrelated</loc></url></urlset>'), "application/gzip");
      return resource(url, "", "text/plain", 404);
    } });
    try {
      const urls = await reader.discoverSitemapUrls("https://simulation.example/", { query: "contact" });
      expect(urls).toEqual(["https://simulation.example/contact", "https://simulation.example/news"]);
      expect(seen).toContain("https://maps.simulation.example/robots.txt");
      await expect(reader.read("https://simulation.example/private/team")).rejects.toThrow(/robots/);
      expect(seen).not.toContain("https://simulation.example/private/team");
    } finally { await reader.close(); }
  });

  it("executes JavaScript in real Chromium while private resources, POSTs and sockets remain blocked", async () => {
    const seen: string[] = [];
    let privateHits = 0;
    const privateServer = createServer((_request, response) => { privateHits++; response.end("PRIVATE DATA MUST NEVER BE READ"); });
    await new Promise<void>(ok => privateServer.listen(0, "127.0.0.1", ok));
    const address = privateServer.address();
    if (!address || typeof address === "string") throw new Error("Simulation listener missing");
    const privateUrl = `http://127.0.0.1:${address.port}/secret`;
    const reader = createWebReader({ fetchResource: async url => {
      seen.push(url);
      if (url.endsWith("robots.txt")) return resource(url, "User-agent: *\nAllow: /", "text/plain");
      if (url.endsWith("app.js")) return resource(url, `fetch('/api/company').then(r=>r.json()).then(v=>{document.getElementById('app').innerHTML='<h1>'+v.name+'</h1><a href="mailto:'+v.email+'">Email</a><a href="/contact">Contact</a>'});fetch('${privateUrl}').catch(()=>{});fetch('/write',{method:'POST',body:'forbidden'}).catch(()=>{});try{new WebSocket('ws://127.0.0.1:${address.port}/socket')}catch{};`, "application/javascript");
      if (url.endsWith("api/company")) return resource(url, JSON.stringify({ name: "SIMULATION Rendered Company", email: "sales@simulation.example" }), "application/json");
      return resource(url, '<!doctype html><html><body><div id="app"></div><script src="/app.js"></script></body></html>');
    } });
    try {
      const doc = await reader.read("https://simulation.example/", { render: "auto" });
      expect(doc.kind).toBe("rendered");
      expect(doc.text.toLowerCase()).toContain("simulation rendered company");
      expect(doc.html).toContain("sales@simulation.example");
      expect(doc.links).toContain("https://simulation.example/contact");
      expect(seen).toContain("https://simulation.example/api/company");
      expect(seen.some(url => url.includes("127.0.0.1") || url.endsWith("/write"))).toBe(false);
      expect(reader.metrics().renderedPages).toBe(1);
      expect(reader.metrics().blockedRequests).toBeGreaterThan(0);
      expect(privateHits).toBe(0);
    } finally { await reader.close(); await new Promise<void>((ok, reject) => privateServer.close(error => error ? reject(error) : ok())); }
    await expect(reader.read("https://simulation.example/")).rejects.toThrow(/terminée/);
  }, 25_000);

  it("stops on budgets and reports unavailable or robot-blocked documents", async () => {
    const reader = createWebReader({ maxRequests: 2, fetchResource: async url => resource(url, url.endsWith("robots.txt") ? "User-agent: *\nAllow: /" : "<h1>Public sample</h1>") });
    try { await reader.read("https://simulation.example/"); await expect(reader.read("https://simulation.example/next")).rejects.toThrow(/budget/); }
    finally { await reader.close(); }
    const denied = createWebReader({ fetchResource: async url => resource(url, "", "text/plain", 403) });
    try { await expect(denied.read("https://simulation.example/company.pdf")).rejects.toThrow(/403/); }
    finally { await denied.close(); }
  });
});
