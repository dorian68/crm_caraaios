import "server-only";

import {
  AlignmentType,
  BorderStyle,
  Column,
  ColumnBreak,
  Document,
  Header,
  HorizontalPositionRelativeFrom,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  TextRun,
  TextWrappingType,
  VerticalAlignSection,
  VerticalPositionRelativeFrom
} from "docx";
import type { CvDocument, CvDocumentSection } from "@/lib/guad-employment-contracts";
import { planCvLayout } from "@/lib/cv-layout-engine";

const accentColors = {
  navy: { accent: "214D73", dark: "173650", soft: "DCE9F3" },
  forest: { accent: "27604F", dark: "173F34", soft: "DCEBE5" },
  slate: { accent: "4C5B66", dark: "303B43", soft: "E2E7EA" },
  burgundy: { accent: "7A3545", dark: "542330", soft: "F0DFE3" }
} as const;

const themeAccents = {
  editorial: { accent: "173F34", secondary: "B35436", headingFont: "Georgia", bodyFont: "Arial" },
  essential: { accent: "222222", secondary: "555555", headingFont: "Arial", bodyFont: "Arial" },
  modern: { accent: "173F34", secondary: "B35436", headingFont: "Aptos Display", bodyFont: "Aptos" },
  classic: { accent: "303732", secondary: "4C554F", headingFont: "Georgia", bodyFont: "Arial" },
  executive: { accent: "173650", secondary: "214D73", headingFont: "Aptos Display", bodyFont: "Aptos" },
  timeline: { accent: "214D73", secondary: "52636D", headingFont: "Aptos Display", bodyFont: "Aptos" },
  minimal: { accent: "1F2C33", secondary: "52616A", headingFont: "Arial", bodyFont: "Arial" }
} as const;

function placement(section: CvDocumentSection) {
  if (section.placement) return section.placement;
  return (["skills", "tools", "languages"] as CvDocumentSection["type"][]).includes(section.type) ? "sidebar" : "main";
}

function professionalHeading(text: string, accent: string, sidebar = false) {
  return new Paragraph({
    spacing: { before: sidebar ? 150 : 180, after: sidebar ? 90 : 100 },
    border: { bottom: { style: BorderStyle.SINGLE, size: sidebar ? 4 : 7, color: accent, space: 4 } },
    keepNext: true,
    children: [new TextRun({ text, bold: true, color: accent, font: "Aptos", size: sidebar ? 19 : 25 })]
  });
}

function solidColorBmp(hex: string) {
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  const bytes = new Uint8Array(58);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, 1, true);
  view.setInt32(22, 1, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, 4, true);
  bytes[54] = blue;
  bytes[55] = green;
  bytes[56] = red;
  return bytes;
}

