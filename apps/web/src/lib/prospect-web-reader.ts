import "server-only";

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { convert } from "html-to-text";
import sanitizeHtml from "sanitize-html";
import { XMLParser } from "fast-xml-parser";
import type { Browser, BrowserContext } from "playwright";
import { decodePublicText, fetchPublicResource, publicWebsiteUrl, robotsAllows, WebEnrichmentError, type PublicResource, type PublicResourceOptions } from "./prospect-web-network";

export type ReadDocument = {
  url: string; status: number; html: string; text: string;
  kind: "html" | "pdf" | "text" | "rendered";
  links: string[]; warnings: string[]; pageCount?: number;
  pages?: Array<{ pageNumber: number; text: string }>;
};
export type WebReaderOptions = {
  maxRequests?: number;
  deadlineMs?: number;
  renderJavascript?: boolean;
  /** Internal dependency injection for simulation; never accepted from an HTTP request. */
  fetchResource?: (url: string, options?: PublicResourceOptions) => Promise<PublicResource>;
};
type RobotPolicy = { allowed: boolean; text: string; sitemaps: string[]; reason?: string };
type Metrics = { requests: number; renderedPages: number; pdfDocuments: number; sitemapDocuments: number; blockedRequests: number; warnings: string[] };
const rootPath = () => process.cwd().replaceAll("\\", "/").endsWith("/apps/web") ? resolve(process.cwd()) : resolve(process.cwd(), "apps/web");
const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hostKey = (value: string) => new URL(value).hostname.toLowerCase().replace(/^www\./, "");
const plainText = (html: string) => convert(html, { wordwrap: false, selectors: [{ selector: "script", format: "skip" }, { selector: "style", format: "skip" }, { selector: "a", options: { ignoreHref: true } }] }).replace(/\u0000/g, "").slice(0, 180_000).trim();

export function extractDocumentLinks(html: string, pageUrl: string): string[] {
  const result = new Set<string>();
  sanitizeHtml(html, { allowedTags: [], allowedAttributes: {}, onOpenTag: (name, attrs) => {
    if (name !== "a" || !attrs.href) return;
    try {
      const url = publicWebsiteUrl(new URL(attrs.href, pageUrl).href);
      if (!/\.(?:png|jpe?g|gif|webp|svg|zip|mp[34]|avi|woff2?)(?:$|\?)/i.test(url.pathname)) result.add(url.href);
    } catch { /* Non-public and non-web links are not traversal candidates. */ }
  } });
  return [...result].slice(0, 150);
}

function needsRendering(html: string, text: string) {
  const scripts = (html.match(/<script\b/gi) ?? []).length;
  return scripts > 0 && (text.length < 700 || /enable javascript|activer javascript|javascript (?:is required|doit)|id=["'](?:root|app|__next)["'][^>]*>\s*<\//i.test(html));
}

export async function extractPdfDocument(bytes: Uint8Array, pageNumber?: number): Promise<{ text: string; pageCount: number; pages: Array<{ pageNumber: number; text: string }>; warnings: string[] }> {
  if (bytes.length > 8_000_000 || Buffer.from(bytes.slice(0, 5)).toString("ascii") !== "%PDF-") throw new WebEnrichmentError("Le document n’est pas un PDF texte valide ou dépasse 8 Mo.");
  const worker = resolve(rootPath(), "scripts/prospect-web-pdf-worker.mjs");
  return new Promise((ok, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=192", worker], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, NODE_ENV: "production" } });
    let output = "", errorOutput = "", settled = false;
    const fail = (message: string) => { if (settled) return; settled = true; clearTimeout(timer); child.kill(); reject(new Error(message)); };
    const timer = setTimeout(() => fail("La lecture du PDF a dépassé 12 secondes."), 12_000);
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString("utf8"); if (output.length > 1_000_000) fail("Le texte du PDF dépasse la limite de lecture."); });
    child.stderr.on("data", (chunk: Buffer) => { if (errorOutput.length < 1000) errorOutput += chunk.toString("utf8"); });
    child.once("error", () => fail("Le lecteur PDF local n’a pas pu démarrer."));
    child.once("close", code => {
      if (settled) return;
      clearTimeout(timer);
      if (code !== 0) { fail("Le PDF n’a pas pu être lu par le lecteur local."); return; }
      try {
        const result = JSON.parse(output);
        if (!result.ok || typeof result.text !== "string" || !Array.isArray(result.pages)) { fail(result.error || "Le PDF ne contient pas de texte exploitable."); return; }
        settled = true; ok({ text: result.text, pageCount: result.pageCount, pages: result.pages, warnings: result.warnings || [] });
      } catch { fail("Le lecteur PDF n’a pas retourné un résultat exploitable."); }
    });
    child.stdin.on("error", () => { /* Worker startup/exit is handled above. */ });
    child.stdin.end(JSON.stringify({ bytesBase64: Buffer.from(bytes).toString("base64"), pageNumber, maxPages: 30, maxTextChars: 180_000 }));
  });
}

