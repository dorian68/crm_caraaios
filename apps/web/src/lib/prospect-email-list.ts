import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { emailReviewDatabase, EmailReviewError, getEmailReviewCard } from "./prospect-email-review-db";
import { addProspectActivity } from "./prospect-factory-crm-db";
import { completeContactName, contactLookupName, normalizedIdentity } from "./prospect-email-source";
import { emailListDomain, EmailListParseError, parseEmailList } from "./prospect-email-list-parser";
import type { EmailListCandidate, EmailListSearch, EmailListStatus } from "./prospect-email-list-contract";

type EntryRow = {id:string;name:string;company:string;email:string;domain:string;name_key:string;company_key:string;list_name:string};
const publicDomains = new Set(["gmail.com","googlemail.com","outlook.com","hotmail.com","hotmail.fr","live.fr","live.com","yahoo.com","yahoo.fr","icloud.com","aol.com","orange.fr","wanadoo.fr","free.fr","proton.me","protonmail.com"]);
export function previewEmailList(content:string) {
  try {return parseEmailList(content);}
  catch (error) {if(error instanceof EmailListParseError) throw new EmailReviewError(error.message,"INVALID_EMAIL_LIST",422);throw error;}
}
export function emailListStatus():EmailListStatus {
  const db=emailReviewDatabase();
  const lists=db.prepare("SELECT id,name,entry_count AS entries,created_at AS importedAt FROM prospect_factory_email_lists ORDER BY created_at DESC,id").all() as EmailListStatus["lists"];
  return {totalEntries:lists.reduce((sum,list)=>sum+list.entries,0),lists};
}
export function importEmailList(name:string,content:string) {
  const {entries,preview}=previewEmailList(content);
  const fingerprint=createHash("sha256").update(JSON.stringify(entries.map((entry)=>[entry.name,entry.company,entry.email,entry.domain]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest("hex");
  const db=emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing=db.prepare("SELECT id FROM prospect_factory_email_lists WHERE fingerprint=?").get(fingerprint);
    if(existing) {db.exec("COMMIT");return {id:String(existing.id),idempotent:true,preview,status:emailListStatus()};}
    if(emailListStatus().totalEntries+entries.length>50_000) throw new EmailReviewError("La bibliothèque est limitée à 50 000 adresses.","EMAIL_LIST_FULL",422);
    const id=randomUUID();
    db.prepare("INSERT INTO prospect_factory_email_lists(id,name,fingerprint,entry_count,created_at) VALUES(?,?,?,?,?)").run(id,name.trim(),fingerprint,entries.length,new Date().toISOString());
    const insert=db.prepare("INSERT INTO prospect_factory_email_list_entries(id,list_id,name,company,email,domain,name_key,company_key,source_row) VALUES(?,?,?,?,?,?,?,?,?)");
    for(const entry of entries) insert.run(randomUUID(),id,entry.name,entry.company,entry.email,entry.domain,normalizedIdentity(contactLookupName(entry.name)),normalizedIdentity(entry.company),entry.row);
    db.exec("COMMIT");
    return {id,idempotent:false,preview,status:emailListStatus()};
  } catch(error) {db.exec("ROLLBACK");throw error;}
}
function editableCard(key:string,expectedRevision:string) {
  const card=getEmailReviewCard(key);
  if(card.revision!==expectedRevision) throw new EmailReviewError("La carte a changé. Actualisez-la avant de rechercher une adresse.","EMAIL_VERSION_CONFLICT");
  if(["sent","sending","unknown"].includes(card.state)) throw new EmailReviewError("Les coordonnées d’un e-mail déjà transmis ne peuvent plus être modifiées.","EMAIL_ALREADY_SUBMITTED");
  if(["scheduling","scheduled","schedule_unknown","schedule_failed"].includes(card.state)) throw new EmailReviewError("Annulez la programmation avant de modifier les coordonnées de cet e-mail.","EMAIL_ALREADY_SUBMITTED");
  return card;
}
export function applyEmailListEntry(key:string,expectedRevision:string,entryId:string,actorRole="DATA_ADMIN") {
  const db=emailReviewDatabase();
  db.exec("BEGIN IMMEDIATE");
  let prospectId="";let contactId:string|null=null;let email="";let listName="";
  try {
    const card=editableCard(key,expectedRevision);
    const entry=db.prepare("SELECT e.*,l.name AS list_name FROM prospect_factory_email_list_entries e JOIN prospect_factory_email_lists l ON l.id=e.list_id WHERE e.id=?").get(entryId) as EntryRow|undefined;
    if(!entry) throw new EmailReviewError("Cette adresse n’est plus disponible dans votre liste.","EMAIL_LIST_ENTRY_NOT_FOUND",404);
    if(card.recipientEmail.toLowerCase()===entry.email && card.emailListMatch?.entryId===entry.id) {db.exec("COMMIT");return card;}
    prospectId=card.prospectId;contactId=card.contactId;email=entry.email;listName=entry.list_name;
    const timestamp=new Date().toISOString();
    db.prepare(`INSERT INTO prospect_factory_email_reviews(review_key,prospect_id,state,revision,recipient_email,updated_at)
      VALUES(?,?,?,1,?,?) ON CONFLICT(review_key) DO UPDATE SET recipient_email=excluded.recipient_email,revision=revision+1,updated_at=excluded.updated_at`)
      .run(key,card.prospectId,card.state==="review" ? "review" : "ready",entry.email,timestamp);
    db.prepare(`INSERT INTO prospect_factory_email_list_uses(review_key,entry_id,email,source_name,matched_at)
      VALUES(?,?,?,?,?) ON CONFLICT(review_key) DO UPDATE SET entry_id=excluded.entry_id,email=excluded.email,source_name=excluded.source_name,matched_at=excluded.matched_at`)
      .run(key,entry.id,entry.email,entry.list_name,timestamp);
    if(card.contactId) {
      const duplicate=db.prepare("SELECT 1 FROM prospect_factory_contacts WHERE prospect_id=? AND id<>? AND lower(trim(email))=? LIMIT 1").get(card.prospectId,card.contactId,entry.email);
      // A selected recipient belongs to this card; existing CRM coordinates and
      // duplicate contact records are never silently overwritten or merged.
      if(!duplicate) {
        const changed=db.prepare("UPDATE prospect_factory_contacts SET email=?,updated_at=? WHERE id=? AND prospect_id=? AND trim(coalesce(email,''))=''").run(entry.email,timestamp,card.contactId,card.prospectId);
        if(Number(changed.changes)) db.prepare("UPDATE prospect_factory_prospects SET version=version+1,updated_at=? WHERE id=?").run(timestamp,card.prospectId);
      }
    }
    if(card.state==="failed") db.prepare("DELETE FROM prospect_factory_email_deliveries WHERE review_key=? AND state='failed'").run(key);
    db.exec("COMMIT");
  } catch(error) {db.exec("ROLLBACK");throw error;}
  addProspectActivity(prospectId,{type:"enrichment",direction:"internal",contactId,subject:"Email retrouvé dans une liste personnelle",body:`Adresse : ${email}\nListe : ${listName}`,source:"import",actorRole,idempotencyKey:`email-list:${key}:${entryId}`,metadata:{provider:"email_list",entryId}});
  return getEmailReviewCard(key);
}
const escapeLike=(value:string)=>value.replace(/[\\%_]/g,"\\$&");
export function searchEmailList(key:string,expectedRevision:string,query="",actorRole="DATA_ADMIN"):EmailListSearch & {card:ReturnType<typeof getEmailReviewCard>} {
  const card=editableCard(key,expectedRevision);
  const db=emailReviewDatabase();
  if(!emailListStatus().totalEntries) return {card,candidates:[],total:0,applied:false,message:"Importez d’abord votre liste d’emails."};
  const account=db.prepare("SELECT company_name,commercial_name,website,source_website FROM prospect_factory_prospects WHERE id=?").get(card.prospectId)!;
  const names=[card.companyName,account.company_name,account.commercial_name].filter((value):value is string=>typeof value==="string" && Boolean(value));
  const companies=[...new Set(names.map(normalizedIdentity))];
  const domain=emailListDomain(String(account.website || account.source_website || ""));
  const nameKey=normalizedIdentity(contactLookupName(card.contactName));
  const surname=normalizedIdentity(contactLookupName(card.contactName).split(/\s+/).at(-1) ?? "");
  const placeholders=companies.map(()=>"?").join(",");
  let condition:string;let params:string[];
  if(query.trim()) {
    const term=`%${escapeLike(query.trim().toLowerCase())}%`;
    const queryKey=normalizedIdentity(query);const normalized=`%${escapeLike(queryKey)}%`;
    condition="(lower(e.email) LIKE ? ESCAPE '\\' OR lower(e.name || ' ' || e.company) LIKE ? ESCAPE '\\' OR (?<>'' AND (e.name_key LIKE ? ESCAPE '\\' OR e.company_key LIKE ? ESCAPE '\\')))";
    params=[term,term,queryKey,normalized,normalized];
  } else {
    condition=`(e.name_key=? OR e.company_key IN (${placeholders}) OR (?<>'' AND e.domain=?) OR (?<>'' AND e.email LIKE ? ESCAPE '\\'))`;
    params=[nameKey,...companies,domain,domain,surname.length>=3 ? surname : "",`%${escapeLike(surname)}%`];
  }
  const rows=db.prepare(`SELECT e.*,l.name AS list_name FROM prospect_factory_email_list_entries e JOIN prospect_factory_email_lists l ON l.id=e.list_id WHERE ${condition} ORDER BY l.created_at DESC,e.id`).all(...params) as EntryRow[];
  const matches=rows.map((row):EmailListCandidate=>{
    const sameName=Boolean(nameKey && row.name_key===nameKey && completeContactName(card.contactName) && completeContactName(row.name));
    const sameCompany=Boolean(row.company_key && companies.includes(row.company_key));
    const sameDomain=Boolean(domain && !publicDomains.has(domain) && row.domain===domain);
    const match=sameName && (sameCompany || (!row.company_key && sameDomain)) ? "exact" : sameName ? "name" : sameCompany || sameDomain ? "company" : query.trim() ? "search" : "email";
    return {id:row.id,name:row.name,company:row.company,email:row.email,listName:row.list_name,match,reason:match==="exact" ? "Nom et entreprise concordants" : match==="name" ? "Nom identique · entreprise à confirmer" : match==="company" ? "Même entreprise · personne à confirmer" : match==="email" ? "Nom similaire dans l’adresse · à confirmer" : "Résultat de votre recherche"};
  });
  const rank={exact:0,name:1,company:2,email:3,search:4};
  matches.sort((a,b)=>rank[a.match]-rank[b.match]);
  const seen=new Set<string>();const unique=matches.filter((candidate)=>{if(seen.has(candidate.email)) return false;seen.add(candidate.email);return true;});
  const exact=unique.filter((candidate)=>candidate.match==="exact");
  if(exact.length===1 && !card.recipientEmail && card.contactId) {
    const updated=applyEmailListEntry(key,expectedRevision,exact[0].id,actorRole);
    return {card:updated,candidates:exact,total:unique.length,applied:true,message:`Adresse retrouvée dans « ${exact[0].listName} » et ajoutée au destinataire.`};
  }
  return {card,candidates:unique.slice(0,12),total:unique.length,applied:false,message:!unique.length ? "Aucune adresse correspondante dans votre liste. Essayez une recherche par nom ou entreprise." : card.recipientEmail ? "Une adresse est déjà renseignée. Choisissez un résultat pour la remplacer sur cette carte." : exact.length>1 ? "Plusieurs emails correspondent à ce champion. Choisissez l’adresse à utiliser." : "Confirmez la personne et l’entreprise avant de choisir une adresse."};
}