function professionalDocument(cv: CvDocument) {
  const minimal = cv.page.theme === "minimal";
  const palette = accentColors[cv.page.accent];
  const scale = cv.page.fontScale;
  const size = (halfPoints: number) => Math.round(halfPoints * scale);
  const sections = [...cv.sections].filter((section) => section.included).sort((left, right) => left.order - right.order);
  const sidebarSections = sections.filter((section) => placement(section) === "sidebar");
  const mainSections = sections.filter((section) => placement(section) === "main");
  const identityChildren: Paragraph[] = [
    new Paragraph({ spacing: { after: 90 }, keepNext: true, children: [new TextRun({ text: cv.displayName, bold: true, color: "111B22", font: "Aptos Display", size: size(34) })] }),
    new Paragraph({ spacing: { after: 190, line: 260 }, keepNext: true, children: [new TextRun({ text: cv.headline, bold: true, color: palette.dark, font: "Aptos", size: size(20) })] })
  ];
  const sidebarChildren: Paragraph[] = minimal ? [professionalHeading("CONTACT", palette.dark, true)] : [...identityChildren, professionalHeading("CONTACT", palette.dark, true)];
  for (const value of [cv.contact.location, cv.contact.email, cv.contact.phone, ...cv.contact.links.map((link) => `${link.label} : ${link.url}`)].filter((item): item is string => Boolean(item))) {
    sidebarChildren.push(new Paragraph({ spacing: { after: 55, line: 250 }, children: [new TextRun({ text: value, color: "263A45", font: "Aptos", size: size(18) })] }));
  }
  for (const section of sidebarSections) {
    sidebarChildren.push(professionalHeading(section.title.toLocaleUpperCase("fr"), palette.dark, true));
    for (const line of section.lines) sidebarChildren.push(new Paragraph({ spacing: { after: 50, line: 245 }, numbering: { reference: "cv-sidebar-bullets", level: 0 }, children: [new TextRun({ text: line.text, bold: line.emphasis === "strong", color: "263A45", font: "Aptos", size: size(18) })] }));
  }

  const mainChildren: Paragraph[] = minimal ? [...identityChildren] : [];
  let experienceHeadingWritten = false;
  for (const section of mainSections) {
    if (section.type === "experience") {
      if (!experienceHeadingWritten) {
        mainChildren.push(professionalHeading("EXPÉRIENCES PROFESSIONNELLES", palette.dark));
        experienceHeadingWritten = true;
      }
      const titleRuns = [new TextRun({ text: section.title, bold: true, color: "172128", font: "Aptos", size: size(20) })];
      if (section.date) titleRuns.push(new TextRun({ text: `\t${section.date}`, bold: true, color: palette.dark, font: "Aptos", size: size(17) }));
      mainChildren.push(new Paragraph({ spacing: { before: 80, after: 20 }, tabStops: [{ type: "right", position: 6840 }], keepNext: true, children: titleRuns }));
      if (section.subtitle) mainChildren.push(new Paragraph({ spacing: { after: 50 }, keepNext: true, children: [new TextRun({ text: section.subtitle, bold: true, color: "465963", font: "Aptos", size: size(17) })] }));
      const detailLines = section.lines.filter((line) => !(section.lines.length === 1 && line.text.trim().toLocaleLowerCase("fr") === section.title.trim().toLocaleLowerCase("fr")));
      for (const line of detailLines) mainChildren.push(new Paragraph({ spacing: { after: 45, line: 255 }, numbering: { reference: "cv-main-bullets", level: 0 }, children: [new TextRun({ text: line.text, bold: line.emphasis === "strong", color: "29363D", font: "Aptos", size: size(18) })] }));
      continue;
    }
    mainChildren.push(professionalHeading(section.title.toLocaleUpperCase("fr"), palette.dark));
    if (section.subtitle || section.date) mainChildren.push(new Paragraph({ spacing: { after: 45 }, keepNext: true, children: [new TextRun({ text: [section.subtitle, section.date].filter(Boolean).join("  |  "), bold: true, color: "465963", font: "Aptos", size: size(17) })] }));
    for (const line of section.lines) mainChildren.push(new Paragraph({ spacing: { after: 55, line: 260 }, children: [new TextRun({ text: line.text, bold: line.emphasis === "strong", color: "29363D", font: "Aptos", size: size(18) })] }));
  }

  const sidebarBackground = new Header({
    children: [new Paragraph({
      spacing: { before: 0, after: 0 },
      children: [new ImageRun({
        type: "bmp",
        data: solidColorBmp(palette.soft),
        transformation: { width: 257, height: 1123 },
        floating: {
          horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: 0 },
          verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: 0 },
          behindDocument: true,
          allowOverlap: true,
          wrap: { type: TextWrappingType.NONE }
        },
        altText: { title: "Fond de colonne", description: "Aplat décoratif", name: "Fond de colonne latérale" }
      })]
    })]
  });
  const children = minimal
    ? [...mainChildren, new Paragraph({ spacing: { after: 0 }, children: [new ColumnBreak()] }), ...sidebarChildren]
    : [...sidebarChildren, new Paragraph({ spacing: { after: 0 }, children: [new ColumnBreak()] }), ...mainChildren];

  return new Document({
    creator: "GUAD CV Boost",
    title: `${cv.displayName} — ${cv.headline}`,
    description: "CV professionnel structuré, éditable et compatible ATS.",
    numbering: { config: [
      { reference: "cv-sidebar-bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 260, hanging: 150 }, spacing: { after: 50, line: 245 } } } }] },
      { reference: "cv-main-bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 300, hanging: 160 }, spacing: { after: 45, line: 255 } } } }] }
    ] },
    sections: [{
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 650, right: 720, bottom: 650, left: 720, header: 0, footer: 360 } },
        column: { equalWidth: false, count: 2, space: 420, children: minimal ? [new Column({ width: 6846, space: 420 }), new Column({ width: 3200 })] : [new Column({ width: 3200, space: 420 }), new Column({ width: 6846 })] }
      },
      headers: minimal ? undefined : { default: sidebarBackground },
      children
    }]
  });
}

