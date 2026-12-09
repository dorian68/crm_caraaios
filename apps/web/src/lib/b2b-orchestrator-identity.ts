import "server-only";
import type {
  ApolloSource,
  CompanyInput,
  Research,
} from "./b2b-orchestrator-contract";
import type {
  ProspectContact,
  TrackedProspect,
} from "./prospect-factory-crm-contract";
import {
  getProspectByWarehouseId,
  getProspectByFrenchIdentity,
  listProspects,
} from "./prospect-factory-crm-db";

export const companyNameKey = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
export function companyHost(value: string | null | undefined) {
  try {
    return new URL(value!).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}
/** Public LinkedIn company pages share a host but represent different accounts. */
export function companySiteKey(value: string | null | undefined) {
  try {
    const u = new URL(value!);
    if (/(^|\.)linkedin\.com$/.test(u.hostname)) {
      const slug = u.pathname.match(/^\/company\/([^/]+)/i)?.[1];
      return slug
        ? `linkedin.com/company/${decodeURIComponent(slug).toLowerCase()}`
        : "";
    }
    return companyHost(value);
  } catch {
    return "";
  }
}
export function professionalIdentity(value: string | null | undefined) {
  if (!value) return "";
  try {
    const u = new URL(value),
      path = decodeURIComponent(u.pathname).replace(/\/$/, "");
    if (!/(^|\.)linkedin\.com$/.test(u.hostname) || !path.startsWith("/in/"))
      return "";
    return (
      "linkedin.com" + (path.startsWith("/in/ACw") ? path : path.toLowerCase())
    );
  } catch {
    return "";
  }
}
export function sourceCompanyWarehouse(source: ApolloSource) {
  return `manual:apollo:${new URL(source.companyUrl).hash.match(/organizations\/([a-f0-9]{24})/i)![1].toLowerCase()}`;
}
export function allPipelineAccounts() {
  const accounts: TrackedProspect[] = [];
  for (let offset = 0; ;) {
    const page = listProspects({ limit: 200, offset });
    accounts.push(...page.prospects);
    offset += page.prospects.length;
    if (offset >= page.total || !page.prospects.length) return accounts;
  }
}
export function inputCompanyMatches(
  input: CompanyInput,
  accounts: TrackedProspect[],
) {
  if (input.registrySiren) {
    const match = getProspectByFrenchIdentity(input.registrySiren);
    return match ? [match] : [];
  }
  const exactSource = input.source
    ? getProspectByWarehouseId(sourceCompanyWarehouse(input.source))
    : null;
  if (exactSource) return [exactSource];
  if (!input.companyName) return [];
  const key = companyNameKey(input.companyName);
  return accounts.filter((p) =>
    [p.snapshot.companyName, p.snapshot.commercialName].some(
      (n) => n && companyNameKey(n) === key,
    ),
  );
}
/** Resolve again immediately before a write: another job/user may have created the account meanwhile. */
export function resolvedCompanyMatches(
  input: CompanyInput,
  research: Research,
) {
  if (input.registrySiren) {
    const match = getProspectByFrenchIdentity(input.registrySiren);
    if (match) return { match, conflict: null };
  }
  const accounts = allPipelineAccounts(),
    sourceMatch = input.source
      ? getProspectByWarehouseId(sourceCompanyWarehouse(input.source))
      : null;
  if (sourceMatch) return { match: sourceMatch, conflict: null };
  const names = new Set(
    [input.companyName, research.identity.companyName]
      .filter(Boolean)
      .map((n) => companyNameKey(n!)),
  );
  const host = companySiteKey(research.identity.website);
  const byName = accounts.filter((p) =>
    (!input.sourcingRunId || !p.market.siren || p.market.siren === input.registrySiren) &&
    [p.snapshot.companyName, p.snapshot.commercialName].some(
      (n) => n && names.has(companyNameKey(n)),
    ),
  );
  const compatible = byName.filter(
    (p) =>
      (!input.registrySiren || p.market.siren === input.registrySiren) &&
      (!host ||
      !companySiteKey(p.enrichment.website ?? p.snapshot.website) ||
      companySiteKey(p.enrichment.website ?? p.snapshot.website) === host),
  );
  if (compatible.length === 1) return { match: compatible[0], conflict: null };
  if (compatible.length > 1 || byName.length)
    return {
      match: null,
      conflict:
        "Une fiche au nom correspondant existe déjà ; identité/site à rapprocher avant toute création.",
    };
  const bySite = host
    ? accounts.filter(
        (p) =>
          companySiteKey(p.enrichment.website ?? p.snapshot.website) === host,
      )
    : [];
  if (bySite.length)
    return {
      match: null,
      conflict: `Le site officiel appartient déjà à ${bySite.map((p) => p.snapshot.companyName).join(", ")}. Marque, filiale ou doublon à résoudre.`,
    };
  return { match: null, conflict: null };
}
export function contactByExternalIdentity(
  contacts: ProspectContact[],
  source: { linkedin?: string | null; apolloUrl?: string | null },
) {
  const identity = professionalIdentity(source.linkedin);
  return (
    contacts.find(
      (c) =>
        Boolean(identity && professionalIdentity(c.linkedin) === identity) ||
        Boolean(
          source.apolloUrl &&
          (c.sourceUrl === source.apolloUrl ||
            c.sourceRowOrRecord?.includes(source.apolloUrl)),
        ),
    ) ?? null
  );
}
export function contactNameCandidates(
  contacts: ProspectContact[],
  name: string,
) {
  const prefix = (value: string) =>
    companyNameKey(
      value.replace(/(?:\.{2,}|…|-{2,}|\[masqu[ée]\]).*/iu, "").trim(),
    );
  const key = companyNameKey(name),
    partial = /\.{2,}|…|-{2,}|\[masqu[ée]\]/iu.test(name),
    p = prefix(name);
  return contacts.filter(
    (c) =>
      companyNameKey(c.name) === key ||
      (partial && p.length >= 2 && companyNameKey(c.name).startsWith(p)) ||
      (/\[masqu[ée]\]|\.{2,}|…|-{2,}/iu.test(c.name) &&
        key.startsWith(prefix(c.name))),
  );
}
export function externalContactsElsewhere(
  prospectId: string | null,
  source: ApolloSource,
) {
  return allPipelineAccounts()
    .filter((p) => p.id !== prospectId)
    .flatMap((p) =>
      source.contacts.flatMap((c) => {
        const match = contactByExternalIdentity(p.contacts, c);
        return match
          ? [
              {
                sourceUrl: c.apolloUrl,
                name: c.name,
                companyId: p.id,
                companyName: p.snapshot.companyName,
                contactId: match.id,
              },
            ]
          : [];
      }),
    );
}
