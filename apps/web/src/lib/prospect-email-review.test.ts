import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as crm from "./prospect-factory-crm-db";
import { emailReviewDatabase, findEmailDelivery, getEmailReviewCard, listEmailReviewCards, listSignedEmailPreparationsForBatch, recordEmailReviewPreparation, reserveEmailDelivery, resolveEmailDelivery, updateEmailReview } from "./prospect-email-review-db";
import { beginGmailConnection, decryptGmailToken, encryptGmailToken, finishGmailConnection, GMAIL_SETTINGS_SCOPE, GMAIL_SEND_SCOPE, gmailConnectionStatus, gmailRawMessage, syncGmailSignature, verifyGmailState } from "./prospect-gmail";
import { cleanGmailSignature } from "./prospect-email-signature";
import { sendReviewedEmail } from "./prospect-email-review-service";
import { GET as listQueue } from "@/app/api/prospect-factory/crm/email-review/route";
import { POST as postEmail, PATCH as patchEmail } from "@/app/api/prospect-factory/crm/email-review/[key]/route";
import { POST as syncSignature } from "@/app/api/prospect-factory/crm/email-review/gmail/signature/route";
import { POST as restoreEmailSelection } from "@/app/api/prospect-factory/crm/email-review/restore/route";
import { reserveEmailSchedule } from "./prospect-email-schedule-db";

