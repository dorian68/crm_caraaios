import type { CvDocument, CvDocumentSection } from "@/lib/guad-employment-contracts";

export const CV_LAYOUT_RULE_VERSION = "cv-layout-v1";

export type CvLayoutPage = {
  index: number;
  sectionIds: string[];
  estimatedHeight: number;
  utilization: number;
};

export type CvLayoutPlan = {
  ruleVersion: typeof CV_LAYOUT_RULE_VERSION;
  pageCount: number;
  pages: CvLayoutPage[];
  overflow: boolean;
  underfilled: boolean;
  orphanHeading: boolean;
  minimumFontSizePt: number;
  warnings: string[];
};

function normalizedPlacement(section: CvDocumentSection) {
  if (section.placement) return section.placement;
  return ["skills", "tools", "languages"].includes(section.type) ? "sidebar" : "main";
}

function charactersPerLine(document: CvDocument, section: CvDocumentSection) {
  if (document.page.theme === "professional") return normalizedPlacement(section) === "sidebar" ? 30 : 66;
  if (document.page.theme === "minimal") return normalizedPlacement(section) === "sidebar" ? 27 : 63;
  if (document.page.theme === "timeline") return 58;
  return document.page.density === "compact" ? 90 : 80;
}

export function estimateCvSectionHeight(document: CvDocument, section: CvDocumentSection) {
  const scale = document.page.fontScale;
  const chars = charactersPerLine(document, section);
  const heading = section.type === "experience" ? 34 : 29;
  const metadata = section.subtitle || section.date ? 22 : 0;
  const lines = section.lines.reduce((height, line) => {
    const wrappedLines = Math.max(1, Math.ceil(line.text.length / chars));
    return height + wrappedLines * (document.page.density === "compact" ? 16 : 18) + 5;
  }, 0);
  return Math.ceil((heading + metadata + lines + 12) * scale);
}

function pageBudget(document: CvDocument) {
  const compactBonus = document.page.density === "compact" ? 52 : 0;
  const themeAdjustment = document.page.theme === "timeline" ? -25 : ["professional", "minimal"].includes(document.page.theme) ? -10 : 0;
  return Math.floor((735 + compactBonus + themeAdjustment) / document.page.fontScale);
}

export function planCvLayout(document: CvDocument): CvLayoutPlan {
  const sections = [...document.sections].filter((section) => section.included).sort((left, right) => left.order - right.order);
  const budget = pageBudget(document);
  const pages: CvLayoutPage[] = [];
  const sectionHeights = new Map<string, number>();
  let currentIds: string[] = [];
  let currentHeight = 0;
  let oversizedSection = false;

  const flush = () => {
    if (!currentIds.length) return;
    pages.push({ index: pages.length + 1, sectionIds: currentIds, estimatedHeight: currentHeight, utilization: Math.min(1, currentHeight / budget) });
    currentIds = [];
    currentHeight = 0;
  };

  for (const section of sections) {
    const height = estimateCvSectionHeight(document, section);
    sectionHeights.set(section.id, height);
    if (height > budget) oversizedSection = true;
    if (currentIds.length && currentHeight + height > budget) flush();
    currentIds.push(section.id);
    currentHeight += height;
  }
  flush();

  if (!oversizedSection && pages.length === 2 && sections.length > 1) {
    const candidates = sections.slice(1).map((_, splitIndex) => {
      const boundary = splitIndex + 1;
      const first = sections.slice(0, boundary);
      const second = sections.slice(boundary);
      const firstHeight = first.reduce((total, section) => total + (sectionHeights.get(section.id) ?? 0), 0);
      const secondHeight = second.reduce((total, section) => total + (sectionHeights.get(section.id) ?? 0), 0);
      return { first, second, firstHeight, secondHeight, imbalance: Math.abs(firstHeight - secondHeight) };
    }).filter((candidate) => candidate.firstHeight <= budget && candidate.secondHeight <= budget);
    const balanced = candidates.sort((left, right) => left.imbalance - right.imbalance)[0];
    if (balanced) {
      pages.splice(0, pages.length,
        { index: 1, sectionIds: balanced.first.map((section) => section.id), estimatedHeight: balanced.firstHeight, utilization: balanced.firstHeight / budget },
        { index: 2, sectionIds: balanced.second.map((section) => section.id), estimatedHeight: balanced.secondHeight, utilization: balanced.secondHeight / budget }
      );
    }
  }

  const pageCount = Math.max(1, pages.length);
  const firstUtilization = pages[0]?.utilization ?? 0;
  const overflow = oversizedSection || pageCount > 2;
  const underfilled = pageCount === 1 && firstUtilization < 0.48;
  const minimumFontSizePt = Math.round(10 * document.page.fontScale * 10) / 10;
  const warnings = [
    ...(oversizedSection ? ["Une section est trop haute pour tenir sur une page sans coupure."] : []),
    ...(pageCount > 2 ? ["Le document dépasse la limite de deux pages."] : []),
    ...(underfilled ? ["La première page est sous-remplie ; privilégier une composition linéaire et des preuves supplémentaires utiles."] : []),
    ...(minimumFontSizePt < 9 ? ["La taille minimale estimée passe sous 9 pt."] : [])
  ];
  return { ruleVersion: CV_LAYOUT_RULE_VERSION, pageCount, pages: pages.length ? pages : [{ index: 1, sectionIds: [], estimatedHeight: 0, utilization: 0 }], overflow, underfilled, orphanHeading: false, minimumFontSizePt, warnings };
}

export function sectionsForLayoutPage(document: CvDocument, page: CvLayoutPage) {
  const ids = new Set(page.sectionIds);
  return document.sections.filter((section) => ids.has(section.id));
}
