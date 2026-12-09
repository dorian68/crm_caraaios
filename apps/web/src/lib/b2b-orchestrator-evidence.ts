import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { request } from "node:https";
import { convert } from "html-to-text";
import type { EvidencePage, Research } from "./b2b-orchestrator-contract";

export function publicAddress(ip: string) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a !== 0 &&
      a !== 10 &&
      a !== 127 &&
      a < 224 &&
      !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && b === 168) &&
      !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 198 && (b === 18 || b === 19))
    );
  }
  if (isIP(ip) === 6) {
    const s = ip.toLowerCase();
    return (
      !["::", "::1"].includes(s) &&
      !s.startsWith("fc") &&
      !s.startsWith("fd") &&
      !/^fe[89ab]/.test(s) &&
      !s.startsWith("ff") &&
      !s.startsWith("::ffff:") &&
      s.startsWith("2")
    );
  }
  return false;
}
async function publicPage(
  raw: string,
  redirects = 0,
): Promise<{ status: number; text: string }> {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    (url.port && url.port !== "443") ||
    url.username ||
    url.password
  )
    throw new Error("URL publique HTTPS requise.");
  const officialTransportPdf =
    url.hostname === "www2.transports.developpement-durable.gouv.fr" &&
    /^\/registres\/(?:marchandises|commissionnaires|voyageurs)\/(?:96|97|98)\.pdf$/.test(url.pathname);
  const pageNumber = Number(url.hash.match(/^#page=([1-9]\d{0,3})$/)?.[1]) || undefined;
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true }),
    new Promise<never>((_, reject) => {
      dnsTimer = setTimeout(
        () => reject(new Error("Délai DNS dépassé.")),
        15_000,
      );
    }),
  ]).finally(() => clearTimeout(dnsTimer));
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw new Error("Adresse réseau privée ou réservée refusée.");
  const pin = addresses[0];
  const response = await new Promise<{
    status: number;
    location?: string;
    body: Buffer;
  }>((resolve, reject) => {
    const req = request(
      url,
      {
        headers: {
          "User-Agent": "CaraaiosResearch/1.0",
          Accept: officialTransportPdf ? "application/pdf" : "text/html,text/plain,application/json",
          "Accept-Encoding": "identity",
        },
        family: pin.family,
        lookup: (_host, settings, callback) => settings.all ? callback(null, [pin]) : callback(null, pin.address, pin.family),
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        if (
          res.headers["content-encoding"] &&
          res.headers["content-encoding"] !== "identity"
        ) {
          res.destroy();
          reject(new Error("Page compressée non disponible au vérificateur."));
          return;
        }
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > 2_000_000) {
            res.destroy(new Error("Page trop volumineuse."));
            return;
          }
          chunks.push(c);
        });
        res.once("error", reject);
        res.once("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            location: res.headers.location,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    const totalTimer = setTimeout(
      () => req.destroy(new Error("Délai total de lecture dépassé.")),
      15_000,
    );
    req.once("close", () => clearTimeout(totalTimer));
    req.setTimeout(15_000, () =>
      req.destroy(new Error("Délai de lecture de la source dépassé.")),
    );
    req.once("error", reject);
    req.end();
  });
  if (response.status >= 300 && response.status < 400 && response.location) {
    if (redirects >= 4) throw new Error("Trop de redirections.");
    return publicPage(new URL(response.location, url).href, redirects + 1);
  }
  if (response.status === 200 && officialTransportPdf) {
    const { extractPdfDocument } = await import("./prospect-web-reader");
    const pdf = await extractPdfDocument(response.body, pageNumber);
    return { status: response.status, text: pdf.text };
  }
  return {
    status: response.status,
    text: convert(response.body.toString("utf8"), {
      wordwrap: false,
      selectors: [
        { selector: "script", format: "skip" },
        { selector: "style", format: "skip" },
      ],
    }).slice(0, 120000),
  };
}
const normalized = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
export async function verifyEvidence(
  sources: Research["sources"],
): Promise<EvidencePage[]> {
  const results: EvidencePage[] = [];
  // Bounded parallelism; no credentials or cookies on public-source requests.
  for (let offset = 0; offset < sources.length; offset += 3) {
    results.push(
      ...(await Promise.all(
        sources.slice(offset, offset + 3).map(async (s) => {
          try {
            const p = await publicPage(s.url);
            return {
              id: s.id,
              url: s.url,
              checkedAt: new Date().toISOString(),
              status: p.status,
              quoteFound:
                p.status === 200 &&
                normalized(p.text).includes(normalized(s.quote)),
              text: p.text.slice(0, 18000),
              error: null,
            };
          } catch (e) {
            return {
              id: s.id,
              url: s.url,
              checkedAt: new Date().toISOString(),
              status: null,
              quoteFound: false,
              text: "",
              error: e instanceof Error ? e.message : "Source inaccessible",
            };
          }
        }),
      )),
    );
  }
  return results;
}