/** Per-run reader. Browser requests are offline, intercepted, and fulfilled by the pinned HTTP reader. */
export function createWebReader(options: WebReaderOptions = {}) {
  const maximum = Math.max(1, Math.min(options.maxRequests ?? 40, 100));
  const deadline = Date.now() + Math.max(1000, Math.min(options.deadlineMs ?? 120_000, 300_000));
  const fetchResource = options.fetchResource ?? fetchPublicResource;
  const metrics: Metrics = { requests: 0, renderedPages: 0, pdfDocuments: 0, sitemapDocuments: 0, blockedRequests: 0, warnings: [] };
  const robotPolicies = new Map<string, Promise<RobotPolicy>>();
  const resourceCache = new Map<string, PublicResource>();
  let browser: Browser | null = null, context: BrowserContext | null = null, closed = false;
  let browserPending: Promise<BrowserContext> | null = null;
  function consume() {
    if (closed) throw new Error("Cette lecture est terminée.");
    if (Date.now() >= deadline) throw new Error("Le délai d’exploration est atteint.");
    if (metrics.requests >= maximum) throw new Error("Le budget de requêtes de l’exploration est atteint.");
    metrics.requests++;
  }
  async function policyFor(url: URL): Promise<RobotPolicy> {
    let pending = robotPolicies.get(url.origin);
    if (!pending) {
      pending = (async () => {
        try {
          const response = await perform(new URL("/robots.txt", url).href, true, 500_000);
          if (new URL(response.url).origin !== url.origin) return { allowed: false, text: "", sitemaps: [], reason: "Le fichier robots redirige vers un autre site." };
          if (response.status === 404 || response.status === 410) return { allowed: true, text: "", sitemaps: [] };
          if (response.status !== 200) return { allowed: false, text: "", sitemaps: [], reason: `robots.txt inaccessible (HTTP ${response.status}).` };
          const text = decodePublicText(response);
          const sitemaps = [...text.matchAll(/^\s*sitemap\s*:\s*(\S+)/gmi)].map(match => match[1]).slice(0, 5);
          return { allowed: true, text, sitemaps };
        } catch (error) { return { allowed: false, text: "", sitemaps: [], reason: error instanceof Error ? error.message : "robots.txt inaccessible." }; }
      })();
      robotPolicies.set(url.origin, pending);
    }
    return pending;
  }
  async function checkRobots(url: URL) {
    const policy = await policyFor(url);
    if (!policy.allowed || !robotsAllows(policy.text, url.pathname + url.search)) {
      metrics.blockedRequests++;
      throw new WebEnrichmentError(policy.reason ?? `La lecture de ${url.pathname} est refusée par robots.txt.`);
    }
  }
  async function perform(raw: string, skipRobots = false, maxBytes = 1_500_000): Promise<PublicResource> {
    if (closed) throw new Error("Cette lecture est terminée.");
    const url = publicWebsiteUrl(raw);
    if (!skipRobots) await checkRobots(url);
    const cached = resourceCache.get(url.href); if (cached) return cached;
    consume();
    const response = await fetchResource(url.href, {
      maxBytes, timeoutMs: Math.min(7000, Math.max(100, deadline - Date.now())),
      beforeRequest: async (target, redirectIndex) => { if (redirectIndex > 0) consume(); if (!skipRobots) await checkRobots(target); }
    });
    publicWebsiteUrl(response.url);
    if (!skipRobots && response.url !== url.href) await checkRobots(new URL(response.url));
    if (response.status === 200 && response.body.length < 1_500_000 && resourceCache.size < 50) resourceCache.set(url.href, response);
    return response;
  }

  async function browserContext(): Promise<BrowserContext> {
    if (context) return context;
    if (browserPending) return browserPending;
    browserPending = (async () => {
      const { chromium } = await import("playwright");
      try {
        browser = await chromium.launch({ headless: true, timeout: 10_000, args: ["--disable-background-networking", "--disable-quic", "--disable-extensions", "--disable-sync", "--disable-component-update", "--disable-default-apps", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--js-flags=--max-old-space-size=192"] });
      } catch { throw new Error("Le rendu JavaScript n’est pas disponible : installer Chromium avec npx playwright install chromium sur le serveur."); }
      context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, permissions: [], offline: true, userAgent: "CaraaiosContactResearch/2.0", viewport: { width: 1280, height: 900 } });
      await context.routeWebSocket(/.*/, websocket => websocket.close());
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { get: () => true });
        const denied = () => { throw new Error("Capability unavailable in public research reader"); };
        for (const key of ["WebSocket", "WebTransport", "RTCPeerConnection", "webkitRTCPeerConnection", "Worker", "SharedWorker"]) Object.defineProperty(window, key, { configurable: false, writable: false, value: denied });
        window.open = () => null;
      });
      await context.route("**/*", async route => {
        const request = route.request();
        try {
          if (request.method() !== "GET" || !["document", "script", "stylesheet", "xhr", "fetch"].includes(request.resourceType())) { metrics.blockedRequests++; await route.abort("blockedbyclient"); return; }
          if (request.resourceType() === "document" && request.frame().parentFrame()) { metrics.blockedRequests++; await route.abort("blockedbyclient"); return; }
          const resource = await perform(request.url());
          const type = resource.contentType || "text/plain";
          if (/application\/pdf|application\/octet-stream|image\/|audio\/|video\//i.test(type)) throw new Error("Ressource non nécessaire au rendu.");
          // Never replay cookies, authorization, redirects, or headers supplied by the site.
          await route.fulfill({ status: resource.status, contentType: type, body: resource.body, headers: { "cache-control": "no-store", "access-control-allow-origin": resource.headers["access-control-allow-origin"] ?? "*", "x-content-type-options": "nosniff", ...(resource.headers["content-security-policy"] ? { "content-security-policy": resource.headers["content-security-policy"] } : {}) } });
        } catch { metrics.blockedRequests++; await route.abort("blockedbyclient").catch(() => {}); }
      });
      return context;
    })().catch(async error => { await browser?.close().catch(() => {}); browser = null; browserPending = null; throw error; });
    return browserPending;
  }

  async function render(raw: string): Promise<{ html: string; url: string }> {
    const context = await browserContext();
    const page = await context.newPage();
    page.on("dialog", dialog => void dialog.dismiss());
    const timer = setTimeout(() => void page.close().catch(() => {}), Math.min(15_000, Math.max(1000, deadline - Date.now())));
    try {
      await page.goto(raw, { waitUntil: "domcontentloaded", timeout: 12_000 });
      await page.evaluate(() => new Promise<void>(resolve => {
        let stable: ReturnType<typeof setTimeout>;
        const finish = () => { clearTimeout(stable); observer.disconnect(); resolve(); };
        const observer = new MutationObserver(() => { clearTimeout(stable); stable = setTimeout(finish, 500); });
        observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
        stable = setTimeout(finish, 700); setTimeout(finish, 2500);
      }));
      const html = await page.evaluate(() => document.documentElement.outerHTML.slice(0, 1_500_000));
      const url = publicWebsiteUrl(page.url()).href;
      metrics.renderedPages++;
      return { html, url };
    } finally { clearTimeout(timer); await page.close().catch(() => {}); }
  }

  async function read(raw: string, readOptions: { render?: "auto" | "always" | "never" } = {}): Promise<ReadDocument> {
    const response = await perform(raw, false, /\.pdf(?:$|\?)/i.test(raw) ? 8_000_000 : 1_500_000);
    const body = response.body;
    if (/application\/pdf/i.test(response.contentType) || body.subarray(0, 5).toString("ascii") === "%PDF-") {
      if (response.status !== 200) return { url: response.url, status: response.status, html: "", text: "", kind: "pdf", links: [], warnings: [`PDF inaccessible (HTTP ${response.status}).`] };
      const pdf = await extractPdfDocument(body); metrics.pdfDocuments++;
      return { url: response.url, status: response.status, html: `<html><body><pre>${escapeHtml(pdf.text)}</pre></body></html>`, text: pdf.text, kind: "pdf", links: [], warnings: pdf.warnings, pageCount: pdf.pageCount, pages: pdf.pages };
    }
    if (response.contentType && !/text\/|application\/(?:ld\+)?json|xml|xhtml/i.test(response.contentType)) throw new Error("Cette ressource n’est pas une page web ou un PDF lisible.");
    let html = decodePublicText(response), url = response.url, text = plainText(html);
    let kind: ReadDocument["kind"] = /text\/plain|application\/json/i.test(response.contentType) ? "text" : "html";
    const warnings: string[] = [];
    const mode = readOptions.render ?? "auto";
    if (response.status === 200 && mode !== "never" && options.renderJavascript !== false && kind === "html" && (mode === "always" || needsRendering(html, text))) {
      try { const rendered = await render(url); html = rendered.html; url = rendered.url; text = plainText(html); kind = "rendered"; }
      catch (error) { const warning = error instanceof Error ? error.message : "Le rendu JavaScript n’a pas abouti."; warnings.push(warning); metrics.warnings.push(warning); }
    }
    return { url, status: response.status, html, text, kind, links: extractDocumentLinks(html, url), warnings };
  }

  async function discoverSitemapUrls(raw: string, settings: { query?: string; limit?: number } = {}): Promise<string[]> {
    const origin = publicWebsiteUrl(raw);
    const policy = await policyFor(origin);
    if (!policy.allowed) return [];
    const queue = [...policy.sitemaps, new URL("/sitemap.xml", origin).href];
    const visited = new Set<string>(), found = new Set<string>();
    const parser = new XMLParser({ ignoreAttributes: true, processEntities: false, parseTagValue: false, removeNSPrefix: true });
    const asList = (value: unknown) => Array.isArray(value) ? value : value ? [value] : [];
    while (queue.length && visited.size < 5 && found.size < 400 && Date.now() < deadline && metrics.requests < maximum) {
      const value = queue.shift()!;
      try {
        const url = publicWebsiteUrl(new URL(value, origin).href); if (visited.has(url.href)) continue; visited.add(url.href);
        const response = await perform(url.href);
        if (response.status !== 200) continue;
        const sitemapBody = response.body[0] === 0x1f && response.body[1] === 0x8b ? gunzipSync(response.body, { maxOutputLength: 1_500_000 }) : response.body;
        const xml = decodePublicText({ ...response, body: sitemapBody }); if (/<!DOCTYPE|<!ENTITY/i.test(xml)) continue;
        const data = parser.parse(xml); metrics.sitemapDocuments++;
        for (const node of asList(data.sitemapindex?.sitemap)) {
          if (!node || typeof node !== "object" || typeof node.loc !== "string") continue;
          const nested = publicWebsiteUrl(node.loc);
          if (hostKey(nested.href) === hostKey(response.url)) queue.push(nested.href);
        }
        for (const node of asList(data.urlset?.url)) {
          if (!node || typeof node !== "object" || typeof node.loc !== "string") continue;
          const page = publicWebsiteUrl(node.loc);
          if (hostKey(page.href) === hostKey(origin.href) && robotsAllows(policy.text, page.pathname + page.search)) found.add(page.href);
        }
      } catch (error) { metrics.warnings.push(`Sitemap ignoré : ${error instanceof Error ? error.message : "lecture impossible"}`); }
    }
    const words = (settings.query ?? "contact equipe direction activité finance rapport implantation").toLowerCase().split(/\s+/).filter(word => word.length > 2);
    const decoded = (url: string) => { try { return decodeURIComponent(url).toLowerCase(); } catch { return url.toLowerCase(); } };
    const score = (url: string) => words.reduce((total, word) => total + Number(decoded(url).includes(word)), 0) + Number(/contact|equipe|team|legal|mentions|\.pdf(?:$|\?)/i.test(url));
    return [...found].sort((a, b) => score(b) - score(a) || a.localeCompare(b)).slice(0, Math.max(1, Math.min(settings.limit ?? 40, 100)));
  }
  return {
    read, discoverSitemapUrls,
    metrics: () => ({ ...metrics, rendered: metrics.renderedPages, pdfs: metrics.pdfDocuments, warnings: [...metrics.warnings] }),
    async close() { closed = true; await context?.close().catch(() => {}); await browser?.close().catch(() => {}); context = null; browser = null; }
  };
}
