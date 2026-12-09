import type { Metadata } from "next";
import { AccountPage } from "@/components/cv-boost/commercial-pages";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";

export const metadata: Metadata = { title: "Mon compte Emploi", description: "Gérer l’accès et l’offre GUAD Emploi." };

export default async function EmploymentAccountPage({ searchParams }: { searchParams: Promise<{ paiement?: string }> }) {
  return <AccountPage signInUrl={employmentCommercialConfiguration().signInUrl} paymentReturned={(await searchParams).paiement === "succes"} />;
}
