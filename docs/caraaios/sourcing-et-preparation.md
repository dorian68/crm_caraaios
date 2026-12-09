# Sourcing et préparation des lots Caraaios

## Parcours

**Prospects → Outils → Préparer un lot** donne accès à la sélection CRM, à l’import CSV et au sourcing territorial. La préparation utilise l’orchestrateur de qualification existant. Les recherches, preuves et reçus sont enregistrés pour permettre la reprise par compte. Les cartes signées se consultent dans le matching, onglet **À revoir**, depuis le lot. La préparation n’appelle aucune route d’envoi ou de programmation.

## Collecte et conservation

Le sourcing lit le stock local Sirene des Antilles et de la Guyane. Il compte les entreprises par SIREN, utilise le code APE de l’unité légale pour la cible et conserve le SIRET et l’activité de l’établissement local dans la preuve. Le filtre géographique porte sur la présence d’un établissement actif et diffusible dans le territoire.

Une tranche d’effectif entièrement comprise entre les bornes demandées est éligible. Une tranche qui chevauche une borne ou un effectif absent reste à vérifier. Le millésime d’effectif et la date du stock sont conservés séparément. Tous les SIREN rencontrés dans les pages lues sont historisés, avec leur activité, leur territoire, leurs preuves et le motif de classement. Le système termine la page qui atteint le quota pour conserver les résultats supplémentaires qui y figurent.

Dans **Pilotage prospection**, la collecte affiche l’objectif, les cibles retenues, les entreprises éligibles en plus, les dossiers à vérifier et les résultats hors critères. Le détail reste paginé et consultable. Ces volumes décrivent les données collectées. Les résultats commerciaux entrent dans le suivi quand une activité effective est enregistrée.

Chaque nouvelle collecte écarte du quota les comptes déjà présents dans le CRM. Le SIREN ou le SIRET prévaut sur le libellé et le moteur lit aussi les anciens identifiants d’import. Une fiche qui ne porte aucun identifiant peut être rapprochée par raison sociale ou enseigne et commune dans le même territoire. Un domaine professionnel concordant peut corroborer l’identité lorsque la source le fournit. Un nom générique ne sert pas au rapprochement. Les homonymes, les correspondances multiples et les fiches locales sans commune restent à vérifier.

Les rapprochements et leurs motifs restent consultables, y compris les entreprises déjà dans le CRM. Les anciens compteurs restent historiques. Le moteur vérifie l’actualité du CRM au moment de convertir la collecte en plan et à la mise en file. Le rejeu d’une clé de mise en file restitue le même reçu.

## Utilisation par API

Les routes partagent l’authentification et les contrôles d’origine du CRM.

1. `POST /api/prospect-factory/crm/sourcing` enregistre une demande par clé d’idempotence. Par exemple, `{"idempotencyKey":"agro-971-v1","request":{"name":"Agriculture et agroalimentaire","territory":"971","activityCodes":["01","10","46.2","46.3"],"employeeMin":1,"employeeMax":49,"targetCount":500}}`.
2. `GET /api/prospect-factory/crm/sourcing/{id}` expose les compteurs et les entrées. Les filtres `classification` et `after` permettent de traverser l’historique. `POST .../{id}/advance` reprend une page. Le worker local peut poursuivre la collecte sans garder l’onglet ouvert, tant que le serveur CRM reste actif.
3. `POST .../{id}/prepare` met en file la sélection du run terminé. Le corps accepte `idempotencyKey`, `includeSurplus`, `maxCompanies`, `campaign` et un budget Apify facultatif `apify: {maxBudgetCents, perCompanyCents, maxProfiles}`. La cible est la sélection par défaut. Les comptes déjà affectés sont rapprochés. Le plan se répartit en jobs de 100 comptes au maximum. Rejouer le même corps et la même clé lors d’une reprise. `GET .../{id}/prepare?preparationId=...` relit le reçu.
4. Les jobs de qualification restent accessibles sous `/api/prospect-factory/crm/enrichment`. Un dossier réutilisable reste attaché à sa carte et reçoit une preuve de préparation pour le nouveau lot. Un dossier neuf passe par recherche et contrôle avant d’être écrit. Les cas qui demandent un arbitrage restent dans les résultats du lot.

## Sources et qualité

