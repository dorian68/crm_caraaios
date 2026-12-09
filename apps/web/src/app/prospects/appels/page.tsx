import type { Metadata } from "next";
import { ColdCallWorkspace } from "@/components/prospect-factory/cold-call-workspace";

export const metadata: Metadata = { title: "Mode Appel · Caraaios", robots: { index: false, follow: false } };

export default async function CallPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const value = (key: string) => typeof params[key] === "string" ? params[key] as string : "";
  return <ColdCallWorkspace initialSessionId={value("sessionId")} initialProspectId={value("prospectId")} initialContactId={value("contactId")} />;
}
