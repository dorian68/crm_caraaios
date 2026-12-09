import { MapExplorer } from "@/components/map-explorer";
import { activeDatasetKind, datasetMetadata } from "@/data/establishment-store";
import { BriefcaseBusiness, ChevronDown, Database, FileText, Landmark, MapPinned, Target } from "lucide-react";
import Link from "next/link";
import type { Route } from "next";
import styles from "./home-navigation.module.css";
import { foncierUiEnabled } from "@/lib/foncier-flags";
import { getEnterpriseTerritoryCoverage } from "@/lib/enterprise-db";
import { mapDepartment } from "@/lib/map-territories";

// The optional mode is read at request time; disabling it needs no rebuild.
export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<{ departement?: string }> }) {
  const territories = getEnterpriseTerritoryCoverage();
  const department = mapDepartment((await searchParams).departement);
  const initialDepartment = territories.some((item) => item.department === department) && department ? department : "971";
  const establishmentCount = territories.reduce((total, item) => total + item.establishmentCount, 0)
    || datasetMetadata.establishmentCount;
  return (
    <main className="app-shell">
      <header className={`topbar ${styles.header}`}>
        <div className="brand" aria-label="Guadeloupe Entreprises">
          <span className="brand-mark" aria-hidden="true"><MapPinned size={19} /></span>
          <span className="brand-copy">
            <strong>Guadeloupe Entreprises</strong>
            <small>Observatoire économique territorial</small>
          </span>
        </div>
        <nav className={`topbar-meta ${styles.navigation}`} aria-label="Espaces de travail">
          <span className="topbar-view"><span className="status-dot" aria-hidden="true" /> Carte interactive</span>
          <Link className={styles.crmLink} href={"/prospects?workspace=tracking" as Route}><Target size={15} aria-hidden="true" /> Mon CRM</Link>
          <details className={styles.more}>
            <summary aria-label="Autres espaces" title="Autres espaces"><span>Autres espaces</span><ChevronDown size={15} aria-hidden="true" /></summary>
            <div className={styles.menu}>
              <Link href="/emploi/cv"><FileText size={16} aria-hidden="true" /><span>Atelier CV<small>Préparer une candidature</small></span></Link>
              <Link href="/finances-publiques"><Landmark size={16} aria-hidden="true" /><span>Comptes publics<small>Explorer les finances locales</small></span></Link>
              <Link href="/outils"><BriefcaseBusiness size={16} aria-hidden="true" /><span>Studio de ciblage<small>Listes, veille et propositions</small></span></Link>
              <p><Database size={14} aria-hidden="true" /><span>{territories.length || activeDatasetKind === "real" ? "Données publiques" : "Données de démonstration"} · {establishmentCount.toLocaleString("fr-FR")} établissements<small>Référence : {datasetMetadata.referenceDate}</small></span></p>
            </div>
          </details>
        </nav>
      </header>
      <MapExplorer foncierEnabled={foncierUiEnabled()} territories={territories} initialDepartment={initialDepartment} />
    </main>
  );
}
