import type { Metadata } from "next";
import { HelpContent } from "@/components/cv-boost/commercial-information";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";
export const metadata: Metadata = { title: "Aide CV Boost", description: "Aide pour importer, vérifier, cibler et exporter un CV." };
export default function HelpPage() {
  return <HelpContent supportUrl={employmentCommercialConfiguration().supportUrl} />;
}
