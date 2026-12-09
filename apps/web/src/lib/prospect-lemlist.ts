import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { emailReviewDatabase, EmailReviewError, getEmailReviewCard, validReviewEmail } from "./prospect-email-review-db";
import { addProspectActivity } from "./prospect-factory-crm-db";
import { completeContactName, contactLookupName, normalizedIdentity } from "./prospect-email-source";
import type { LemlistEnrichment } from "./prospect-email-review-contract";

type Row = Record<string, unknown>;
type Input = { name:string; firstName:string; lastName:string; companyName:string; companyDomain:string; linkedinUrl:string; findEmail:boolean; linkedinEnrichment:boolean };
const apiOrigin = "https://api.lemlist.com/api";
export function lemlistStatus() { return {configured:Boolean(process.env.LEMLIST_API_KEY?.trim())}; }
function authorization() {
  const key = process.env.LEMLIST_API_KEY?.trim();
  if (!key) throw new EmailReviewError("La connexion lemlist doit être configurée sur le serveur.","LEMLIST_NOT_CONFIGURED",503);
  return `Basic ${Buffer.from(`:${key}`).toString("base64")}`;
}
function object(value: unknown): Row { return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}; }
function string(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
export function prospectLinkedinUrl(value: unknown) {
  try { const url = new URL(string(value));return url.protocol === "https:" && /^(www\.)?linkedin\.com$/i.test(url.hostname) && /^\/in\/[^/\s]+\/?$/.test(url.pathname) ? `https://www.linkedin.com${url.pathname.replace(/\/$/,"")}` : ""; }
  catch { return ""; }
}
function companyDomain(value: unknown) {
  try { const url = new URL(/^https?:\/\//i.test(string(value)) ? string(value) : `https://${string(value)}`);return url.hostname.includes(".") && !/^(www\.)?(linkedin|facebook|instagram)\.com$/i.test(url.hostname) ? url.hostname.replace(/^www\./,"").toLowerCase() : ""; }
  catch {return "";}
}
function mapJob(row: Row): LemlistEnrichment {
  const state = string(row.state) as LemlistEnrichment["state"];
  const stale = state === "starting" && Date.now()-Date.parse(string(row.created_at))>60_000;
  return {id:string(row.id),state:stale ? "unknown" : state,email:string(row.email),emailStatus:string(row.email_status),linkedin:string(row.linkedin),
    message:stale ? "La soumission doit être vérifiée dans lemlist avant de relancer une recherche." : string(row.message),updatedAt:string(row.updated_at)};
}
function inputForCard(key: string) {
  const card = getEmailReviewCard(key);
  if (["sent","sending","unknown","scheduling","scheduled","schedule_unknown","schedule_failed"].includes(card.state)) throw new EmailReviewError("Les coordonnées de cet e-mail sont figées pendant sa programmation ou son envoi.","EMAIL_ALREADY_SUBMITTED");
  if (card.enrichmentBlocker) throw new EmailReviewError(card.enrichmentBlocker,"LEMLIST_CONTACT_INCOMPLETE",422);
  const contact = emailReviewDatabase().prepare(`SELECT c.*,coalesce(p.commercial_name,p.company_name) AS company_name,
    coalesce(nullif(p.website,''),p.source_website) AS company_website FROM prospect_factory_contacts c
    JOIN prospect_factory_prospects p ON p.id=c.prospect_id WHERE c.id=? AND c.prospect_id=?`).get(card.contactId,card.prospectId) as Row | undefined;
  if (!contact || !completeContactName(string(contact.name))) throw new EmailReviewError("Le champion doit avoir un prénom et un nom complets.","LEMLIST_CONTACT_INCOMPLETE",422);
  const parts = contactLookupName(string(contact.name)).split(/\s+/);
  const input: Input = {name:string(contact.name),firstName:string(contact.first_name) || parts[0],lastName:contactLookupName(string(contact.last_name)) || parts.slice(1).join(" "),
    companyName:string(contact.company_name),companyDomain:companyDomain(contact.company_website),linkedinUrl:prospectLinkedinUrl(contact.linkedin),
    findEmail:!validReviewEmail(card.recipientEmail),linkedinEnrichment:!prospectLinkedinUrl(contact.linkedin)};
  // Coordinates already present are preserved, and never trigger a paid request.
  return {card,contact,input,identityKey:createHash("sha256").update(JSON.stringify([input.name,input.companyName,input.companyDomain,input.linkedinUrl,input.findEmail,input.linkedinEnrichment])).digest("hex")};
}
function providerError(status: number) {
  if (status === 401 || status === 403) return "lemlist refuse la connexion. Vérifiez la clé API et les droits du compte.";
  if (status === 402) return "Le solde de crédits lemlist est insuffisant.";
  if (status === 429) return "La limite de requêtes lemlist est atteinte. Réessayez dans quelques instants.";
  return "lemlist a refusé la recherche. Vérifiez les informations du champion et le solde de crédits.";
}
async function rejectionMessage(response: Response) {
  const detail = await response.text().catch(() => "");
  if (response.status === 402 && /route is available starting \w+ plan/i.test(detail)) return "Votre abonnement lemlist ne donne pas accès à cette route API. lemlist demande un forfait Email Pro ou supérieur.";
  return providerError(response.status);
}
async function providerFetch(url: URL | string, method = "GET") {
  return fetch(url,{method,headers:{Authorization:authorization(),Accept:"application/json"},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(20_000)});
}
function setJob(id: string,state: LemlistEnrichment["state"],message: string,providerId: string | null = null) {
  emailReviewDatabase().prepare("UPDATE prospect_factory_lemlist_enrichments SET state=?,message=?,provider_id=coalesce(?,provider_id),updated_at=? WHERE id=?")
    .run(state,message,providerId,new Date().toISOString(),id);
}
function jobById(id: string) { return emailReviewDatabase().prepare("SELECT * FROM prospect_factory_lemlist_enrichments WHERE id=?").get(id) as Row; }

export async function startLemlistEnrichment(key: string, expectedRevision: string) {
  authorization();
  const {card,input,identityKey} = inputForCard(key);
  if (card.revision !== expectedRevision) throw new EmailReviewError("La carte a changé. Actualisez-la avant la recherche.","EMAIL_VERSION_CONFLICT");
  if (!input.findEmail && !input.linkedinEnrichment) throw new EmailReviewError("Les coordonnées du champion sont déjà renseignées.","LEMLIST_ALREADY_COMPLETE");
  const db = emailReviewDatabase();
  const id = randomUUID();
  const timestamp = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = db.prepare("SELECT * FROM prospect_factory_lemlist_enrichments WHERE contact_id=? AND (identity_key=? OR state IN ('starting','pending','unknown')) ORDER BY created_at DESC LIMIT 1").get(card.contactId,identityKey) as Row | undefined;
    if (existing && existing.state !== "failed") { db.exec("COMMIT");return {job:mapJob(existing),reused:true,card:getEmailReviewCard(key)}; }
    if (existing) db.prepare("DELETE FROM prospect_factory_lemlist_enrichments WHERE id=? AND state='failed'").run(string(existing.id));
    db.prepare(`INSERT INTO prospect_factory_lemlist_enrichments (id,contact_id,prospect_id,identity_key,input_json,state,created_at,updated_at)
      VALUES(?,?,?,?,?,'starting',?,?)`).run(id,card.contactId,card.prospectId,identityKey,JSON.stringify(input),timestamp,timestamp);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK");throw error; }
  const url = new URL(`${apiOrigin}/enrich`);
  for (const field of ["firstName","lastName","companyName","companyDomain","linkedinUrl"] as const) if (input[field]) url.searchParams.set(field,input[field]);
  url.searchParams.set("findEmail",String(input.findEmail));
  url.searchParams.set("linkedinEnrichment",String(input.linkedinEnrichment));
  try {
    const response = await providerFetch(url,"POST");
    if (!response.ok) {
      const uncertain = response.status >= 500;
      setJob(id,uncertain ? "unknown" : "failed",uncertain ? "lemlist n’a pas confirmé la prise en charge. Vérifiez la recherche dans lemlist avant de la relancer." : await rejectionMessage(response));
    } else {
      const result = object(await response.json());
      const providerId = string(result.id ?? result.enrichmentId ?? result._id);
      if (!/^enr_[a-zA-Z0-9_-]{1,160}$/.test(providerId)) setJob(id,"unknown","lemlist a accepté la demande sans fournir d’identifiant exploitable. Vérifiez la recherche dans lemlist.");
      else setJob(id,"pending","Recherche en cours dans lemlist…",providerId);
    }
  } catch {
    // A timeout can occur after lemlist accepted the paid job. Never resubmit it.
    setJob(id,"unknown","La prise en charge doit être vérifiée dans lemlist. Aucune nouvelle recherche n’a été lancée.");
  }
  return {job:mapJob(jobById(id)),reused:false,card:getEmailReviewCard(key)};
}

export function readLemlistResult(value: unknown) {
  const root = object(value);
  const data = object(root.data);
  const email = object(data.find_email ?? data.email);
  const linkedin = object(data.linkedin_enrichment ?? data.linkedin);
  const candidate = string(email.email ?? (typeof data.email === "string" ? data.email : undefined) ?? root.email);
  const status = string(email.status ?? email.verificationStatus ?? email.emailStatus ?? data.emailStatus ?? data.verificationStatus).toLowerCase();
  const verified = email.verified === true || email.isVerified === true;
  const providerState = string(root.enrichmentStatus ?? root.status).toLowerCase();
  return {state:["done","completed","success"].includes(providerState) ? "completed" : ["failed","error"].includes(providerState) ? "failed" : "pending",
    email:email.notFound === true || !validReviewEmail(candidate) ? "" : candidate,
    emailStatus:verified && !status ? "verified" : status || "unverified",
    linkedin:prospectLinkedinUrl(linkedin.linkedinUrl ?? data.linkedinUrl ?? root.linkedinUrl),
    firstName:string(linkedin.firstName),lastName:string(linkedin.lastName),
    companyName:string(linkedin.companyName),companyDomain:companyDomain(linkedin.companyDomain)};
}

export async function refreshLemlistEnrichment(key: string, jobId: string) {
  const card = getEmailReviewCard(key);
  const db = emailReviewDatabase();
  let row = jobById(jobId);
  if (!row || row.contact_id !== card.contactId || row.prospect_id !== card.prospectId) throw new EmailReviewError("Recherche lemlist introuvable pour ce champion.","LEMLIST_NOT_FOUND",404);
  if (mapJob(row).state === "unknown" && row.state === "starting") { setJob(jobId,"unknown",mapJob(row).message);row=jobById(jobId); }
  if (row.state === "pending" && row.provider_id) {
    let response: Response;
    try { response = await providerFetch(`${apiOrigin}/enrich/${encodeURIComponent(string(row.provider_id))}`); }
    catch { throw new EmailReviewError("La recherche continue dans lemlist. Réessayez l’actualisation dans quelques instants.","LEMLIST_UNAVAILABLE",503); }
    if (!response.ok) throw new EmailReviewError(await rejectionMessage(response),"LEMLIST_UNAVAILABLE",503);
    const result = readLemlistResult(await response.json());
    if (result.state === "failed") setJob(jobId,"failed","lemlist n’a pas pu terminer la recherche de coordonnées.");
    if (result.state === "completed") {
      const input = JSON.parse(string(row.input_json)) as Input;
      const currentContact = db.prepare("SELECT * FROM prospect_factory_contacts WHERE id=? AND prospect_id=?").get(card.contactId,card.prospectId) as Row | undefined;
      const differentIdentity = !currentContact || normalizedIdentity(string(currentContact.name)) !== normalizedIdentity(input.name)
        || (result.firstName && result.lastName && normalizedIdentity(`${result.firstName} ${result.lastName}`) !== normalizedIdentity(contactLookupName(input.name)))
        || (result.companyDomain && input.companyDomain && result.companyDomain !== input.companyDomain)
        || (!result.companyDomain && result.companyName && normalizedIdentity(result.companyName) !== normalizedIdentity(input.companyName));
      const emailIsSafe = ["deliverable","valid","verified","safe"].includes(result.emailStatus);
      const message = differentIdentity ? "L’identité ou l’entreprise retournée diffère du champion. Coordonnées conservées à vérifier, sans modifier sa fiche."
        : !result.email && !result.linkedin ? "lemlist n’a trouvé aucune nouvelle coordonnée pour ce champion."
        : result.email && !emailIsSafe ? "Profil disponible. L’adresse trouvée reste à vérifier ; elle n’a pas été ajoutée au destinataire."
        : "Coordonnées retrouvées et enregistrées sur le champion. Les informations déjà renseignées ont été conservées.";
      const timestamp = new Date().toISOString();
      db.exec("BEGIN IMMEDIATE");
      try {
        const changed = db.prepare(`UPDATE prospect_factory_lemlist_enrichments SET state='completed',email=?,email_status=?,linkedin=?,message=?,updated_at=? WHERE id=? AND state='pending'`)
          .run(result.email,differentIdentity ? "identity_mismatch" : result.emailStatus,result.linkedin,message,timestamp,jobId);
        if (Number(changed.changes) && !differentIdentity && currentContact) {
          const nextEmail = string(currentContact.email) || (emailIsSafe ? result.email : "");
          const nextLinkedin = string(currentContact.linkedin) || result.linkedin;
          if (nextEmail !== string(currentContact.email) || nextLinkedin !== string(currentContact.linkedin)) {
            const duplicate = db.prepare(`SELECT 1 FROM prospect_factory_contacts WHERE prospect_id=? AND id<>? AND
              ((?<>'' AND lower(email)=lower(?)) OR (?<>'' AND linkedin=?)) LIMIT 1`).get(card.prospectId,card.contactId,nextEmail,nextEmail,nextLinkedin,nextLinkedin);
            if (duplicate) db.prepare("UPDATE prospect_factory_lemlist_enrichments SET email_status='identity_mismatch',message=? WHERE id=?").run("Ces coordonnées sont déjà attribuées à un autre contact de l’entreprise. Vérifiez le rattachement dans la fiche.",jobId);
            else {
              db.prepare("UPDATE prospect_factory_contacts SET email=nullif(?,''),linkedin=nullif(?,''),updated_at=? WHERE id=? AND prospect_id=?").run(nextEmail,nextLinkedin,timestamp,card.contactId,card.prospectId);
              if (emailIsSafe && result.email) db.prepare("UPDATE prospect_factory_email_reviews SET recipient_email=?,revision=revision+1,updated_at=? WHERE prospect_id=? AND trim(coalesce(recipient_email,''))='' AND review_key=?").run(nextEmail,timestamp,card.prospectId,key);
              db.prepare("UPDATE prospect_factory_prospects SET version=version+1,updated_at=? WHERE id=?").run(timestamp,card.prospectId);
            }
          }
        }
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK");throw error; }
      row = jobById(jobId);
    }
  }
  row = jobById(jobId);
  if (row.state === "completed") {
    // Enrichment is an internal event; it never counts as a commercial contact.
    addProspectActivity(card.prospectId,{type:"enrichment",direction:"internal",contactId:card.contactId!,subject:"Coordonnées recherchées avec lemlist",
      body:string(row.message),actorRole:"DATA_ADMIN",source:"api",idempotencyKey:`lemlist:${jobId}`,metadata:{provider:"lemlist",jobId}});
  }
  return {job:mapJob(row),card:getEmailReviewCard(key)};
}
