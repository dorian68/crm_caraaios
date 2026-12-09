import type { Metadata } from "next";
import { PublicDataWorkspace } from "@/components/prospect-factory/public-data-workspace";
export const metadata: Metadata = { title: "Données publiques · Caraaios", description: "Vérifier et enregistrer les compléments publics des établissements." };
export default function Page() { return <PublicDataWorkspace />; }
