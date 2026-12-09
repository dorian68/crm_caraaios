import type { Metadata } from "next";
import { ProspectFactory } from "@/components/prospect-factory/prospect-factory";

export const metadata: Metadata = {
  title: "Caraaios CRM",
  description: "Retrouvez vos prospects, préparez vos prises de contact et suivez vos actions commerciales."
};

export default function ProspectFactoryPage() {
  return <ProspectFactory />;
}

