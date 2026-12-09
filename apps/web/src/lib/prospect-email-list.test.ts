import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as crm from "./prospect-factory-crm-db";
import { emailReviewDatabase, getEmailReviewCard, reserveEmailDelivery, updateEmailReview } from "./prospect-email-review-db";
import { MAX_EMAIL_LIST_BYTES, parseEmailList } from "./prospect-email-list-parser";
import { applyEmailListEntry, emailListStatus, importEmailList, previewEmailList, searchEmailList } from "./prospect-email-list";
import { GET as listRoute, POST as importRoute } from "@/app/api/prospect-factory/crm/email-review/email-lists/route";
import { POST as searchRoute } from "@/app/api/prospect-factory/crm/email-review/[key]/email-list/route";

const directory=mkdtempSync(join(tmpdir(),"guad-local-email-list-"));
const databasePath=join(directory,"crm.sqlite");
const originalEnvironment={...process.env};
beforeEach(()=>{
  vi.restoreAllMocks();process.env.PROSPECTS_CRM_DB_PATH=databasePath;process.env.ADMIN_ACCESS_TOKEN="local-email-test-admin";process.env.ADMIN_ROLE="DATA_ADMIN";
  crm.closeProspectCrmDatabase();for(const suffix of ["","-wal","-shm"]) rmSync(`${databasePath}${suffix}`,{force:true});
  vi.stubGlobal("fetch",vi.fn(()=>{throw new Error("No enrichment or email provider may be contacted");}));
});
afterEach(()=>{crm.closeProspectCrmDatabase();vi.unstubAllGlobals();vi.restoreAllMocks();});
afterAll(()=>{process.env=originalEnvironment;for(const suffix of ["","-wal","-shm"]) rmSync(`${databasePath}${suffix}`,{force:true});rmdirSync(directory);});
const csv="Prénom;Nom;Entreprise;Email\nAlice;Martin;Acme Caraïbes;alice@acme.test";
function fixture(email:string|null=null) {
  const company=crm.addProspect({warehouseId:`manual:${randomUUID()}`,snapshot:{dedupeKey:randomUUID(),companyName:"Acme Caraïbes",commercialName:"Acme",country:"France",territory:"Guadeloupe",region:null,city:null,vertical:"Conseil",recordOrigin:"manual",sourceUrls:"",leadScore:50,certification:"bronze"},enrichment:{website:"https://acme.test"}});
  const contact=crm.createProspectContact(company.id,{name:"Alice Martin",email});
  const draft=crm.createProspectEmailDraft(company.id,{subject:"Vos bilans partenaires",body:"Bonjour Alice,\n\nComment préparez-vous vos bilans ?\n\nDorian",contactId:contact.id})!;
  return {company,contact,draft,card:getEmailReviewCard(`copywriting:${draft.id}`),db:emailReviewDatabase()};
}
function request(path:string,body?:unknown,authorized=true) {return new NextRequest(`http://localhost${path}`,{method:body===undefined ? "GET" : "POST",headers:{"Content-Type":"application/json",...(authorized ? {"x-admin-token":"local-email-test-admin"} : {})},...(body===undefined ? {} : {body:JSON.stringify(body)})});}

