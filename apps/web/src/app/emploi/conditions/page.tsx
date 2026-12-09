import type { Metadata } from "next";
import { TermsContent } from "@/components/cv-boost/commercial-information";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";
export const metadata: Metadata = { title: "Conditions d’utilisation Emploi", description: "Conditions et limites d’utilisation de GUAD CV Boost." };
export default function TermsPage() { return <TermsContent configuration={employmentCommercialConfiguration()} />; }
