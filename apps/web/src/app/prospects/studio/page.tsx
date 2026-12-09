import type { Metadata } from "next";
import { CommercialStudio } from "@/components/prospect-factory/commercial-studio";

export const metadata: Metadata = { title: "Studio commercial · Caraaios", description: "Assembler des blocs commerciaux validés pour préparer appels, e-mails et relances." };
export default function Page() { return <CommercialStudio />; }
