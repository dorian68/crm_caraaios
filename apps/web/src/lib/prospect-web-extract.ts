import { createHash } from "node:crypto";
import { convert } from "html-to-text";
import sanitizeHtml from "sanitize-html";
import type { WebEnrichmentCandidate, WebEnrichmentPerson } from "./prospect-web-enrichment-contract";
import { findPublishedFrenchPhones, publishedEmail, publishedPhone, publishedPhoneKey } from "./prospect-contact-values";
const hash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 32);
const normalize = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const websiteHost = (raw: string) => new URL(raw).hostname.toLowerCase().replace(/^www\./, "");
export function extractPublicContacts(html: string, pageUrl: string, confidence: "identity" | "domain", collectedAt = new Date().toISOString(), companyNames: string[] = [], contactsOnly = false): { candidates: WebEnrichmentCandidate[]; links: string[]; text: string } {
  const links: string[] = [], anchors: Array<{ href: string; text: string }> = [];
  let anchor: { href: string; text: string } | null = null;
  sanitizeHtml(html, { allowedTags: [], allowedAttributes: {}, onOpenTag: (name, attrs) => { if (name === "a" && attrs.href) anchor = { href: attrs.href, text: "" }; }, textFilter: value => { if (anchor) anchor.text += ` ${value}`; return value; }, onCloseTag: name => { if (name === "a" && anchor) { anchors.push(anchor); anchor = null; } } });
  const visible = convert(html, { wordwrap: false, selectors: [{ selector: "script", format: "skip" }, { selector: "style", format: "skip" }, { selector: "a", options: { ignoreHref: true } }] }).slice(0, 100_000);
  const text = visible.replace(/\s+/g, " ");
  const candidates: WebEnrichmentCandidate[] = [];
  const seen = new Map<string, WebEnrichmentCandidate>();
  const add = (field: WebEnrichmentCandidate["field"], value: string, excerpt: string, person?: WebEnrichmentPerson) => {
    value = value.trim();
    const key = `${field}:${contactsOnly && field === "phone" ? publishedPhoneKey(value) : value.toLowerCase()}`;
    const previous = seen.get(key);
    if (previous && contactsOnly && person && !previous.person) {
      previous.person = person;
      previous.excerpt = excerpt.slice(0, 400);
    }
    if (!value || previous || (contactsOnly && field === "address") || candidates.length >= (contactsOnly ? 80 : 40)) return;
    const candidate = { id: hash(`${field}|${value}|${pageUrl}`), field, value, label: field === "contact" && person?.title ? `${value} · ${person.title}` : value, sourceUrl: pageUrl, excerpt: excerpt.slice(0, 400), collectedAt, confidence, ...(person ? { person } : {}) };
    seen.set(key, candidate);
    candidates.push(candidate);
  };
  const evidenceText = contactsOnly ? visible : text;
  const lowerEvidenceText = evidenceText.toLowerCase();
  const snippet = (value: string) => {
    const offset = lowerEvidenceText.indexOf(value.toLowerCase());
    if (offset < 0) return `Coordonnée publiée · ${value}`;
    const lineEnd = evidenceText.indexOf("\n", offset + value.length);
    return evidenceText.slice(
      Math.max(evidenceText.lastIndexOf("\n", offset - 1) + 1, offset - 70),
      Math.min(lineEnd === -1 ? evidenceText.length : lineEnd, offset + value.length + 110)
    ).trim();
  };
  const email = (raw: string, linkText?: string, person?: WebEnrichmentPerson) => {
    const value = publishedEmail(raw.split("?")[0]);
    if (!value) return;
    const excerpt = linkText?.trim() ? `${convert(linkText, { wordwrap: false }).trim()} · ${snippet(value)}` : snippet(value);
    const vendor = contactsOnly ? /site (?:realise|concu)|conception (?:du site|web)|webdesign|agence web|powered by/ : /realis|conception|webdesign|agence web|powered by/;
    if (vendor.test(normalize(excerpt))) return;
    add("email", value, excerpt, person);
  };
  const phone = (raw: string, label?: string, person?: WebEnrichmentPerson) => {
    const original = raw.replace(/^tel:/i, "").split("?")[0].trim();
    if (contactsOnly && /\b(?:fax|telecopie)\b/.test(normalize(label || ""))) return;
    const value = contactsOnly ? publishedPhone(original) : original;
    if (!value || !/^\d{9,15}$/.test(value.replace(/\D/g, ""))) return;
    add("phone", value, label?.trim() ? `${label.trim()} · ${snippet(original)}` : snippet(original), person);
  };
  for (const { href, text: linkText } of anchors) {
    if (/^mailto:/i.test(href)) { try { decodeURIComponent(href.split("?")[0]).replace(/^mailto:/i, "").split(/[,;]/).forEach(value => email(value, linkText)); } catch { /* Ignore malformed encoding. */ } }
    else if (/^tel:/i.test(href)) { try { phone(decodeURIComponent(href), linkText); } catch { /* Ignore malformed encoding. */ } }
    else { try { const url = new URL(href, pageUrl); if (websiteHost(url.href) === websiteHost(pageUrl) && /contact|coordonn|mentions|legal|equipe|team|about|qui sommes|a propos|direction|agences?/i.test(normalize(`${url.pathname} ${contactsOnly ? linkText : ""}`))) { url.hash = ""; links.push(url.href); } } catch { /* Ignore malformed page links. */ } }
  }
  for (const value of text.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []) email(value);
  if (contactsOnly) {
    for (const line of visible.split(/\r?\n/)) for (const match of findPublishedFrenchPhones(line)) phone(match[0]);
  } else {
    for (const match of text.matchAll(/(?:t[eé]l(?:[eé]phone)?|phone|standard|mobile)\s*[:.]?\s*((?:\+\d{1,3}[\s().-]*)?(?:\d[\s().-]*){9,14})/gi)) phone(match[1]);
  }
  const strings = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((part): part is string => typeof part === "string");
  const matchesCompany = (value: unknown) => typeof value === "string" && companyNames.some(name => (contactsOnly || normalize(name).length >= 6) && normalize(value) === normalize(name));
  function jsonObject(value: unknown, depth = 0, linkedToCompany = false) {
    if (depth > 8 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) { value.slice(0, 80).forEach(v => jsonObject(v, depth + 1, linkedToCompany)); return; }
    const o = value as Record<string, unknown>, type = Array.isArray(o["@type"]) ? o["@type"] : [o["@type"]];
    const organization = type.some(t => typeof t === "string" && /Organization|Corporation|LocalBusiness|Restaurant|Store/.test(t));
    const companyOrganization = contactsOnly && organization && matchesCompany(o.name);
    if (contactsOnly && organization && typeof o.name === "string" && companyNames.length && !companyOrganization) return;
    const employers = [o.worksFor, o.affiliation].flatMap(v => Array.isArray(v) ? v : [v]).filter(v => v && typeof v === "object") as Array<Record<string, unknown>>;
    const person = type.includes("Person");
    if (person && (linkedToCompany || employers.some(e => matchesCompany(e.name))) && typeof o.name === "string" && o.name.trim().split(/\s+/).length >= 2 && o.name.length < 180) {
      const p: WebEnrichmentPerson = { name: o.name.trim() };
      if (typeof o.jobTitle === "string") p.title = o.jobTitle.slice(0, 180);
      const emails = strings(o.email).map(publishedEmail).filter((v): v is string => Boolean(v));
      const phones = strings(o.telephone).map(publishedPhone).filter((v): v is string => Boolean(v));
      if (emails.length) p.email = emails[0];
      if (phones.length) p.phone = phones[0];
      const sameAs = Array.isArray(o.sameAs) ? o.sameAs : [o.sameAs];
      const linkedin = sameAs.find(s => typeof s === "string" && /^https:\/\/(www\.)?linkedin\.com\/in\//.test(s)); if (typeof linkedin === "string") p.linkedin = linkedin;
      add("contact", p.name, `Personne publiée dans les données structurées du site : ${p.name}${p.title ? `, ${p.title}` : ""}.`, p);
      if (contactsOnly) {
        const label = [p.name, p.title].filter(Boolean).join(" · ");
        emails.forEach(value => email(value, label, p));
        phones.forEach(value => phone(value, label, p));
      }
    } else if (!person) {
      const label = contactsOnly ? strings(o.contactType).join(" · ") : "";
      strings(o.email).forEach(value => email(value, label));
      strings(o.telephone).forEach(value => phone(value, label));
      if (o.address && typeof o.address === "object") { const a = o.address as Record<string, unknown>; const address = [a.streetAddress, a.postalCode, a.addressLocality, a.addressCountry].filter(v => typeof v === "string").join(", "); if (address.length > 8) add("address", address.slice(0, 1000), address); }
    }
    if (contactsOnly && person) return;
    for (const [key, child] of Object.entries(o)) {
      if (typeof child === "object") jsonObject(child, depth + 1, companyOrganization && ["employee", "founder", "member"].includes(key));
    }
  }
  for (const script of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) { try { jsonObject(JSON.parse(script[1])); } catch { /* Invalid JSON-LD is not evidence. */ } }
  return { candidates, links: [...new Set(links)].slice(0, contactsOnly ? 20 : 5), text };
}
