"use client";

import { ArrowDown, ArrowUp, Eye, EyeOff } from "lucide-react";
import { Fragment, useEffect, useRef, type CSSProperties } from "react";
import type {
  CvDocument,
  CvDocumentSection,
} from "@/lib/guad-employment-contracts";
import { planCvLayout, sectionsForLayoutPage } from "@/lib/cv-layout-engine";

type StructuredCvEditorProps = {
  document: CvDocument;
  activeSectionId?: string | null;
  interactive?: boolean;
  onSelectSection?: (sectionId: string) => void;
  onToggleSection?: (sectionId: string, included: boolean) => void;
  onMoveSection?: (sectionId: string, direction: "up" | "down") => void;
  onLayoutStatus?: (overflowing: boolean) => void;
  paginate?: boolean;
  continuationPage?: boolean;
};

type SectionViewProps = Pick<
  StructuredCvEditorProps,
  | "activeSectionId"
  | "interactive"
  | "onSelectSection"
  | "onToggleSection"
  | "onMoveSection"
> & {
  section: CvDocumentSection;
  index: number;
  sectionCount: number;
  sidebar?: boolean;
};

const accentPalettes = {
  navy: {
    accent: "#214d73",
    accentDark: "#173650",
    accentSoft: "#dce9f3",
    sidebar: "#e4eef6",
  },
  forest: {
    accent: "#27604f",
    accentDark: "#173f34",
    accentSoft: "#dcebe5",
    sidebar: "#e4f0eb",
  },
  slate: {
    accent: "#4c5b66",
    accentDark: "#303b43",
    accentSoft: "#e2e7ea",
    sidebar: "#e9edef",
  },
  burgundy: {
    accent: "#7a3545",
    accentDark: "#542330",
    accentSoft: "#f0dfe3",
    sidebar: "#f4e8eb",
  },
} as const;

function automaticPlacement(section: CvDocumentSection) {
  if (section.placement) return section.placement;
  return (
    ["skills", "tools", "languages"] as CvDocumentSection["type"][]
  ).includes(section.type)
    ? "sidebar"
    : "main";
}

function SectionControls({
  section,
  index,
  sectionCount,
  onToggleSection,
  onMoveSection,
}: Pick<
  SectionViewProps,
  "section" | "index" | "sectionCount" | "onToggleSection" | "onMoveSection"
>) {
  return (
    <div
      className="cvb-section-controls"
      aria-label={`Actions pour ${section.title}`}
    >
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onMoveSection?.(section.id, "up");
        }}
        disabled={index === 0}
        aria-label={`Remonter ${section.title}`}
      >
        <ArrowUp size={14} />
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onMoveSection?.(section.id, "down");
        }}
        disabled={index === sectionCount - 1}
        aria-label={`Descendre ${section.title}`}
      >
        <ArrowDown size={14} />
      </button>
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onToggleSection?.(section.id, !section.included);
        }}
        aria-label={
          section.included
            ? `Masquer ${section.title}`
            : `Afficher ${section.title}`
        }
      >
        {section.included ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  );
}

function sectionClass(
  section: CvDocumentSection,
  activeSectionId?: string | null,
) {
  return `cvb-document-section is-${section.type}${activeSectionId === section.id ? " is-active" : ""}${section.included ? "" : " is-hidden"}`;
}

function StandardSection(props: SectionViewProps) {
  const {
    section,
    index,
    sectionCount,
    activeSectionId,
    interactive,
    onSelectSection,
    onToggleSection,
    onMoveSection,
  } = props;
  return (
    <section
      data-cv-section={section.id}
      className={sectionClass(section, activeSectionId)}
      onClick={() => interactive && onSelectSection?.(section.id)}
      aria-label={`${section.title}${section.included ? "" : " — masquée"}`}
    >
      {interactive ? (
        <SectionControls
          section={section}
          index={index}
          sectionCount={sectionCount}
          onToggleSection={onToggleSection}
          onMoveSection={onMoveSection}
        />
      ) : null}
      <h2>{section.title}</h2>
      {section.subtitle || section.date ? (
        <div className="cvb-section-meta">
          <strong>{section.subtitle}</strong>
          {section.date ? <span>{section.date}</span> : null}
        </div>
      ) : null}
      <div className="cvb-section-lines">
        {section.lines.map((line) => (
          <p key={line.id} className={`is-${line.emphasis}`}>
            {line.text}
          </p>
        ))}
      </div>
    </section>
  );
}