describe("personal email list imports",()=>{
  it.each([
    csv,
    "\uFEFFsep=;\n"+csv,
    "First name,Last name,Company name,Email\nAlice,Martin,Acme Caraïbes,alice@acme.test",
    "Prénom\tNom\tEntreprise\tEmail\nAlice\tMartin\tAcme Caraïbes\talice@acme.test",
    "# Mes contacts\n\n| Nom complet | Entreprise | Email |\n| --- | --- | --- |\n| Alice Martin | Acme Caraïbes | alice@acme.test |",
    JSON.stringify([{firstName:"Alice",lastName:"Martin",companyName:"Acme Caraïbes",email:"alice@acme.test"}])
  ])("accepts common CSV, Excel clipboard, Markdown and JSON contact formats",(content)=>{
    const result=parseEmailList(content);expect(result.entries).toEqual([{name:"Alice Martin",company:"Acme Caraïbes",email:"alice@acme.test",domain:"acme.test",row:expect.any(Number)}]);
  });
  it("preserves quoted separators, escaped quotes and multiline cells",()=>{
    const result=parseEmailList('Nom complet;Entreprise;Email\n"Alice\nMartin";"Acme; \"\"Conseil\"\"";ALICE@acme.test');
    expect(result.entries[0]).toMatchObject({name:"Alice Martin",company:'Acme; "Conseil"',email:"alice@acme.test"});
  });
  it("accepts email-only lists without inventing names or companies",()=>{
    expect(parseEmailList("alice@acme.test\nother@acme.test").entries[0]).toMatchObject({name:"",company:"",email:"alice@acme.test"});
    expect(parseEmailList('["alice@acme.test"]').entries).toHaveLength(1);
  });
  it("reports invalid rows and ignores duplicate emails for the same person",()=>{
    const result=parseEmailList(csv+"\nAlice;Martin;Acme Caraïbes;ALICE@ACME.TEST\nBob;Robert;Acme;not-an-email");
    expect(result.preview).toMatchObject({accepted:1,duplicates:1,rejected:1,issues:[{row:4,reason:expect.any(String)}]});
    expect(()=>parseEmailList("Nom;Email\nAlice;invalid")).toThrow(/Aucune adresse valide/);
  });
  it("refuses oversized, malformed or conflicting inputs before storage",()=>{
    expect(()=>previewEmailList("a".repeat(MAX_EMAIL_LIST_BYTES+1))).toThrow(/volumineux/);
    expect(()=>parseEmailList('Nom;Email\n"Alice;alice@acme.test')).toThrow(/guillemets/);
    expect(()=>parseEmailList("{broken")).toThrow(/JSON/);
    expect(()=>parseEmailList('Email;Work email\nalice@acme.test;bob@acme.test')).toThrow(/Aucune adresse valide/);
  });
  it("previews without creating entries and imports the same content idempotently",()=>{
    fixture();const preview=previewEmailList(csv);expect(preview.preview.accepted).toBe(1);expect(emailListStatus().totalEntries).toBe(0);
    const first=importEmailList("contacts.csv",csv);const second=importEmailList("same-data.csv",csv);
    expect(first.idempotent).toBe(false);expect(second).toMatchObject({id:first.id,idempotent:true});expect(emailListStatus().totalEntries).toBe(1);
    crm.closeProspectCrmDatabase();expect(emailListStatus().lists[0].name).toBe("contacts.csv");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("lookup and selection in the review cards",()=>{
  it("finds one exact identity, fills the recipient and CRM contact while preserving copywriting and commercial metrics",()=>{
    const {card,company,contact,draft,db}=fixture();
    const original=crm.listProspectEmailDrafts(company.id);importEmailList("contacts.csv",csv);
    const result=searchEmailList(card.id,card.revision);
    expect(result).toMatchObject({applied:true,card:{recipientEmail:"alice@acme.test",subject:card.subject,body:card.body,emailListMatch:{name:"contacts.csv"},blockers:[]}});
    expect(crm.listProspectContacts(company.id).find((item)=>item.id===contact.id)?.email).toBe("alice@acme.test");
    expect(crm.listProspectEmailDrafts(company.id)).toEqual(original);expect(crm.listProspectEmailDrafts(company.id)[0].id).toBe(draft.id);
    expect(crm.listProspectActivities(company.id).filter((item)=>item.actionKind==="approach")).toHaveLength(0);
    expect(db.prepare("SELECT count(*) AS n FROM prospect_factory_email_deliveries").get()?.n).toBe(0);expect(fetch).not.toHaveBeenCalled();
    const current=result.card;applyEmailListEntry(current.id,current.revision,current.emailListMatch!.entryId!);
    expect(crm.listProspectActivities(company.id).filter((item)=>item.source==="import")).toHaveLength(1);
  });
  it("requires a choice for two addresses of the same champion",()=>{
    const {card}=fixture();importEmailList("contacts.csv",csv+"\nAlice;Martin;Acme Caraïbes;alice.martin@acme.test");
    const result=searchEmailList(card.id,card.revision);
    expect(result.applied).toBe(false);expect(result.candidates).toHaveLength(2);expect(result.card.recipientEmail).toBe("");
    const choice=result.candidates.find((candidate)=>candidate.email==="alice.martin@acme.test")!;
    expect(applyEmailListEntry(card.id,card.revision,choice.id).recipientEmail).toBe(choice.email);
  });
  it("does not auto-select a namesake with a different company or a colleague from the same company",()=>{
    const {card}=fixture();importEmailList("contacts.csv","Name;Company;Email\nAlice Martin;Other company;alice@other.test\nBob Robert;Acme;bob@acme.test");
    const result=searchEmailList(card.id,card.revision);expect(result.applied).toBe(false);expect(result.card.recipientEmail).toBe("");
    expect(result.candidates.map((candidate)=>candidate.match).sort()).toEqual(["company","name"]);
  });
  it("offers email-only matches for explicit selection and supports manual searches",()=>{
    const {card}=fixture();importEmailList("emails.txt","alice.martin@acme.test\ncontact@unrelated.test");
    const result=searchEmailList(card.id,card.revision);expect(result.applied).toBe(false);expect(result.candidates[0].email).toBe("alice.martin@acme.test");
    const manual=searchEmailList(card.id,card.revision,"unrelated");expect(manual.candidates).toHaveLength(1);expect(manual.candidates[0].email).toBe("contact@unrelated.test");
    expect(searchEmailList(card.id,card.revision,"%_").candidates).toEqual([]);
  });
  it("matches accents, case, account aliases or an official company domain",()=>{
    const {card}=fixture();importEmailList("contacts.csv","Nom complet;Entreprise;Email\nALICE MARTIN;ACME CARAIBES;alice@acme.test");
    expect(searchEmailList(card.id,card.revision).applied).toBe(true);
  });
  it("preserves an existing recipient until explicit selection, and preserves an existing canonical contact email",()=>{
    const {card,company,contact}=fixture("manual@acme.test");importEmailList("contacts.csv",csv);
    const result=searchEmailList(card.id,card.revision);expect(result.applied).toBe(false);expect(result.card.recipientEmail).toBe("manual@acme.test");
    const selected=applyEmailListEntry(card.id,card.revision,result.candidates[0].id);
    expect(selected.recipientEmail).toBe("alice@acme.test");expect(crm.listProspectContacts(company.id).find((item)=>item.id===contact.id)?.email).toBe("manual@acme.test");
  });
  it("preserves edited body, subject and review status when selecting a local address",()=>{
    const {card}=fixture();importEmailList("contacts.csv",csv);
    const reviewed=updateEmailReview(card.id,card.revision,"review");
    const edited=updateEmailReview(card.id,reviewed.revision,"edit",{subject:"Objet relu",body:"Mon texte relu",recipientEmail:"",reviewNote:"À retravailler"});
    expect(searchEmailList(card.id,edited.revision).card).toMatchObject({subject:"Objet relu",body:"Mon texte relu",reviewNote:"À retravailler",state:"review"});
  });
  it("works despite a lemlist plan refusal without contacting any provider",()=>{
    const {card,contact,company,db}=fixture();
    db.prepare(`INSERT INTO prospect_factory_lemlist_enrichments(id,contact_id,prospect_id,identity_key,input_json,state,email,email_status,message,created_at,updated_at) VALUES(?,?,?,?,?,'failed',?,'unverified',?,?,?)`)
      .run(randomUUID(),contact.id,company.id,randomUUID(),JSON.stringify({name:contact.name}),"alice@acme.test","Forfait Email Pro requis",new Date().toISOString(),new Date().toISOString());
    importEmailList("contacts.csv",csv);const current=getEmailReviewCard(card.id);const result=searchEmailList(card.id,current.revision);
    expect(result.card.recipientEmail).toBe("alice@acme.test");expect(result.card.blockers).toEqual([]);expect(result.card.enrichment?.state).toBe("failed");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("prevents stale or submitted card mutations",()=>{
    const {card}=fixture("alice@acme.test");importEmailList("contacts.csv",csv);
    expect(()=>searchEmailList(card.id,"f".repeat(64))).toThrow(/changé/);
    reserveEmailDelivery(card.id,card.revision,"dorian@example.test","DATA_ADMIN");
    expect(()=>searchEmailList(card.id,getEmailReviewCard(card.id).revision)).toThrow(/déjà transmis/);
  });
  it("reports an empty library or a missing result without changing the card",()=>{
    const {card}=fixture();expect(searchEmailList(card.id,card.revision).message).toMatch(/Importez/);
    importEmailList("other.csv","Name;Company;Email\nBob Robert;Other;bob@other.test");
    expect(searchEmailList(card.id,card.revision)).toMatchObject({applied:false,total:0,candidates:[]});
    expect(getEmailReviewCard(card.id).revision).toBe(card.revision);
  });
});

describe("authenticated local email APIs",()=>{
  it("guards imports and searches with role, origin and payload validation",async()=>{
    const {card}=fixture();const root="/api/prospect-factory/crm/email-review/email-lists";
    expect((await listRoute(request(root,undefined,false))).status).toBe(401);
    expect((await importRoute(request(root,{action:"import",name:"contacts.csv",content:csv},false))).status).toBe(401);
    const cross=request(root,{action:"import",name:"contacts.csv",content:csv});cross.headers.set("origin","https://other.test");
    expect((await importRoute(cross)).status).toBe(403);
    const oversized=request(root,{action:"import",name:"contacts.csv",content:csv});oversized.headers.set("content-length","900001");
    expect((await importRoute(oversized)).status).toBe(413);
    expect((await importRoute(request(root,{action:"import",name:"contacts.csv",content:"invalid"}))).status).toBe(422);
    const params={params:Promise.resolve({key:card.id})};
    expect((await searchRoute(request(root,{action:"search",expectedRevision:card.revision},false),params)).status).toBe(401);
    expect(emailListStatus().totalEntries).toBe(0);expect(fetch).not.toHaveBeenCalled();
  });
  it("previews, imports and searches through the real route handlers",async()=>{
    const {card}=fixture();const root="/api/prospect-factory/crm/email-review/email-lists";
    const preview=await importRoute(request(root,{action:"preview",name:"contacts.csv",content:csv}));expect(preview.status).toBe(200);expect(emailListStatus().totalEntries).toBe(0);
    expect((await importRoute(request(root,{action:"import",name:"contacts.csv",content:csv}))).status).toBe(200);
    const result=await searchRoute(request(root,{action:"search",expectedRevision:card.revision}),{params:Promise.resolve({key:card.id})});
    expect(result.status).toBe(200);expect(await result.json()).toMatchObject({applied:true,card:{recipientEmail:"alice@acme.test"}});expect(fetch).not.toHaveBeenCalled();
  });
});
