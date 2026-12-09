import "server-only";

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Readable } from "node:stream";
import { isPublicNetworkAddress } from "./guad-employment-security";
import { publicAddress } from "./b2b-orchestrator-evidence";

export class WebEnrichmentError extends Error {
  constructor(message: string, public status = 422) { super(message); this.name = "WebEnrichmentError"; }
}
export type PublicResource = { url: string; status: number; contentType: string; body: Buffer; headers: Record<string, string> };
export type PublicResourceOptions = {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  beforeRequest?: (url: URL, redirectIndex: number) => Promise<void>;
};

export function decodePublicText(resource: PublicResource): string {
  const prefix = resource.body.subarray(0, 2048).toString("ascii");
  const charset = resource.contentType.match(/charset\s*=\s*["']?([a-z0-9_-]+)/i)?.[1]
    ?? prefix.match(/<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)/i)?.[1]
    ?? prefix.match(/<\?xml[^>]+encoding\s*=\s*["']([a-z0-9_-]+)/i)?.[1] ?? "utf-8";
  try { return new TextDecoder(charset).decode(resource.body); } catch { return resource.body.toString("utf8"); }
}

export function publicWebsiteUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new WebEnrichmentError("L’adresse du site est invalide."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || (url.port && !["80", "443"].includes(url.port))) throw new WebEnrichmentError("Indiquez un site public HTTP ou HTTPS sans identifiant ni port personnalisé.");
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || !host.includes(".") || /(^|\.)(facebook\.com|instagram\.com|linkedin\.com|google\.[a-z.]+|bing\.com)$/i.test(host)) throw new WebEnrichmentError("Cette destination n’est pas une page publique exploitable par l’enrichissement.");
  if (isIP(host) && (!isPublicNetworkAddress(host) || !publicAddress(host))) throw new WebEnrichmentError("La destination réseau est privée ou réservée.");
  url.hash = "";
  return url;
}

/** DNS resolution is checked for every redirect, and the socket uses only the checked address. */
export async function fetchPublicResource(raw: string, options: PublicResourceOptions = {}): Promise<PublicResource> {
  const maxBytes = Math.max(1024, Math.min(options.maxBytes ?? 1_500_000, 8_000_000));
  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? 7000, 20_000));
  const maxRedirects = Math.max(0, Math.min(options.maxRedirects ?? 3, 5));
  async function load(value: string, hop: number): Promise<PublicResource> {
    const url = publicWebsiteUrl(value);
    await options.beforeRequest?.(url, hop);
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const addresses = await Promise.race([
      lookup(url.hostname, { all: true }),
      new Promise<never>((_, reject) => { dnsTimer = setTimeout(() => reject(new Error("Résolution du site trop lente.")), Math.min(timeoutMs, 5000)); })
    ]).finally(() => clearTimeout(dnsTimer));
    if (!addresses.length || addresses.some(address => !isPublicNetworkAddress(address.address) || !publicAddress(address.address))) throw new WebEnrichmentError("La destination réseau est privée ou réservée.");
    const pin = addresses[0];
    const result = await new Promise<PublicResource>((resolve, reject) => {
      const requester = url.protocol === "https:" ? httpsRequest : httpRequest;
      let settled = false;
      const done = (error?: Error, resource?: PublicResource) => { if (settled) return; settled = true; clearTimeout(timer); if (error) reject(error); else resolve(resource!); };
      const req = requester(url, {
        family: pin.family,
        lookup: (_host, settings, callback) => settings.all ? callback(null, [pin]) : callback(null, pin.address, pin.family),
        headers: { "User-Agent": "CaraaiosContactResearch/2.0", Accept: "text/html,application/pdf,application/xml,text/plain,application/json,*/*;q=0.2", "Accept-Encoding": "gzip, deflate, br" }
      }, response => {
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(response.headers)) if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && headers.location) { response.resume(); done(undefined, { url: url.href, status, contentType: headers["content-type"] ?? "", body: Buffer.alloc(0), headers }); return; }
        const encoding = (headers["content-encoding"] ?? "identity").toLowerCase();
        const decoder = encoding === "gzip" ? createGunzip() : encoding === "deflate" ? createInflate() : encoding === "br" ? createBrotliDecompress() : null;
        if (encoding !== "identity" && !decoder) { response.destroy(); done(new Error("Compression du site non prise en charge.")); return; }
        let compressedBytes = 0;
        response.on("data", (chunk: Buffer) => { compressedBytes += chunk.length; if (compressedBytes > maxBytes) { response.destroy(); decoder?.destroy(); done(new Error("Ressource trop volumineuse.")); } });
        const stream: Readable = decoder ? response.pipe(decoder) : response;
        let bytes = 0; const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > maxBytes) { stream.destroy(); response.destroy(); done(new Error("Ressource décompressée trop volumineuse.")); } else chunks.push(Buffer.from(chunk)); });
        stream.once("end", () => done(undefined, { url: url.href, status, contentType: headers["content-type"] ?? "", body: Buffer.concat(chunks), headers }));
        stream.once("error", error => done(error)); response.once("error", error => done(error)); response.once("aborted", () => done(new Error("Lecture interrompue par le site.")));
      });
      const timer = setTimeout(() => { req.destroy(); done(new Error("Le site ne répond pas dans le délai de lecture.")); }, timeoutMs);
      req.once("error", error => done(error));
      req.end();
    });
    if (result.status >= 300 && result.status < 400 && result.headers.location) {
      if (hop >= maxRedirects) throw new Error("Le site redirige trop de fois.");
      return load(new URL(result.headers.location, url).href, hop + 1);
    }
    return result;
  }
  return load(raw, 0);
}

/** Compatibility wrapper retained for callers that only need public HTML. */
export async function fetchPublicWebPage(raw: string, redirects = 0) {
  const resource = await fetchPublicResource(raw, { maxRedirects: Math.max(0, 3 - redirects) });
  if (resource.contentType && !/text\/|application\/(?:ld\+)?json|xml/i.test(resource.contentType)) throw new Error("Ce lien ne contient pas une page web lisible.");
  return { url: resource.url, status: resource.status, html: decodePublicText(resource) };
}

export function robotsAllows(text: string, path: string) {
  const groups: Array<{ agents: string[]; rules: Array<{ allow: boolean; value: string }> }> = [];
  let group = { agents: [] as string[], rules: [] as Array<{ allow: boolean; value: string }> };
  for (const raw of text.split(/\r?\n/)) {
    const match = raw.split("#")[0].trim().match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    const key = match[1].toLowerCase(), value = match[2].trim();
    if (key === "user-agent") { if (group.rules.length) { groups.push(group); group = { agents: [], rules: [] }; } group.agents.push(value.toLowerCase()); }
    else if ((key === "allow" || key === "disallow") && value && group.agents.length) group.rules.push({ allow: key === "allow", value });
  }
  groups.push(group);
  const exact = groups.filter(item => item.agents.some(agent => agent !== "*" && "caraaioscontactresearch".includes(agent)));
  const relevant = exact.length ? exact : groups.filter(item => item.agents.includes("*"));
  const rules = relevant.flatMap(item => item.rules).filter(rule => {
    const pattern = "^" + rule.value.split("*").map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*").replace(/\\\$$/, "$");
    return new RegExp(pattern).test(path);
  }).sort((a, b) => b.value.length - a.value.length || Number(b.allow) - Number(a.allow));
  return rules[0]?.allow ?? true;
}
