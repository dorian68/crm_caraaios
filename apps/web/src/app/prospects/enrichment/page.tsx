import type { Metadata } from "next";
import { B2bOrchestratorWorkspace } from "@/components/prospect-factory/b2b-orchestrator-workspace";
export const metadata: Metadata = {
  title: "Processus B2B · Caraaios",
  description:
    "Transformer une liste d’entreprises en dossiers de prospection sourcés, stratégies et messages à relire.",
};
export default function Page() {
  return <B2bOrchestratorWorkspace />;
}
