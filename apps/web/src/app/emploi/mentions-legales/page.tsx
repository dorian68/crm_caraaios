import type { Metadata } from "next";
import { LegalNoticeContent } from "@/components/cv-boost/commercial-information";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";

export const metadata: Metadata = { title: "Mentions légales Emploi", description: "Éditeur, publication et hébergement de GUAD Emploi." };

export default function LegalNoticePage() {
  return <LegalNoticeContent configuration={employmentCommercialConfiguration()} />;
}
