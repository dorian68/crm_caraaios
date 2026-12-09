import "server-only";

export type SourceLifecycle = "active" | "partial" | "planned";

export type ProspectingSource = {
  id: string;
  name: string;
  category: "identity" | "intent" | "territory" | "finance" | "local-context";
  lifecycle: SourceLifecycle;
  priority: "P0" | "P1" | "P2";
  value: string;
  joinKeys: string[];
  refresh: string;
  license: string;
  sourceUrl: string;
  implementationNote: string;
};

export const prospectingSources: ProspectingSource[] = [
  { id: "sirene", name: "SIRENE / INSEE", category: "identity", lifecycle: "active", priority: "P0", value: "Référentiel des entreprises, établissements, activité, taille et implantation.", joinKeys: ["SIREN", "SIRET"], refresh: "stock périodique", license: "Données publiques INSEE", sourceUrl: "https://www.data.gouv.fr/datasets/base-sirene-des-entreprises-et-de-leurs-etablissements-siren-siret", implementationNote: "Source d’identité ; l’absence de donnée ne doit pas disqualifier une TPE." },
  { id: "decp", name: "DECP", category: "intent", lifecycle: "active", priority: "P0", value: "Marchés publics, acheteurs, objets, montants et titulaires.", joinKeys: ["SIRET", "SIREN"], refresh: "quotidienne", license: "Licence Ouverte 2.0", sourceUrl: "https://data.economie.gouv.fr/explore/dataset/decp_augmente/", implementationNote: "Signal d’intention commerciale ; distinguer avis, attribution et exécution." },
  { id: "boamp", name: "BOAMP", category: "intent", lifecycle: "planned", priority: "P0", value: "Appels d’offres, concessions et avis d’attribution.", joinKeys: ["SIREN", "SIRET", "CPV", "commune"], refresh: "plusieurs fois par jour", license: "DILA / conditions de réutilisation", sourceUrl: "https://www.boamp.fr/", implementationNote: "Connecteur à ajouter avec recherche par CPV, département, acheteur et date limite." },
  { id: "france-travail", name: "France Travail Offres", category: "intent", lifecycle: "partial", priority: "P0", value: "Recrutements actifs et métiers recherchés.", joinKeys: ["SIREN", "SIRET", "ROME", "commune"], refresh: "temps réel", license: "Conditions API France Travail", sourceUrl: "https://www.data.gouv.fr/dataservices/api-offres-demploi", implementationNote: "Adaptateur présent ; activation et cache borné à finaliser avec les identifiants serveur." },
  { id: "rne", name: "RNE / API Entreprise", category: "identity", lifecycle: "partial", priority: "P1", value: "Actes, bilans publics, extraits et événements légaux.", joinKeys: ["SIREN", "SIRET"], refresh: "à la demande / cache", license: "Selon endpoint et habilitation", sourceUrl: "https://dashboard.entreprise.api.gouv.fr/catalogue", implementationNote: "Utiliser les endpoints publics et séparer strictement les données protégées." },
  { id: "bodacc", name: "BODACC", category: "intent", lifecycle: "active", priority: "P1", value: "Créations, modifications, procédures et cessations publiées.", joinKeys: ["SIREN"], refresh: "snapshot reprenable", license: "Données publiques DILA", sourceUrl: "https://www.bodacc.fr/", implementationNote: "Événements à qualifier : opportunité ou attention, jamais conclusion automatique." },
  { id: "ban-geoplateforme", name: "BAN / Géoplateforme", category: "territory", lifecycle: "planned", priority: "P1", value: "Adresses officielles, géocodage, lieux-dits et parcelles.", joinKeys: ["BanID", "adresse", "parcelle"], refresh: "quotidienne / service actualisé", license: "Licence Ouverte", sourceUrl: "https://adresse.data.gouv.fr/outils/api-doc/adresse", implementationNote: "Basculer sur le nouveau service de géocodage plutôt que l’ancienne API Adresse." },
  { id: "dvf", name: "DVF / DVF+", category: "territory", lifecycle: "planned", priority: "P1", value: "Transactions immobilières et dynamique des zones d’activité.", joinKeys: ["parcelle", "adresse", "coordonnées"], refresh: "millésimes", license: "Licence Ouverte 2.0 avec restrictions d’usage", sourceUrl: "https://www.data.gouv.fr/datasets/dvf-open-data", implementationNote: "Afficher des agrégats territoriaux ; ne pas réidentifier de personnes." },
  { id: "georisques", name: "Géorisques", category: "territory", lifecycle: "active", priority: "P1", value: "ICPE, risques, sols, parcelles et contraintes territoriales.", joinKeys: ["SIRET", "parcelle", "coordonnées"], refresh: "API / snapshot", license: "Données publiques", sourceUrl: "https://www.georisques.gouv.fr/doc-api", implementationNote: "Source utile pour BTP, environnement, assurance et immobilier." },
  { id: "cci-guadeloupe", name: "Observatoire économique CCI IG", category: "local-context", lifecycle: "planned", priority: "P2", value: "Conjoncture, commerce, consommation et secteurs locaux.", joinKeys: ["commune", "secteur", "période"], refresh: "publications", license: "À vérifier au cas par cas", sourceUrl: "https://www.guadeloupe.cci.fr/produit/observatoire-economique", implementationNote: "Contexte de marché, pas preuve individuelle sur une entreprise." },
  { id: "region-guadeloupe", name: "Région Guadeloupe", category: "intent", lifecycle: "planned", priority: "P2", value: "Aides régionales, marchés et dispositifs locaux.", joinKeys: ["SIREN", "SIRET", "commune", "dispositif"], refresh: "selon publication", license: "À vérifier au cas par cas", sourceUrl: "https://www.regionguadeloupe.fr/les-aides-les-services/les-e-services/marches-publics/", implementationNote: "Créer un connecteur dédié aux marchés et aides réellement publiés." }
];

export function getProspectingSourceCatalog() {
  return prospectingSources;
}
