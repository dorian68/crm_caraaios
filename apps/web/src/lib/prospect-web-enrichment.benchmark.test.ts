import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyContactPurpose, assessCompanyIdentity, extractTextPeople } from "./prospect-web-relevance";
import { corpusPolicy, identityCorpus, peopleCorpus, purposeCorpus } from "./fixtures/web-enrichment/corpus";

const observed = { purposes: [] as Array<{ id: string; expected: boolean; recommended: boolean; expectedPurpose?: string; purpose: string }>, identities: [] as Array<{ id: string; expectedMatch: boolean; matched: boolean; expectedConflict?: boolean; conflict: boolean }>, people: [] as Array<{ id: string; expected: string[]; actual: string[] }> };
const key = (value: string) => value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
const ratio = (n: number, d: number) => d ? Number((n / d).toFixed(4)) : null;

describe("authored enrichment relevance benchmark — no public network", () => {
  it.each(purposeCorpus)("$id: separates a published coordinate from a useful business contact", fixture => {
    const result = classifyContactPurpose(fixture.candidate);
    observed.purposes.push({ id: fixture.id, expected: fixture.expected.recommended, recommended: result.recommended, expectedPurpose: fixture.expected.purpose, purpose: result.purpose });
    expect(result.recommended, `${fixture.id}: ${result.reason}`).toBe(fixture.expected.recommended);
    if (fixture.expected.purpose) expect(result.purpose).toBe(fixture.expected.purpose);
  });

  it.each(identityCorpus)("$id: keeps the company identity separate from homonyms and related entities", fixture => {
    const result = assessCompanyIdentity(fixture.text, fixture.company);
    observed.identities.push({ id: fixture.id, expectedMatch: fixture.expected.matched, matched: result.matched, expectedConflict: fixture.expected.conflict, conflict: result.conflict });
    expect(result.matched, result.reason).toBe(fixture.expected.matched);
    if (fixture.expected.conflict !== undefined) expect(result.conflict, result.reason).toBe(fixture.expected.conflict);
  });

  it.each(peopleCorpus)("$id: extracts only people supported by the employer page", fixture => {
    const result = extractTextPeople(fixture.html, "https://boreal.example/equipe", fixture.companyNames, "2026-11-02T12:00:00Z");
    const actual = result.filter(candidate => candidate.field === "contact").map(candidate => candidate.person?.name || candidate.value);
    observed.people.push({ id: fixture.id, expected: fixture.expected.map(person => person.name), actual });
    expect(new Set(actual.map(key))).toEqual(new Set(fixture.expected.map(person => key(person.name))));
    for (const forbidden of fixture.forbidden) expect(actual.map(key)).not.toContain(key(forbidden));
    for (const candidate of result) {
      expect(candidate.sourceUrl).toBe("https://boreal.example/equipe");
      expect(candidate.excerpt.trim().length).toBeGreaterThan(0);
    }
  });
});

afterAll(() => {
  const tp = observed.purposes.filter(row => row.expected && row.recommended).length;
  const fp = observed.purposes.filter(row => !row.expected && row.recommended).length;
  const fn = observed.purposes.filter(row => row.expected && !row.recommended).length;
  const labels = observed.purposes.filter(row => row.expectedPurpose !== undefined);
  let peopleTp = 0, peopleFp = 0, peopleFn = 0;
  for (const row of observed.people) {
    const expected = new Set(row.expected.map(key)), actual = new Set(row.actual.map(key));
    peopleTp += [...actual].filter(name => expected.has(name)).length;
    peopleFp += [...actual].filter(name => !expected.has(name)).length;
    peopleFn += [...expected].filter(name => !actual.has(name)).length;
  }
  const output = resolve(process.cwd(), "outputs/web-enrichment-adaptive");
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, "authored-corpus-metrics.json"), JSON.stringify({
    recordedAt: new Date().toISOString(), corpus: corpusPolicy,
    caveat: "These scores describe authored synthetic fixtures only, not recall over the public web or the freshness of real employee records.",
    relevance: { truePositives: tp, falsePositives: fp, falseNegatives: fn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn), labelledPurposeAccuracy: ratio(labels.filter(row => row.purpose === row.expectedPurpose).length, labels.length) },
    identity: { correct: observed.identities.filter(row => row.expectedMatch === row.matched && (row.expectedConflict === undefined || row.expectedConflict === row.conflict)).length, total: observed.identities.length, wrongCompanyAcceptances: observed.identities.filter(row => !row.expectedMatch && row.matched).length },
    people: { truePositives: peopleTp, falsePositives: peopleFp, falseNegatives: peopleFn, precision: ratio(peopleTp, peopleTp + peopleFp), recall: ratio(peopleTp, peopleTp + peopleFn) },
    cases: observed
  }, null, 2));
});
