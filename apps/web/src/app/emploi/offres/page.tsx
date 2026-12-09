import type { Metadata } from "next";
import { PricingPage } from "@/components/cv-boost/commercial-pages";
import { employmentCommercialConfiguration } from "@/lib/guad-employment-commercial";

export const metadata: Metadata = { title: "Offres CV Boost", description: "Comparer les offres gratuite et Pro de GUAD CV Boost." };

export default function OffersPage() {
  return <PricingPage signInUrl={employmentCommercialConfiguration().signInUrl} />;
}
