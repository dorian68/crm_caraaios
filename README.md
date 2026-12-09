# CRM Caraaios

Code de l’application CRM, de l’orchestrateur de lots, du matching, de la cartographie et du pilotage. Le projet reste intégré au socle Next.js Guadeloupe Entreprises pour ses routes, composants et contrats partagés.

## Développement local

Node.js 24 et npm sont recommandés. La recherche et l’audit des lots utilisent une CLI Codex authentifiée. Le moteur de collecte Apify facultatif utilise Python et `scripts/b2b-discovery/requirements.txt`.

```powershell
npm ci
Copy-Item .env.example apps/web/.env.local
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npm run dev
```

Renseignez `ADMIN_ACCESS_TOKEN` et `ADMIN_SESSION_SECRET` avec deux valeurs locales distinctes avant de lancer le serveur. Le CRM est accessible dans `/prospects` et la qualification des lots dans `/prospects/enrichment`.

Les bases CRM et Sirene, instantanés analytiques, échantillons de campagne et comptes Gmail restent des données d’exploitation. Connectez vos propres fichiers et comptes à l’aide des variables de `.env.example`. Une nouvelle base CRM SQLite est initialisée au premier accès autorisé. Le sourcing nécessite un registre Sirene local au format produit par les scripts d’ingestion.

Pour connecter le programmateur, renseignez l’adresse d’envoi professionnelle dans `GMAIL_SCHEDULER_SENDER_EMAIL` et lancez l’installateur avec `node --env-file=apps/web/.env.local scripts/google-mail-scheduler/install.mjs`. L’adresse doit correspondre au compte effectif dans Google Apps Script. `NEXT_PUBLIC_GMAIL_SIGNATURE_SENDER_NAME` associe le nom affiché aux contrôles de signature redondante.

## Préparer un lot

Ouvrez **Prospects → Outils → Préparer un lot** ou `/prospects/enrichment`. Le lot accepte une sélection CRM, un fichier CSV ou une sélection issue de l’historique de sourcing. La préparation produit un dossier sourcé et place les propositions admissibles dans le matching pour relecture.

Le sourcing conserve les entreprises reconnues dans le registre avec leur classement, le millésime de la source et la raison du classement. Un effectif connu sur une tranche qui chevauche les bornes demandées reste à vérifier. Le panneau **Pilotage prospection** permet de distinguer le quota atteint et les autres sociétés conservées. [Parcours et API](docs/caraaios/sourcing-et-preparation.md)

## Contrôles

```powershell
npm --workspace apps/web exec -- next typegen
npm run typecheck
npm run test:prospects
```

Les tests de la base de marché complète utilisent un entrepôt Prospect Factory et des facettes fournis à part. Exécutez `npm run test:prospects:data` dans cet environnement.

Le parcours de préparation garde ses résultats dans le CRM pour relecture. La validation et l’envoi relèvent des routes de matching et du service d’envoi existants.