const directory = mkdtempSync(join(tmpdir(),"guad-email-review-"));
const databasePath = join(directory,"crm.sqlite");
const environment = process.env as Record<string,string | undefined>;
beforeEach(() => {
  vi.restoreAllMocks();
  environment.PROSPECTS_CRM_DB_PATH=databasePath;
  environment.ADMIN_ACCESS_TOKEN="email-review-test-token";
  environment.ADMIN_SESSION_SECRET="email-review-test-secret-with-sufficient-entropy";
  environment.ADMIN_ROLE="DATA_ADMIN";
  environment.GMAIL_CLIENT_ID="test-client";
  environment.GMAIL_CLIENT_SECRET="test-secret";
  delete environment.GMAIL_TOKEN_ENCRYPTION_KEY;
  delete environment.GMAIL_REDIRECT_URI;
  crm.closeProspectCrmDatabase();
  for (const suffix of ["","-wal","-shm"]) rmSync(`${databasePath}${suffix}`,{force:true});
  vi.stubGlobal("fetch",vi.fn(() => { throw new Error("Unexpected external request in test"); }));
});
afterEach(() => { vi.unstubAllGlobals();vi.restoreAllMocks(); });
afterAll(() => { crm.closeProspectCrmDatabase();for (const suffix of ["","-wal","-shm"]) rmSync(`${databasePath}${suffix}`,{force:true});rmdirSync(directory); });
function fixture(email: string | null = "alice@example.test") {
  const company = crm.addProspect({warehouseId:`manual:${randomUUID()}`,snapshot:{dedupeKey:randomUUID(),companyName:"Acme Caraïbes",commercialName:null,country:"France",territory:"Guadeloupe",region:null,city:null,vertical:"Conseil",recordOrigin:"manual",sourceUrls:"",leadScore:50,certification:"bronze"}});
  const contact = crm.createProspectContact(company.id,{name:"Alice Martin",email});
  const draft = crm.createProspectEmailDraft(company.id,{subject:"Votre bilan mensuel",body:"Bonjour Alice,\n\nComment préparez-vous votre bilan ?\n\nDorian",contactId:contact.id})!;
  const card = getEmailReviewCard(`copywriting:${draft.id}`);
  return {company,contact,draft,card};
}
function connect(signature={html:"",text:""}) {
  const timestamp=new Date().toISOString();
  emailReviewDatabase().prepare("INSERT INTO prospect_factory_gmail_connection(id,email,refresh_token_encrypted,connected_at,signature_html,signature_text,signature_synced_at,granted_scopes) VALUES(1,?,?,?,?,?,?,?)")
    .run("dorian@example.test",encryptGmailToken("test-refresh-token"),timestamp,signature.html,signature.text,timestamp,`${GMAIL_SEND_SCOPE} ${GMAIL_SETTINGS_SCOPE}`);
}
function provider(send: () => Promise<Response> = async () => Response.json({id:"gmail-message-1"})) {
  return vi.mocked(fetch).mockImplementation(async (url) => {
    if (String(url) === "https://oauth2.googleapis.com/token") return Response.json({access_token:"test-access-token"});
    if (String(url).endsWith("/messages/send")) return send();
    throw new Error("Unexpected provider endpoint");
  });
}
function request(key: string, body: unknown, method="POST", authorized=true) {
  return new NextRequest(`http://localhost/api/prospect-factory/crm/email-review/${encodeURIComponent(key)}`,{method,headers:{"Content-Type":"application/json",...(authorized ? {"x-admin-token":"email-review-test-token"} : {})},body:JSON.stringify(body)});
}
describe("email review queue and delivery",() => {
  it("lists a manual signed preparation in its batch only while it matches the current draft", () => {
    const { card, company } = fixture();
    const batchId = randomUUID();
    const reviewed = updateEmailReview(card.id, card.revision, "review");
    const prepared = recordEmailReviewPreparation(reviewed.id, reviewed.revision, {
      batchId, checkedAt: "2026-12-09T14:00:00Z", senderEmail: "dorian@example.test",
      signal: { fact: "Publication d’un nouveau service", url: "https://example.test/services", publishedAt: null },
      address: { url: "https://example.test/contact", observedAt: null },
    }, { html: "<div>Dorian</div>", text: "Dorian" });
    expect(listSignedEmailPreparationsForBatch(batchId).get(company.id)?.id).toBe(card.id);
    expect(listSignedEmailPreparationsForBatch(randomUUID()).size).toBe(0);
    updateEmailReview(prepared.id, prepared.revision, "review", {
      subject: prepared.subject, recipientEmail: prepared.recipientEmail,
      body: "Bonjour Alice,\n\nQuand le bilan est-il partagé ?\n\nDorian", reviewNote: prepared.reviewNote,
    });
    expect(listSignedEmailPreparationsForBatch(batchId).size).toBe(0);
  });

  it("restores a selection without sending, changing its content or touching unselected messages",async()=>{
    const first=fixture();const second=fixture("thomas@example.test");const other=fixture("camille@example.test");
    const review=[first,second,other].map(({card})=>updateEmailReview(card.id,card.revision,"review"));
    const selected=review.slice(0,2);
    const response=await restoreEmailSelection(request("restore",{cards:selected.map(card=>({id:card.id,expectedRevision:card.revision}))}));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const {results}=await response.json();
    expect(results).toHaveLength(2);
    for(const [index,result] of results.entries()) {
      expect(result).toMatchObject({ok:true,id:selected[index].id,card:{state:"ready",subject:selected[index].subject,body:selected[index].body,recipientEmail:selected[index].recipientEmail}});
      expect(getEmailReviewCard(result.id).state).toBe("ready");
    }
    expect(getEmailReviewCard(review[2].id)).toEqual(review[2]);
    expect(fetch).not.toHaveBeenCalled();
    expect(emailReviewDatabase().prepare("SELECT COUNT(*) AS n FROM prospect_factory_email_deliveries").get()).toEqual({n:0});
    expect(emailReviewDatabase().prepare("SELECT COUNT(*) AS n FROM prospect_factory_email_schedules").get()).toEqual({n:0});
  });
  it("reports conflicts and non-review messages separately while restoring the remaining selection",async()=>{
    const first=fixture();const second=fixture("second@example.test");const third=fixture("third@example.test");
    const valid=updateEmailReview(first.card.id,first.card.revision,"review");
    const stale=updateEmailReview(second.card.id,second.card.revision,"review");
    const edited=updateEmailReview(stale.id,stale.revision,"edit",{subject:"Objet révisé",body:stale.body,recipientEmail:stale.recipientEmail});
    reserveEmailSchedule(third.card.id,third.card.revision,{email:"dorian@example.test",signature:{html:"",text:""}},"2099-01-01T07:00:00.000Z","DATA_ADMIN");
    const frozen=getEmailReviewCard(third.card.id);
    const selected=[stale,valid,frozen];
    const response=await restoreEmailSelection(request("restore",{cards:selected.map(card=>({id:card.id,expectedRevision:card.revision}))}));
    expect(response.status).toBe(200);
    expect((await response.json()).results).toMatchObject([
      {id:stale.id,ok:false,code:"EMAIL_VERSION_CONFLICT",card:{state:"review",revision:edited.revision,subject:"Objet révisé"}},
      {id:valid.id,ok:true,card:{state:"ready"}},
      {id:frozen.id,ok:false,code:"EMAIL_REVIEW_STATE_CHANGED",card:{state:frozen.state}}
    ]);
    expect(getEmailReviewCard(stale.id)).toEqual(edited);
    expect(getEmailReviewCard(frozen.id)).toEqual(frozen);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects an unauthorized or cross-origin selection before making changes",async()=>{
    const {card}=fixture();const review=updateEmailReview(card.id,card.revision,"review");
    const payload={cards:[{id:review.id,expectedRevision:review.revision}]};
    expect((await restoreEmailSelection(request("restore",payload,"POST",false))).status).toBe(401);
    const crossOrigin=request("restore",payload);crossOrigin.headers.set("origin","https://another.example.test");
    expect((await restoreEmailSelection(crossOrigin)).status).toBe(403);
    expect(getEmailReviewCard(review.id)).toEqual(review);
  });
  it.each(["empty","duplicate","oversized","invalid revision"])("rejects an invalid bulk selection (%s) before making changes",async(kind)=>{
    const {card}=fixture();const review=updateEmailReview(card.id,card.revision,"review");
    const item={id:review.id,expectedRevision:review.revision};
    const cards=kind==="empty" ? [] : kind==="duplicate" ? [item,item] : kind==="oversized" ? Array.from({length:101},()=>item) : [{...item,expectedRevision:"invalid"}];
    expect((await restoreEmailSelection(request("restore",{cards}))).status).toBe(422);
    expect(getEmailReviewCard(review.id)).toEqual(review);
  });
  it("adds saved company research identically to single-card and queue reads without altering content or revision",()=>{
    const {card,company}=fixture();
    const db=emailReviewDatabase();
    db.prepare("UPDATE prospect_factory_prospects SET business_summary=? WHERE id=?").run("Ancienne activité à vérifier.",company.id);
    crm.addProspectActivity(company.id,{type:"note",subject:"Analyse stratégique — Acme — 2026-10-14 (2/3)",body:"## 8. Ciblage\n[F] Alice est KAM.",occurredAt:"2026-10-14T10:00:00.000Z",actorRole:"DATA_ADMIN"});
    crm.addProspectActivity(company.id,{type:"note",subject:"Analyse stratégique — Acme — 2026-10-14 (1/3)",body:"## 1. Brief exécutif et décision\n\n[F] Acme fabrique des équipements industriels et assure leur maintenance. [S1](https://acme.test/)\n[D] Préparer une revue de compte.",occurredAt:"2026-10-14T10:00:00.000Z",actorRole:"DATA_ADMIN"});
    const current=getEmailReviewCard(card.id);
    expect(current.companySummary).toBe("Acme fabrique des équipements industriels et assure leur maintenance.");
    expect(current).toEqual(listEmailReviewCards()[0]);
    expect(current).toMatchObject({revision:card.revision,subject:card.subject,body:card.body,recipientEmail:card.recipientEmail,state:card.state});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps company context out of a scheduled email snapshot and its revision when research changes",()=>{
    const {card,company}=fixture();const db=emailReviewDatabase();
    db.prepare("UPDATE prospect_factory_prospects SET business_summary=? WHERE id=?").run("Fabricant de machines industrielles.",company.id);
    reserveEmailSchedule(card.id,card.revision,{email:"dorian@example.test",signature:{html:"",text:""}},"2099-01-01T07:00:00.000Z","DATA_ADMIN");
    const before=getEmailReviewCard(card.id);
    const payload=db.prepare("SELECT payload_json FROM prospect_factory_email_schedules WHERE review_key=?").get(card.id);
    db.prepare("UPDATE prospect_factory_prospects SET business_summary=? WHERE id=?").run("Fabricant de machines et fournisseur de pièces.",company.id);
    const after=getEmailReviewCard(card.id);
    expect(after.companySummary).toBe("Fabricant de machines et fournisseur de pièces.");
    expect(after).toMatchObject({revision:before.revision,body:before.body,subject:before.subject,recipientEmail:before.recipientEmail,state:before.state});
    expect(db.prepare("SELECT payload_json FROM prospect_factory_email_schedules WHERE review_key=?").get(card.id)).toEqual(payload);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("keeps missing company research empty instead of substituting the sales angle",()=>{
    const {card}=fixture();
    expect(getEmailReviewCard(card.id).companySummary).toBeNull();
    expect(listEmailReviewCards()[0].companySummary).toBeNull();
  });
  it("returns the same complete single card as the queue for copywriting, imported source and outreach",()=>{
    const copy=fixture();const source=fixture("source@example.test");const outreach=fixture("outreach@example.test");
    const db=emailReviewDatabase();
    const sourceId=randomUUID();const outreachId=randomUUID();const timestamp=new Date().toISOString();
    const metadata={number:1,company:source.company.snapshot.companyName,contact:source.contact.name,subject:"Source subject",p4:"Source P4",p5:"Source P5",evidence:"Verified evidence",attention:["Identity to verify"],context:"Source context",sources:[{title:"Reference",url:"https://example.test"}],blocked:"",identityWarning:true};
    db.prepare(`INSERT INTO prospect_factory_email_source_cards(id,source_key,entry_number,source_name,source_hash,prospect_id,contact_id,contact_name,subject,p4_body,p5_body,metadata_json,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sourceId,"test-source",1,"source.md","test-hash",source.company.id,source.contact.id,source.contact.name,metadata.subject,metadata.p4,metadata.p5,JSON.stringify(metadata),timestamp,timestamp);
    db.exec("CREATE TABLE prospect_factory_outreach_drafts(id TEXT,prospect_id TEXT,contact_id TEXT,subject TEXT,body TEXT,angle TEXT,contact_name TEXT,contact_title TEXT,version INTEGER,updated_at TEXT,channel TEXT,status TEXT)");
    db.prepare("INSERT INTO prospect_factory_outreach_drafts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(outreachId,outreach.company.id,outreach.contact.id,"Outreach subject","Outreach body","Campagne B",outreach.contact.name,"KAM",3,"2099-01-01T10:00:00.000Z","email","ready");
    const edited=updateEmailReview(copy.card.id,copy.card.revision,"edit",{subject:"Edited subject",body:"Edited body",recipientEmail:"edited@example.test",reviewNote:"Reviewed override"});
    const cards=listEmailReviewCards();
    expect(cards).toHaveLength(3);
    for(const key of [edited.id,`source:${sourceId}`,`outreach:${outreachId}`]) expect(getEmailReviewCard(key)).toEqual(cards.find(card=>card.id===key));
    expect(getEmailReviewCard(source.card.id).blockers).toContain("Une version V4 de ce message est disponible dans la file");
    expect(getEmailReviewCard(`source:${sourceId}`).blockers).toContain("Identité ou rattachement signalé à vérifier dans le document source");
    expect(()=>getEmailReviewCard("copywriting:' OR 1=1 --")).toThrow(/plus disponible/);
  });
  it.each(["delivery","schedule"] as const)("keeps single-card and queue fallbacks identical after deleting a %s source",(kind)=>{
    const {card,draft}=fixture();
    if(kind==="delivery") reserveEmailDelivery(card.id,card.revision,"dorian@example.test","DATA_ADMIN");
    else reserveEmailSchedule(card.id,card.revision,{email:"dorian@example.test",signature:{html:"<b>Dorian</b>",text:"Dorian"}},"2099-01-01T07:00:00.000Z","DATA_ADMIN");
    emailReviewDatabase().prepare("DELETE FROM prospect_factory_email_drafts WHERE id=?").run(draft.id);
    expect(getEmailReviewCard(card.id)).toEqual(listEmailReviewCards()[0]);
    expect(getEmailReviewCard(card.id)).toMatchObject({id:card.id,subject:card.subject,body:card.body,recipientEmail:card.recipientEmail});
  });
  it.each([false,true])("single-card reads still find other reservations for the same champion or email (different contact: %s)",(differentContact)=>{
    const {card,company,contact}=fixture();
    const nextContact=differentContact ? crm.createProspectContact(company.id,{name:"Alice Dupont",email:"different@example.test"}) : contact;
    const second=crm.createProspectEmailDraft(company.id,{subject:"Second message",body:"Second body",contactId:nextContact.id})!;
    const edited=updateEmailReview(`copywriting:${second.id}`,getEmailReviewCard(`copywriting:${second.id}`).revision,"edit",{subject:"Second message",body:"Second body",recipientEmail:card.recipientEmail});
    const review=updateEmailReview(edited.id,edited.revision,"review");
    reserveEmailSchedule(card.id,card.revision,{email:"dorian@example.test",signature:{html:"",text:""}},"2099-01-01T07:00:00.000Z","DATA_ADMIN");
    const blocked=getEmailReviewCard(review.id);
    expect(blocked.blockers).toContain("Un e-mail a déjà été transmis ou programmé pour ce champion : vérifiez l’historique avant un nouveau premier contact");
    expect(blocked).toEqual(listEmailReviewCards().find(item=>item.id===review.id));
    expect(()=>reserveEmailSchedule(blocked.id,blocked.revision,{email:"dorian@example.test",signature:{html:"",text:""}},"2099-01-01T07:00:00.000Z","DATA_ADMIN")).toThrow();
  });
  it("reads canonical outreach and versioned copywriting, offering the latest message for each contact",() => {
    const {company,contact,card}=fixture();
    const db=emailReviewDatabase();
    db.exec(`CREATE TABLE prospect_factory_outreach_drafts(id TEXT,prospect_id TEXT,contact_id TEXT,subject TEXT,body TEXT,angle TEXT,contact_name TEXT,contact_title TEXT,version INTEGER,updated_at TEXT,channel TEXT,status TEXT)`);
    const id=randomUUID();
    db.prepare("INSERT INTO prospect_factory_outreach_drafts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)").run(id,company.id,contact.id,"Bilan récent","Contenu récent","Campagne B",contact.name,"KAM",1,"2099-01-01T10:00:00.000Z","email","draft");
    expect(listEmailReviewCards()).toEqual([expect.objectContaining({id:`outreach:${id}`,recipientEmail:"alice@example.test",subject:"Bilan récent",context:"Campagne B"})]);
    expect(getEmailReviewCard(card.id).subject).toBe("Votre bilan mensuel");
  });
  it("persists the backlog and editable overrides without changing the original copy or recording an approach",() => {
    const {card,company,draft}=fixture(null);
    const original=crm.listProspectEmailDrafts(company.id);
    const reviewed=updateEmailReview(card.id,card.revision,"review");
    const edited=updateEmailReview(card.id,reviewed.revision,"edit",{recipientEmail:"alice@example.test",subject:"Objet amélioré",body:"Texte relu",reviewNote:"Valider le périmètre"});
    expect(edited).toMatchObject({state:"review",recipientEmail:"alice@example.test",subject:"Objet amélioré",blockers:[]});
    expect(crm.listProspectEmailDrafts(company.id)).toEqual(original);
    expect(crm.listProspectEmailDrafts(company.id)[0].id).toBe(draft.id);
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toHaveLength(0);
    expect(updateEmailReview(card.id,edited.revision,"ready").state).toBe("ready");
    expect(() => updateEmailReview(card.id,card.revision,"edit",{recipientEmail:"alice@example.test",subject:"Ancien",body:"Texte"})).toThrow(/changé/);
  });
  it("keeps an explicitly deferred message in the backlog when a newer draft appears for the same contact",() => {
    const {card,company,contact}=fixture();
    updateEmailReview(card.id,card.revision,"review");
    const newer=crm.createProspectEmailDraft(company.id,{subject:"Nouvelle approche",body:"Autre proposition à relire",contactId:contact.id})!;
    emailReviewDatabase().prepare("UPDATE prospect_factory_email_drafts SET updated_at='2099-01-01T10:00:00.000Z' WHERE id=?").run(newer.id);
    expect(listEmailReviewCards()).toEqual(expect.arrayContaining([
      expect.objectContaining({id:card.id,state:"review"}),
      expect.objectContaining({id:`copywriting:${newer.id}`,state:"ready"})
    ]));
  });
  it("blocks missing addresses and a missing mailbox before any external submission",async () => {
    const {card}=fixture(null);
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_INCOMPLETE"});
    const complete=updateEmailReview(card.id,card.revision,"edit",{subject:card.subject,body:card.body,recipientEmail:"alice@example.test"});
    await expect(sendReviewedEmail(card.id,complete.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"GMAIL_NOT_CONNECTED"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("sends once and records the actual recipient, content and contact in the CRM activity",async () => {
    const {card,company,contact}=fixture();connect();const mock=provider();
    const result=await sendReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    expect(result.alreadySent).toBe(false);
    expect(result.delivery).toMatchObject({state:"sent",providerMessageId:"gmail-message-1"});
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toEqual([expect.objectContaining({type:"email",direction:"outbound",contactId:contact.id,subject:card.subject,body:card.body,metadata:expect.objectContaining({recipient_email:"alice@example.test",provider_message_id:"gmail-message-1"})})]);
    expect(crm.getProspect(company.id)?.qualification.status).toBe("contacted");
    expect((await sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).alreadySent).toBe(true);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith("/messages/send"))).toHaveLength(1);
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toHaveLength(1);
  });
  it("reserves concurrent validations so only one provider request can run",async () => {
    const {card}=fixture();connect();
    let release!: (value:Response) => void;
    let started!: () => void;
    const entered=new Promise<void>((resolve) => {started=resolve;});
    const mock=provider(async () => {started();return new Promise<Response>((resolve) => {release=resolve;});});
    const first=sendReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    await entered;
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_ALREADY_SUBMITTED"});
    release(Response.json({id:"gmail-single"}));await first;
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith("/messages/send"))).toHaveLength(1);
  });
  it("keeps an uncertain result locked, without a false activity or automatic retry",async () => {
    const {card,company}=fixture();connect();const mock=provider(async () => {throw new TypeError("Network lost");});
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SEND_UNCERTAIN"});
    expect(findEmailDelivery(card.id)?.state).toBe("unknown");
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toHaveLength(0);
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_ALREADY_SUBMITTED"});
    expect(() => updateEmailReview(card.id,card.revision,"review")).toThrow(/transmis/);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith("/messages/send"))).toHaveLength(1);
  });
  it("allows a deliberate retry after a definitive rejection and logs only the accepted send",async () => {
    const {card,company}=fixture();connect();provider(async () => Response.json({error:{code:429}},{status:429}));
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SEND_REJECTED"});
    expect(findEmailDelivery(card.id)?.state).toBe("failed");
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toHaveLength(0);
    provider();await sendReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toHaveLength(1);
  });
  it.each(["sent","not_sent"] as const)("resolves an uncertain outcome only after an explicit user verification (%s)",async (outcome) => {
    const {card,company}=fixture();connect();provider(async()=>{throw new Error("Connection interrupted");});
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SEND_UNCERTAIN"});
    const delivery=findEmailDelivery(card.id)!;
    expect(()=>resolveEmailDelivery(card.id,randomUUID(),outcome)).toThrow(/changé/);
    expect(resolveEmailDelivery(card.id,delivery.id,outcome).state).toBe(outcome === "sent" ? "sent" : "failed");
    const activities=crm.listProspectActivities(company.id).filter((activity)=>activity.actionKind === "approach");
    expect(activities).toHaveLength(outcome === "sent" ? 1 : 0);
    if(outcome === "sent") expect(activities[0].metadata.delivery_confirmation).toBe("user_verified_in_gmail");
  });
  it("recovers a journal failure using the saved provider receipt without sending again",async () => {
    const {card,company}=fixture();connect();const mock=provider();
    vi.spyOn(crm,"addProspectActivity").mockImplementationOnce(() => {throw new Error("Temporary journal failure");});
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toThrow("Temporary journal failure");
    expect(findEmailDelivery(card.id)).toMatchObject({state:"sent",activityId:null,providerMessageId:"gmail-message-1"});
    await sendReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    expect(findEmailDelivery(card.id)?.activityId).toBeTruthy();
    expect(crm.listProspectActivities(company.id).filter((activity) => activity.actionKind === "approach")).toHaveLength(1);
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith("/messages/send"))).toHaveLength(1);
  });
  it("retains the exact sent snapshot when the source is edited or removed",async () => {
    const {card,company,draft}=fixture();connect();provider();await sendReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    crm.appendProspectEmailDraftVersion(company.id,draft.id,{expectedVersion:1,content:{subject:"Objet ultérieur",body:"Brouillon ultérieur",contactId:card.contactId}});
    expect(getEmailReviewCard(card.id)).toMatchObject({subject:card.subject,body:card.body,state:"sent"});
    emailReviewDatabase().prepare("DELETE FROM prospect_factory_email_drafts WHERE id=?").run(draft.id);
    expect(listEmailReviewCards()).toEqual([expect.objectContaining({id:card.id,subject:card.subject,body:card.body,state:"sent"})]);
  });
  it("rejects a changed contact or message before provider submission",async () => {
    const {card,company,contact}=fixture();connect();
    crm.updateProspectContact(company.id,contact.id,{email:"new@example.test"});
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_VERSION_CONFLICT"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("authenticates reads and actions and rejects forged requests",async () => {
    const {card}=fixture();
    expect((await listQueue(new NextRequest("http://localhost/api/prospect-factory/crm/email-review"))).status).toBe(401);
    const context={params:Promise.resolve({key:card.id})};
    expect((await postEmail(request(card.id,{expectedRevision:card.revision},"POST",false),context)).status).toBe(401);
    expect((await patchEmail(request(card.id,{expectedRevision:card.revision,action:"edit",content:{subject:"Hi\r\nBcc: someone@example.test",body:"X",recipientEmail:"a@example.test"}},"PATCH"),context)).status).toBe(422);
    const crossOrigin=request(card.id,{expectedRevision:card.revision});crossOrigin.headers.set("origin","https://attacker.test");
    expect((await postEmail(crossOrigin,context)).status).toBe(403);
    expect((await syncSignature(request("gmail/signature",{},"POST",false))).status).toBe(401);
    expect((await syncSignature(crossOrigin)).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});
describe("Gmail connection and MIME",() => {
  it("encrypts credentials and binds signed state to its initiator with a distinct PKCE verifier",() => {
    const encrypted=encryptGmailToken("credential-must-never-be-plaintext");
    expect(encrypted).not.toContain("credential-must-never-be-plaintext");expect(decryptGmailToken(encrypted)).toBe("credential-must-never-be-plaintext");
    const start=beginGmailConnection("http://localhost","session:test");
    const url=new URL(start.url);const state=url.searchParams.get("state");
    const verifier=verifyGmailState(start.cookie,state,"session:test");
    expect(verifier).not.toBe(state);expect(url.searchParams.get("code_challenge")).not.toBe(verifier);
    expect(verifyGmailState(start.cookie,state,null)).toBe(verifier);
    expect(() => verifyGmailState(start.cookie,state,"session:other")).toThrow(/expiré/);
    expect(() => verifyGmailState(`${start.cookie}tampered`,state,null)).toThrow(/vérifiée/);
    expect(() => verifyGmailState(start.cookie,"wrong-state",null)).toThrow(/expiré/);
    expect(() => verifyGmailState(undefined,state,null)).toThrow(/expiré/);
    expect(url.searchParams.get("scope")?.split(" ")).toContain(GMAIL_SETTINGS_SCOPE);
    connect();expect(gmailConnectionStatus()).toMatchObject({configured:true,connected:true,email:"dorian@example.test",signature:{html:"",text:"",needsReconnect:false}});
  });
  it("encodes accented subjects, line breaks and message text without introducing headers",() => {
    const {card}=fixture();connect();
    const delivery=reserveEmailDelivery(card.id,card.revision,"dorian@example.test","DATA_ADMIN").delivery;
    const encoded=gmailRawMessage({...delivery,subject:"Échanges à propos de votre activité — résumé",body:"Bonjour,\n\nÀ bientôt !"});
    const raw=Buffer.from(encoded,"base64url").toString("utf8");
    expect(raw).toContain("To: alice@example.test\r\n");expect(raw).toContain("Subject: =?UTF-8?B?");
    expect(Buffer.from(raw.split("\r\n\r\n")[1].replace(/\r\n/g,""),"base64").toString("utf8")).toBe("Bonjour,\r\n\r\nÀ bientôt !");
    expect(() => gmailRawMessage({...delivery,recipientEmail:"alice@example.test\r\nBcc:other@example.test"})).toThrow(/destinataire/);
  });
  it("migrates an existing mailbox without losing its encrypted credential and requires signature permission before sending",async()=>{
    const db=crm.getProspectCrmDatabase();
    db.exec("CREATE TABLE prospect_factory_gmail_connection(id INTEGER PRIMARY KEY,email TEXT NOT NULL,refresh_token_encrypted TEXT NOT NULL,connected_at TEXT NOT NULL)");
    const encrypted=encryptGmailToken("existing-refresh-token");
    db.prepare("INSERT INTO prospect_factory_gmail_connection VALUES(1,?,?,?)").run("dorian@example.test",encrypted,new Date().toISOString());
    expect(gmailConnectionStatus()).toMatchObject({connected:true,signature:{needsReconnect:true}});
    expect(db.prepare("SELECT refresh_token_encrypted FROM prospect_factory_gmail_connection").get()).toEqual({refresh_token_encrypted:encrypted});
    const {card}=fixture();
    await expect(sendReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"GMAIL_SIGNATURE_RECONNECT_REQUIRED"});
    expect(findEmailDelivery(card.id)).toBeNull();expect(fetch).not.toHaveBeenCalled();
  });
  it("imports the signature of the authenticated sending address during OAuth without sending a message",async()=>{
    const logo="https://example.test/logo.png";
    vi.mocked(fetch).mockImplementation(async(url)=>{
      if(String(url)==="https://oauth2.googleapis.com/token") return Response.json({access_token:"access",refresh_token:"refresh",scope:`openid email ${GMAIL_SEND_SCOPE} ${GMAIL_SETTINGS_SCOPE}`});
      if(String(url).includes("openidconnect.googleapis.com")) return Response.json({email:"dorian@example.test",email_verified:true});
      if(String(url).endsWith("/settings/sendAs/dorian%40example.test")) return Response.json({sendAsEmail:"dorian@example.test",signature:`<div><b>Dorian Exemple</b><br><a href="https://caraaios.com">Caraaios</a><img src="${logo}" alt="Caraaios" width="120"></div>`});
      throw new Error("Unexpected request, including mail submission");
    });
    await finishGmailConnection("http://localhost","code","verifier");
    expect(gmailConnectionStatus()).toMatchObject({connected:true,signature:{html:expect.stringContaining(logo),text:expect.stringContaining("Dorian Exemple"),needsReconnect:false}});
    expect(emailReviewDatabase().prepare("SELECT COUNT(*) AS n FROM prospect_factory_email_deliveries").get()).toEqual({n:0});
  });
  it("preserves a signature's formatting, links and logo while removing executable HTML and CSS",()=>{
    const signature=cleanGmailSignature('<table style="border-collapse:collapse"><tr><td style="color:#123456;font-family:Arial;font-size:12px;position:fixed;background-image:url(https://attacker.test/pixel)"><b>Dorian &amp; Équipe</b><br><a href="https://caraaios.com">Caraaios</a><img src="https://caraaios.com/logo.png" onerror="alert(1)" width="120"><img src="data:image/svg+xml;base64,xxx"><a href="javascript:alert(1)">Lien</a><script>bad()</script></td></tr></table>');
    const aligned=cleanGmailSignature('<table style="margin-left:0"><tr><td style="border-left:4px solid rgb(146, 255, 22);padding:2px 0 1px 15px"><span style="letter-spacing:.9px">Caraaios</span><img src="https://caraaios.com/logo.png" style="height:auto"></td></tr></table>');
    expect(aligned.html).toContain("margin-left:0");
    expect(aligned.html).toContain("border-left:4px solid rgb(146, 255, 22)");
    expect(aligned.html).toContain("padding:2px 0 1px 15px");
    expect(aligned.html).toContain("letter-spacing:.9px");
    expect(aligned.html).toContain("height:auto");
    expect(signature.html).toContain('color:#123456');expect(signature.html).toContain('width="120"');
    expect(signature.html).toContain('href="https://caraaios.com"');expect(signature.text).toContain("Dorian & Équipe");
    expect(signature.html).not.toMatch(/onerror|javascript:|<script|position:|background-image|data:image\/svg/);
  });
  it("includes the signature in text and HTML MIME, snapshots it and retains the original draft",async()=>{
    const {card,company}=fixture();
    const expectedBody="Bonjour Alice,\n\nComment préparez-vous votre bilan ?";
    const original=crm.listProspectEmailDrafts(company.id);
    const signature=cleanGmailSignature('<div><b>Dorian Exemple</b><br><a href="https://caraaios.com">Caraaios</a><img src="https://caraaios.com/logo.png" alt="Logo" width="120"></div>');
    connect(signature);const mock=provider();
    await sendReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    const call=mock.mock.calls.find(([url])=>String(url).endsWith("/messages/send"))!;
    const raw=Buffer.from(JSON.parse(String(call[1]!.body)).raw,"base64url").toString("utf8");
    const boundary=raw.match(/boundary="([^"]+)"/)![1];
    const parts=raw.split(`--${boundary}`).slice(1,3).map((part)=>Buffer.from(part.split("\r\n\r\n")[1].replace(/\r\n/g,""),"base64").toString("utf8"));
    expect(raw).toContain("multipart/alternative");expect(parts[0].replace(/\r\n/g,"\n")).toContain(signature.text);
    expect(parts[1]).toContain(signature.html);expect(parts[1]).toContain('class="gmail_signature"');
    expect(parts[0].replace(/\r\n/g,"\n")).toBe(`${expectedBody}\n\n-- \n${signature.text}`);
    expect(parts[0].match(/Dorian/g)).toHaveLength(1);expect(parts[1].match(/Dorian/g)).toHaveLength(1);
    expect(crm.listProspectActivities(company.id)[0].body).toBe(`${expectedBody}\n\n-- \n${signature.text}`);
    expect(crm.listProspectEmailDrafts(company.id)).toEqual(original);
    emailReviewDatabase().prepare("UPDATE prospect_factory_gmail_connection SET signature_html='<b>Future signature</b>',signature_text='Future signature' WHERE id=1").run();
    expect(getEmailReviewCard(card.id)).toMatchObject({body:expectedBody,signatureHtml:signature.html,signatureText:signature.text});
  });
  it("preserves a legacy delivery snapshot and its activity instead of retroactively removing its sign-off",()=>{
    const {card,company}=fixture();
    const signature={html:"<b>Dorian Exemple</b><br>CARAAIOS",text:"Dorian Exemple\nCARAAIOS"};
    const reserved=reserveEmailDelivery(card.id,card.revision,"dorian@example.test","DATA_ADMIN",signature);
    const db=emailReviewDatabase();
    db.prepare("UPDATE prospect_factory_email_deliveries SET body=?,state='unknown' WHERE id=?").run(card.body,reserved.delivery.id);
    expect(reserveEmailDelivery(card.id,card.revision,"dorian@example.test","DATA_ADMIN",signature)).toMatchObject({reserved:false,delivery:{body:card.body,state:"unknown"}});
    expect(getEmailReviewCard(card.id)).toMatchObject({body:card.body,state:"unknown"});
    resolveEmailDelivery(card.id,reserved.delivery.id,"sent");
    expect(getEmailReviewCard(card.id)).toMatchObject({body:card.body,state:"sent"});
    expect(crm.listProspectActivities(company.id)[0].body).toBe(`${card.body}\n\n-- \n${signature.text}`);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not duplicate a pasted signature and escapes the draft in the HTML alternative",()=>{
    const {card}=fixture();
    const signature=cleanGmailSignature('<b>Dorian Exemple</b>');
    const delivery=reserveEmailDelivery(card.id,card.revision,"dorian@example.test","DATA_ADMIN",signature).delivery;
    const raw=Buffer.from(gmailRawMessage({...delivery,body:'Bonjour <Alice> & équipe\n\nDorian Exemple'}),"base64url").toString("utf8");
    const boundary=raw.match(/boundary="([^"]+)"/)![1];
    const html=Buffer.from(raw.split(`--${boundary}`)[2].split("\r\n\r\n")[1].replace(/\r\n/g,""),"base64").toString("utf8");
    expect(html).toContain("Bonjour &lt;Alice&gt; &amp; équipe");expect(html.match(/Dorian Exemple/g)).toHaveLength(1);expect(html).not.toContain('class="gmail_signature"');
  });
  it("keeps the last imported signature when Google is unavailable",async()=>{
    const signature=cleanGmailSignature('<b>Dorian Exemple</b>');connect(signature);
    vi.mocked(fetch).mockImplementation(async(url)=>String(url).endsWith("/token") ? Response.json({access_token:"access"}) : Response.json({error:"unavailable"},{status:503}));
    await expect(syncGmailSignature()).rejects.toMatchObject({code:"GMAIL_SIGNATURE_UNAVAILABLE"});
    expect(gmailConnectionStatus()).toMatchObject({signature});
    expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).includes("/messages/send"))).toBe(false);
  });
});