function singleColumnDocument(cv: CvDocument) {
  const theme = themeAccents[cv.page.theme === "professional" ? "modern" : cv.page.theme];
  const palette = accentColors[cv.page.accent];
  const compact = cv.page.density === "compact";
  const centered = cv.page.theme === "classic" || cv.page.theme === "timeline";
  const executive = cv.page.theme === "executive";
  const scale = cv.page.fontScale;
  const size = (halfPoints: number) => Math.round(halfPoints * scale);
  const underfilled = planCvLayout(cv).underfilled;
  const contact = [cv.contact.location, cv.contact.email, cv.contact.phone].filter(Boolean).join(" · ");
  const children: Paragraph[] = [
    new Paragraph({ alignment: centered ? AlignmentType.CENTER : AlignmentType.LEFT, shading: executive ? { fill: palette.dark } : cv.page.theme === "timeline" ? { fill: palette.soft } : undefined, spacing: { before: executive ? 100 : 0, after: executive ? 45 : 80 }, children: [new TextRun({ text: executive ? cv.displayName : cv.displayName.toLocaleUpperCase("fr"), bold: true, color: executive ? "FFFFFF" : theme.secondary, font: theme.bodyFont, size: size(executive ? 30 : 20), characterSpacing: executive ? 0 : 35 })] }),
    new Paragraph({ alignment: centered ? AlignmentType.CENTER : AlignmentType.LEFT, shading: executive ? { fill: palette.dark } : cv.page.theme === "timeline" ? { fill: palette.soft } : undefined, spacing: { after: executive ? 50 : 100 }, children: [new TextRun({ text: cv.headline, bold: cv.page.theme !== "editorial", color: executive ? "FFFFFF" : theme.accent, font: theme.headingFont, size: size(executive ? 24 : 36) })] }),
    new Paragraph({ alignment: centered ? AlignmentType.CENTER : AlignmentType.LEFT, shading: executive ? { fill: palette.dark } : cv.page.theme === "timeline" ? { fill: palette.soft } : undefined, border: executive || cv.page.theme === "timeline" ? undefined : { bottom: { style: BorderStyle.SINGLE, size: cv.page.theme === "modern" ? 12 : 5, color: theme.accent, space: 8 } }, spacing: { after: executive ? 110 : compact ? 180 : 260 }, children: [new TextRun({ text: contact, color: executive ? palette.soft : "68736F", font: theme.bodyFont, size: size(executive ? 17 : 19) })] })
  ];
  for (const section of [...cv.sections].filter((item) => item.included).sort((left, right) => left.order - right.order)) {
    children.push(new Paragraph({ spacing: { before: executive ? 60 : compact ? 90 : 150, after: executive ? 36 : compact ? 65 : 90 }, border: cv.page.theme === "classic" ? { bottom: { style: BorderStyle.SINGLE, size: 3, color: "AEB5B0", space: 3 } } : cv.page.theme === "timeline" ? { left: { style: BorderStyle.SINGLE, size: 10, color: palette.accent, space: 8 } } : executive ? { bottom: { style: BorderStyle.SINGLE, size: 4, color: palette.soft, space: 4 } } : undefined, children: [new TextRun({ text: section.title.toLocaleUpperCase("fr"), bold: true, color: cv.page.theme === "timeline" ? palette.dark : theme.accent, font: theme.bodyFont, size: size(executive ? 18 : 20), characterSpacing: 25 })] }));
    if (section.subtitle || section.date) children.push(new Paragraph({ spacing: { after: executive ? 26 : compact ? 45 : 70 }, children: [new TextRun({ text: [section.subtitle, section.date].filter(Boolean).join("  |  "), bold: true, color: "53635B", font: theme.bodyFont, size: size(executive ? 16 : 18) })] }));
    for (const line of section.lines) children.push(new Paragraph({ spacing: { after: executive ? 20 : compact ? 45 : 75, line: executive ? 225 : compact ? 250 : 290 }, children: [new TextRun({ text: line.text, bold: line.emphasis === "strong", color: line.emphasis === "muted" ? "6D7773" : "29332F", font: theme.bodyFont, size: size(executive ? 19 : 21) })] }));
  }
  return new Document({ creator: "GUAD CV Boost", title: `${cv.displayName} — ${cv.headline}`, description: "CV structuré, texte sélectionnable et compatible ATS.", sections: [{ properties: { verticalAlign: underfilled ? VerticalAlignSection.CENTER : VerticalAlignSection.TOP, page: { size: { width: 11906, height: 16838 }, margin: executive ? { top: 620, right: 900, bottom: 620, left: 900 } : { top: 850, right: 900, bottom: 850, left: 900 } } }, children }] });
}

export async function renderCvDocx(cv: CvDocument) {
  const document = cv.page.theme === "professional" || cv.page.theme === "minimal" ? professionalDocument(cv) : singleColumnDocument(cv);
  return new Uint8Array(await Packer.toBuffer(document));
}
