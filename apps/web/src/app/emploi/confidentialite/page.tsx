import type { Metadata } from "next";
import { PrivacyContent } from "@/components/cv-boost/commercial-information";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";
export const metadata: Metadata = { title: "Confidentialité Emploi", description: "Traitement et conservation des données CV dans GUAD Emploi." };
export default function PrivacyPage() { return <PrivacyContent configuration={employmentCommercialConfiguration()} />; }
