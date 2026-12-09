import { z } from "zod";

export const mapProspectInputSchema = z.object({
  siren: z.string().regex(/^\d{9}$/, "Le SIREN doit contenir 9 chiffres."),
  siret: z.string().regex(/^\d{14}$/, "Le SIRET doit contenir 14 chiffres.").optional()
}).strict().refine((value) => !value.siret || value.siret.startsWith(value.siren), "Le SIRET doit appartenir au SIREN sélectionné.");
export type MapProspectInput = z.infer<typeof mapProspectInputSchema>;

export function mapProspectCrmHref(id: string) {
  return `/prospects?${new URLSearchParams({ workspace: "tracking", crmView: "rows", crmDrawer: id, crmDrawerTab: "record" })}`;
}
