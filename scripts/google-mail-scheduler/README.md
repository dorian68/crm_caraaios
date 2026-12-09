# Programmation Caraaios

Le CRM réserve une copie figée du message, du destinataire, de la signature et de
la date, puis la confie au service Apps Script par une requête HMAC signée.
Apps Script crée le brouillon Gmail et son déclencheur l'envoie à partir de la
date prévue, même lorsque le CRM et l'ordinateur sont arrêtés.

Deux autorisations Google distinctes existent :

- L'autorisation du service Apps Script lui permet de créer et envoyer ses
  brouillons au nom de `prospection@example.com`.
- L'autorisation OAuth locale du CRM sert notamment à importer ou actualiser la
  signature Gmail. Son renouvellement n'est pas nécessaire pour chaque
  programmation lorsque la signature est déjà importée et le service est actif.

Depuis le 18 novembre 2026, `scheduleReviewedEmail` utilise la signature importée
et vérifie le service Apps Script sans demander de jeton d'accès Gmail local.
Cela ne reconnecte pas l'OAuth local : l'actualisation de la signature peut
toujours demander sa reconnexion. Aucun secret n'est transmis au navigateur.

Avant une réservation, le CRM vérifie toujours le compte et la provenance de la
signature, le service Google autorisé, l'identité expéditrice, le fuseau Paris,
le déclencheur et l'absence de changement de connexion pendant la vérification.
Les contrôles de version, les doublons et les reçus Google restent obligatoires.
Une erreur ne déclenche jamais d'envoi immédiat ni de nouvelle soumission aveugle.

Le swipe utilise le lendemain calendaire à 08:00 Europe/Paris. L'API peut aussi
recevoir `deliveryAt`, une date UTC future explicite dans les 60 prochains jours,
pour une campagne autorisée. Les deux modes sont mutuellement exclusifs.

Pour reprendre un premier message rejeté, l’API de programmation accepte
`correctedAddressRetry` avec `deliveryAt` en semaine. Il faut d’abord vérifier
dans Gmail que le rejet définitif concerne le même fil et l’ancien destinataire.
Fournir ensuite les identifiants CRM `originalDeliveryId`, `dsnActivityId` et
`correctionActivityId`. La carte de reprise doit viser le même contact à son
adresse corrigée dans le CRM. Le CRM garde le reçu d’origine et refuse toute
réservation concurrente pour ce contact. Le reçu Gmail de la reprise est
journalisé séparément dans l’activité commerciale.

Vérification locale (depuis `apps/web`) :

```powershell
node ../../node_modules/vitest/vitest.mjs run src/lib/prospect-email-schedule.test.ts src/app/api/prospect-factory/crm/email-review/synchronization.test.ts
```

Les tests utilisent une base et des réponses Google simulées. Ils n'envoient aucun
message réel. Les tests Apps Script existants se trouvent dans `scheduler.test.mjs`.
