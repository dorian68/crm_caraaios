import type { Metadata } from "next";
import { ApplicationTracker } from "@/components/cv-boost/application-tracker";

export const metadata: Metadata = { title: "Mes candidatures", description: "Suivre les candidatures, entretiens et relances préparés avec GUAD." };

export default function ApplicationsPage() {
  return <ApplicationTracker />;
}
