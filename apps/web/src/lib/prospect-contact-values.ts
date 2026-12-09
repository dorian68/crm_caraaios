export function publishedEmail(raw: string): string | null {
  const value = raw.replace(/^mailto:/i, "").trim();
  if (value.length > 320 || !/^[^\s@,;<>]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(value)) return null;
  const [local, domain] = value.toLowerCase().split("@");
  if (/^(example\.(com|org|net)|exemple\.(fr|com)|company\.com|domaine\.[a-z]+)$/.test(domain)) return null;
  return /^(you|your|prenom\.nom|example|exemple)$/.test(local) ? null : value;
}

// National and international notation for the same number share a key.
// ARCEP's numbering plan assigns these local prefixes to +590.
export function publishedPhone(raw: string): string | null {
  const value = raw.replace(/^tel:/i, "").split(/[?;]/)[0].trim();
  if (!/^\+?[\d\s().-]+$/.test(value)) return null;
  const compact = value.replace(/\(0\)/g, "").replace(/[\s().-]/g, "").replace(/^00/, "+");
  if (/^\+(?:33|590|594|596|262)0\d{9}$/.test(compact)) return compact.replace(/^(\+(?:33|590|594|596|262))0/, "$1");
  if (/^\+[1-9]\d{8,14}$/.test(compact)) return compact;
  if (/^0(?:(?:59[01]|69[01])\d|5987|9475|976[018])\d{5}$/.test(compact)) return "+590" + compact.slice(1);
  return /^0[1-9]\d{8}$/.test(compact) ? compact : null;
}

export function publishedPhoneKey(value: string) {
  return (publishedPhone(value) ?? value.replace(/\D/g, "")).replace(/^\+33([1-9]\d{8})$/, "0$1");
}

const frenchPhone = /(?<!\d)(?:(?:\+|00)[\s().-]*33[\s().-]*(?:\(0\)[\s().-]*)?[1-9](?:[\s().-]*\d{2}){4}|(?:\+|00)[\s().-]*(?:590|594|596|262)[\s().-]*(?:\(0\)[\s().-]*)?\d{3}(?:[\s().-]*\d{2}){3}|0[1-9](?:[\s().-]*\d{2}){4})(?!\d)/g;

export function findPublishedFrenchPhones(line: string) {
  return [...line.matchAll(frenchPhone)].filter(match => {
    const before = line.slice(Math.max(0, match.index - 25), match.index);
    return !/\b(?:fax|télécopie|siren|siret|tva|rcs)\s*(?:n[°ºo]\s*)?[:.°-]?\s*$/i.test(before);
  });
}