- **Identité, activité et taille.** Utiliser le registre et stock Sirene pour la base. Conserver les changements de millésime et les écarts entre établissement local et unité légale. [Accès au répertoire Sirene](https://www.insee.fr/fr/information/3591226) · [Données d’unité légale diffusibles](https://doc.entreprise.api.gouv.fr/catalogue/insee/unites_legales_diffusibles)
- **Signaux.** Recouper le site, ses pages produits, recrutements et communiqués. Les marchés publics ou partenariats peuvent documenter une activité de livraison. Vérifier le périmètre, la date et l’entreprise à chaque observation. [Données essentielles de la commande publique](https://www.data.gouv.fr/datasets/donnees-essentielles-de-la-commande-publique-fichiers-consolides)
- **Contacts et adresses.** Réutiliser les contacts du CRM et ajouter des observations de fournisseurs autorisés dans la limite du budget. Vérifier le rôle du point d’entrée pour le processus concerné. Dans le parcours automatique, la preuve d’adresse doit rattacher l’adresse publiée à la personne ou à son service. Les formats déduits restent des pistes à examiner.
- **Matching et mesure.** Associer le signal, sa preuve, le destinataire, la version du contenu et la signature au lot de préparation. Les départs, retours et relances restent des événements distincts. Un test commercial ultérieur peut rapprocher le sourcing et les résultats par compte, secteur, taille, preuve du signal et version du message.

Pour les comptes avec SIREN, le moteur exploite les indices des bases locales par identité officielle. Les sites relevés, les officiers inscrits au registre, les avis BODACC et les subventions publiques orientent la recherche. Un cache sectoriel facultatif permet de renseigner la qualification avec des preuves datées et des liens directs. Les habilitations et certifications documentent une activité ou un engagement, tandis que les marchés attribués, une ouverture de site ou une création de poste documentent un événement. Les coordonnées restent une preuve distincte. [Annuaire Agence Bio](https://www.data.gouv.fr/datasets/professionnels-engages-en-bio)

## Sources sectorielles prioritaires

Installer la dépendance de lecture du registre des transporteurs avec `python -m pip install -r scripts/requirements-prospect-sourcing.txt`, puis lancer `python scripts/refresh_prospect_sector_evidence.py --regions 971 972 973` depuis la racine du dépôt. Le collecteur résout les identifiants officiels avec le stock Sirene territorial. Il publie un instantané privé, conserve les observations par source et garde le dernier relevé valide quand un fournisseur échoue. Le processus de qualification lit cet instantané. Le CRM accepte un chemin personnalisé dans `PROSPECT_SECTOR_EVIDENCE_PATH`. Si le chemin est personnalisé, utiliser aussi `--output` au rafraîchissement.

Le formulaire de sourcing permet de choisir les sources à examiner en premier. Le paramètre API `request.priorityFeeds` accepte `agence_bio`, `hve`, `decp`, `alim_confiance`, `ademe_syderep`, `rge`, `icpe`, `transport_routier` et `formation_pro`. Les preuves retenues sont figées dans le lot et Sirene complète la recherche en conservant les contrôles d’identité, territoire, activité, effectif et doublon.

Le moteur accepte tout code ou préfixe NAF. Une liste de codes vide inclut tous les secteurs. Le registre Sirene et le flux DECP sont transversaux. Les DECP identifient un marché et son titulaire, quel que soit le secteur du marché dans le périmètre territorial interrogé. Agence Bio et HVE couvrent leurs filières certifiées. Alim’confiance couvre les établissements contrôlés de la chaîne alimentaire, dont la restauration et la distribution, et sert au contexte interne. Le flux ADEME est transversal aux secteurs concernés par les inscriptions REP et l’intégration actuelle couvre les emballages et papiers ménagers ainsi que les emballages professionnels. Les données d’agrément CE de la DGAL restent en dehors du collecteur tant que les conditions de réutilisation pour cet usage ne sont pas établies. [Annuaire HVE](https://www.data.gouv.fr/datasets/annuaire-des-exploitations-certifiees-haute-valeur-environnementale) · [Données d’emballages ADEME](https://www.data.gouv.fr/datasets/rep-liste-des-producteurs-enregistres-dans-syderep-avec-leur-identifiant-unique)

Les quatre sources suivantes sont recoupées avec un SIRET actif et diffusible sur le territoire demandé.

| Secteur | Source | Utilisation |
| --- | --- | --- |
| BTP | [Annuaire RGE ADEME](https://www.data.gouv.fr/dataservices/liste-des-entreprises-rge) | Qualifications en cours de validité par domaine de travaux pour la découverte |
| Industrie | [Géorisques ICPE](https://www.georisques.gouv.fr/donnees/bases-de-donnees/installations-industrielles) | Contexte interne pour les installations en exploitation avec titre |
| Logistique | [Registre national des transporteurs](https://www.guadeloupe.developpement-durable.gouv.fr/liste-des-entreprises-inscrites-au-registre-a4959.html) | Fret, commissionnaires et voyageurs pour la découverte, avec la page du PDF et la date du relevé |
| Services de formation | [Liste publique des organismes de formation](https://www.data.gouv.fr/datasets/liste-publique-des-organismes-de-formation-l-6351-7-1-du-code-du-travail) | Organismes déclarés et catégories certifiées lorsqu’elles sont publiées, avec un lien DGEFP filtré par SIRET et numéro de déclaration |

Le registre des transporteurs, la qualification RGE et la déclaration de formation documentent une activité. Rechercher un événement ou un processus vérifié avant de les utiliser comme point d’entrée commercial.
