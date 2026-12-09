import type { Metadata } from "next";
import { PublicFinanceDashboard, type PublicFinanceDashboardView } from "@/components/public-finance/public-finance-dashboard";
import { parsePublicFinanceQuery } from "@/lib/public-finance-db";

export const metadata: Metadata = {
  title: "Balances publiques 2025",
  description: "Dashboard autonome d’exploration exhaustive des balances comptables locales 2025, croisées par nature et fonction."
};

type PublicFinancePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function PublicFinancePage({ searchParams }: PublicFinancePageProps) {
  const values = await searchParams;
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) {
      for (const item of value) parameters.append(key, item);
    } else if (value !== undefined) {
      parameters.set(key, value);
    }
  }
  const requestedView = parameters.get("view");
  const initialView: PublicFinanceDashboardView = requestedView === "analysis" || requestedView === "details" ? requestedView : "overview";
  return <PublicFinanceDashboard initialQuery={parsePublicFinanceQuery(parameters)} initialView={initialView} />;
}