function ProfessionalSection(props: SectionViewProps) {
  const {
    section,
    index,
    sectionCount,
    activeSectionId,
    interactive,
    onSelectSection,
    onToggleSection,
    onMoveSection,
    sidebar = false,
  } = props;
  const isExperience = section.type === "experience";
  const lines =
    isExperience &&
    section.lines.length === 1 &&
    section.lines[0]?.text.trim().toLocaleLowerCase("fr") ===
      section.title.trim().toLocaleLowerCase("fr")
      ? []
      : section.lines;
  return (
    <section
      data-cv-section={section.id}
      className={`${sectionClass(section, activeSectionId)} cvb-professional-section${sidebar ? " is-sidebar-section" : ""}`}
      onClick={() => interactive && onSelectSection?.(section.id)}
      aria-label={`${section.title}${section.included ? "" : " — masquée"}`}
    >
      {interactive ? (
        <SectionControls
          section={section}
          index={index}
          sectionCount={sectionCount}
          onToggleSection={onToggleSection}
          onMoveSection={onMoveSection}
        />
      ) : null}
      {isExperience ? (
        <>
          <div className="cvb-professional-entry-heading">
            <div>
              <h3>{section.title}</h3>
              {section.subtitle ? <p>{section.subtitle}</p> : null}
            </div>
            {section.date ? <time>{section.date}</time> : null}
          </div>
          {lines.length ? (
            <ul className="cvb-professional-bullets">
              {lines.map((line) => (
                <li key={line.id} className={`is-${line.emphasis}`}>
                  {line.text}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <>
          <h2>{section.title}</h2>
          {section.subtitle || section.date ? (
            <div className="cvb-section-meta">
              <strong>{section.subtitle}</strong>
              {section.date ? <span>{section.date}</span> : null}
            </div>
          ) : null}
          {sidebar ? (
            <ul className="cvb-professional-sidebar-list">
              {section.lines.map((line) => (
                <li key={line.id} className={`is-${line.emphasis}`}>
                  {line.text}
                </li>
              ))}
            </ul>
          ) : (
            <div className="cvb-section-lines">
              {section.lines.map((line) => (
                <p key={line.id} className={`is-${line.emphasis}`}>
                  {line.text}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function StructuredCvEditor({
  document,
  activeSectionId,
  interactive = true,
  onSelectSection,
  onToggleSection,
  onMoveSection,
  onLayoutStatus,
  paginate = true,
  continuationPage = false,
}: StructuredCvEditorProps) {
  const orderedSections = [...document.sections].sort(
    (left, right) => left.order - right.order,
  );
  const sections = interactive
    ? orderedSections
    : orderedSections.filter((section) => section.included);
  const paperRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const palette = accentPalettes[document.page.accent];
  const style = {
    "--cv-font-scale": document.page.fontScale,
    "--cv-accent": palette.accent,
    "--cv-accent-dark": palette.accentDark,
    "--cv-accent-soft": palette.accentSoft,
    "--cv-sidebar": palette.sidebar,
  } as CSSProperties;
  useEffect(() => {
    const paper = paperRef.current;
    const content = contentRef.current;
    const footer = footerRef.current;
    if (!paper || !content || !footer || !onLayoutStatus) return;
    const measure = () => {
      if (
        !paper.offsetParent ||
        paper.clientWidth === 0 ||
        paper.clientHeight === 0
      )
        return;
      onLayoutStatus(
        content.getBoundingClientRect().bottom >
          footer.getBoundingClientRect().top - 12 ||
          paper.scrollHeight > paper.clientHeight + 1,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(paper);
    observer.observe(content);
    return () => observer.disconnect();
  }, [document, onLayoutStatus]);

  const semanticLayout = planCvLayout({ ...document, sections });
  const linearPagination =
    !interactive &&
    paginate &&
    !["professional", "minimal", "executive"].includes(document.page.theme);
  const layout = linearPagination ? semanticLayout : null;
  useEffect(() => {
    const container = pagesRef.current;
    if (!container || !layout || !onLayoutStatus) return;
    const measure = () => {
      const papers = [...container.querySelectorAll<HTMLElement>(".cvb-paper")];
      const actualOverflow = papers.some(
        (paper) =>
          paper.scrollHeight > paper.clientHeight + 1 ||
          paper.scrollWidth > paper.clientWidth + 1,
      );
      onLayoutStatus(layout.overflow || actualOverflow);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [layout, onLayoutStatus]);

  if (layout && layout.pages.length > 1) {
    return (
      <div
        ref={pagesRef}
        className="cvb-paper-pages"
        data-page-count={layout.pageCount}
        aria-label={`Aperçu paginé du CV · ${layout.pageCount} pages`}
      >
        {layout.pages.map((page) => (
          <StructuredCvEditor
            key={page.index}
            document={{
              ...document,
              sections: sectionsForLayoutPage(document, page),
            }}
            interactive={false}
            paginate={false}
            continuationPage={page.index > 1}
          />
        ))}
      </div>
    );
  }

  const commonProps = {
    activeSectionId,
    interactive,
    onSelectSection,
    onToggleSection,
    onMoveSection,
  };
  if (document.page.theme === "professional") {
    const sidebarSections = sections.filter(
      (section) => automaticPlacement(section) === "sidebar",
    );
    const mainSections = sections.filter(
      (section) => automaticPlacement(section) === "main",
    );
    return (
      <article
        ref={paperRef}
        className={`cvb-paper cvb-paper-professional cvb-paper-${document.page.density}${semanticLayout.underfilled ? " is-underfilled" : ""}`}
        style={style}
        aria-label="Aperçu structuré du CV"
      >
        <div ref={contentRef} className="cvb-professional-grid">
          <header className="cvb-professional-identity cvb-professional-header">
            <p className="cvb-paper-name">{document.displayName}</p>
            <h1>{document.headline}</h1>
            <section
              className="cvb-professional-contact"
              aria-label="Coordonnées"
            >
              <h2>Contact</h2>
              {document.contact.location ? (
                <p>{document.contact.location}</p>
              ) : null}
              {document.contact.email ? <p>{document.contact.email}</p> : null}
              {document.contact.phone ? <p>{document.contact.phone}</p> : null}
              {document.contact.links.map((link) => (
                <p key={link.url}>
                  <a href={link.url}>{link.label}</a>
                </p>
              ))}
            </section>
          </header>
          <main className="cvb-professional-main">
            {mainSections.map((section, index) => {
              const firstExperience =
                section.type === "experience" &&
                !mainSections
                  .slice(0, index)
                  .some((item) => item.type === "experience");
              return (
                <Fragment key={section.id}>
                  {firstExperience ? (
                    <h2 className="cvb-professional-group-title">
                      Expériences professionnelles
                    </h2>
                  ) : null}
                  <ProfessionalSection
                    {...commonProps}
                    section={section}
                    index={orderedSections.findIndex(
                      (item) => item.id === section.id,
                    )}
                    sectionCount={orderedSections.length}
                  />
                </Fragment>
              );
            })}
          </main>
          <aside className="cvb-professional-sidebar">
            {sidebarSections.map((section) => (
              <ProfessionalSection
                key={section.id}
                {...commonProps}
                section={section}
                index={orderedSections.findIndex(
                  (item) => item.id === section.id,
                )}
                sectionCount={orderedSections.length}
                sidebar
              />
            ))}
          </aside>
        </div>
        <footer
          ref={footerRef}
          className={`cvb-paper-footer${document.page.showBranding ? " is-branded" : " is-unbranded"}`}
        >
          {document.page.showBranding ? (
            <>
              <span>GUAD CV Boost</span>
              <span>Document structuré · version vérifiable</span>
            </>
          ) : null}
        </footer>
      </article>
    );
  }

  if (document.page.theme === "minimal") {
    const sidebarSections = sections.filter(
      (section) => automaticPlacement(section) === "sidebar",
    );
    const mainSections = sections.filter(
      (section) => automaticPlacement(section) === "main",
    );
    return (
      <article
        ref={paperRef}
        className={`cvb-paper cvb-paper-minimal cvb-paper-${document.page.density}${semanticLayout.underfilled ? " is-underfilled" : ""}`}
        style={style}
        aria-label="Aperçu structuré du CV"
      >
        <header className="cvb-minimal-header">
          <div>
            <p className="cvb-paper-name">{document.displayName}</p>
            <h1>{document.headline}</h1>
          </div>
          <div className="cvb-minimal-contact">
            {document.contact.location ? (
              <p>{document.contact.location}</p>
            ) : null}
            {document.contact.email ? <p>{document.contact.email}</p> : null}
            {document.contact.phone ? <p>{document.contact.phone}</p> : null}
            {document.contact.links.map((link) => (
              <p key={link.url}>
                <a href={link.url}>{link.label}</a>
              </p>
            ))}
          </div>
        </header>
        <div ref={contentRef} className="cvb-minimal-grid">
          <main className="cvb-minimal-main">
            {mainSections.map((section) => (
              <ProfessionalSection
                key={section.id}
                {...commonProps}
                section={section}
                index={orderedSections.findIndex(
                  (item) => item.id === section.id,
                )}
                sectionCount={orderedSections.length}
              />
            ))}
          </main>
          <aside className="cvb-minimal-sidebar">
            {sidebarSections.map((section) => (
              <ProfessionalSection
                key={section.id}
                {...commonProps}
                section={section}
                index={orderedSections.findIndex(
                  (item) => item.id === section.id,
                )}
                sectionCount={orderedSections.length}
                sidebar
              />
            ))}
          </aside>
        </div>
        <footer
          ref={footerRef}
          className={`cvb-paper-footer${document.page.showBranding ? " is-branded" : " is-unbranded"}`}
        >
          {document.page.showBranding ? (
            <>
              <span>GUAD CV Boost</span>
              <span>Document structuré · version vérifiable</span>
            </>
          ) : null}
        </footer>
      </article>
    );
  }

  return (
    <article
      ref={paperRef}
      className={`cvb-paper cvb-paper-${document.page.theme} cvb-paper-${document.page.density}${continuationPage ? " is-continuation-page" : ""}${semanticLayout.underfilled ? " is-underfilled" : ""}`}
      style={style}
      aria-label={
        continuationPage ? "Suite du CV structuré" : "Aperçu structuré du CV"
      }
    >
      <header
        className={`cvb-paper-header${continuationPage ? " cvb-continuation-header" : ""}`}
      >
        <p className="cvb-paper-name">{document.displayName}</p>
        <h1>{document.headline}</h1>
        {continuationPage ? null : (
          <>
            <p className="cvb-paper-contact">
              {[
                document.contact.location,
                document.contact.email,
                document.contact.phone,
              ]
                .filter(Boolean)
                .join(" · ") || "Coordonnées à choisir avant l’export"}
            </p>
            {document.contact.links.length ? (
              <p className="cvb-paper-contact">
                {document.contact.links.map((link, index) => (
                  <Fragment key={link.url}>
                    {index ? " · " : null}
                    <a href={link.url}>{link.label}</a>
                  </Fragment>
                ))}
              </p>
            ) : null}
          </>
        )}
      </header>
      <div className="cvb-page-guide" aria-hidden="true">
        <span>Fin de page</span>
      </div>
      <div ref={contentRef} className="cvb-document-sections">
        {sections.map((section, index) => (
          <StandardSection
            key={section.id}
            {...commonProps}
            section={section}
            index={index}
            sectionCount={sections.length}
          />
        ))}
      </div>
      <footer
        ref={footerRef}
        className={`cvb-paper-footer${document.page.showBranding ? " is-branded" : " is-unbranded"}`}
      >
        {document.page.showBranding ? (
          <>
            <span>GUAD CV Boost</span>
            <span>Document structuré · version vérifiable</span>
          </>
        ) : null}
      </footer>
    </article>
  );
}
