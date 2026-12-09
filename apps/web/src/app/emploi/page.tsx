import type { Metadata } from "next";
import type { Route } from "next";
import Link from "next/link";
import { ArrowRight, BriefcaseBusiness, FileCheck2, FileText, MapPinned, SearchCheck } from "lucide-react";

export const metadata: Metadata = { title: "Espace Emploi", description: "Comprendre le marché, cibler les entreprises et préparer une candidature vérifiable avec GUAD." };

export default function EmploymentPage() {
  return <main className="cvb-employment-home"><header><Link href="/" className="cvb-brand"><span>G</span><span><strong>GUAD Emploi</strong><small>Marché et candidatures</small></span></Link><Link href="/">Retour à la carte</Link></header><section><span className="cvb-kicker"><BriefcaseBusiness size={15} /> Espace Emploi</span><h1>Du marché local à une candidature qui vous ressemble.</h1><p>Explorez les entreprises de Guadeloupe, comprenez les preuves disponibles et préparez un CV ciblé sans inventer votre parcours.</p><div><Link href="/emploi/cv" className="cvb-employment-action"><FileText /><span><strong>Atelier CV</strong><small>Importer, vérifier, cibler et exporter</small></span><ArrowRight /></Link><Link href={"/emploi/candidatures" as Route} className="cvb-employment-action"><FileCheck2 /><span><strong>Mes candidatures</strong><small>Suivre les envois, entretiens et relances</small></span><ArrowRight /></Link><Link href="/outils" className="cvb-employment-action"><SearchCheck /><span><strong>Explorer le marché</strong><small>Matching, preuves et dossier entreprise</small></span><ArrowRight /></Link><Link href="/" className="cvb-employment-action"><MapPinned /><span><strong>Carte des entreprises</strong><small>Revenir à la cartographie GUAD</small></span><ArrowRight /></Link></div></section></main>;
}
