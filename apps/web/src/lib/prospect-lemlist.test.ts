import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as crm from "./prospect-factory-crm-db";
import { emailReviewDatabase, getEmailReviewCard, listEmailReviewCards, selectEmailSourceVariant, linkEmailSourceContact, updateEmailReview, reserveEmailDelivery } from "./prospect-email-review-db";
import { completeContactName, importEmailSource, parseEmailSourceMarkdown } from "./prospect-email-source";
import { readLemlistResult, refreshLemlistEnrichment, startLemlistEnrichment } from "./prospect-lemlist";
import { GET, POST } from "@/app/api/prospect-factory/crm/email-review/[key]/enrich/route";
import { PATCH } from "@/app/api/prospect-factory/crm/email-review/[key]/route";

const directory = mkdtempSync(join(tmpdir(),"guad-lemlist-"));
const databasePath = join(directory,"crm.sqlite");
const originalEnvironment = {...process.env};
beforeEach(() => {
  vi.restoreAllMocks();
  process.env.PROSPECTS_CRM_DB_PATH=databasePath;
  process.env.ADMIN_ACCESS_TOKEN="lemlist-test-admin";
  process.env.ADMIN_ROLE="DATA_ADMIN";
  process.env.LEMLIST_API_KEY="fake-lemlist-secret";
  crm.closeProspectCrmDatabase();
  for (const suffix of ["","-wal","-shm"]) rmSync(`${databasePath}${suffix}`,{force:true});
  vi.stubGlobal("fetch",vi.fn(async () => {throw new Error("Unexpected external call");}));
});
afterEach(() => {crm.closeProspectCrmDatabase();vi.unstubAllGlobals();vi.restoreAllMocks();});
afterAll(() => {process.env=originalEnvironment;for (const suffix of ["","-wal","-shm"]) rmSync(`${databasePath}${suffix}`,{force:true});rmdirSync(directory);});
function markdown(name="Alice Martin",attention="",company="Acme Caraïbes") {
  return `# Source\n<a id="entreprise-001"></a>\n## 1. ${company}\n\n<a id="contact-001"></a>\n### ${name} · fiche 001\n\n**État des faits :** Signal du dossier à confirmer.\n\n${attention ? `**Attention :** ${attention}\n\n` : ""}**Objet proposé :** Vos bilans partenaires\n\n#### P4 — Intérêt métier · 12 mots\n\n\`\`\`text\nBonjour Alice,\n\nMa première variante.\n\nDorian\n\`\`\`\n\n#### P5 — Signal précis · 12 mots\n\n\`\`\`text\nBonjour Alice,\n\nMon signal précis.\n\nDorian\n\`\`\`\n\n<details>\n- **Source 1, consultée le 2026-10-15 :** [Signal public](https://example.test/source)\n\n**Signal du dossier de départ :** Un contexte métier précis.\n</details>\n`;
}
function fixture(email:string|null=null,linkedin:string|null=null) {
  const company=crm.addProspect({warehouseId:`manual:${randomUUID()}`,snapshot:{dedupeKey:randomUUID(),companyName:"Acme Caraïbes",commercialName:null,country:"France",territory:"Guadeloupe",region:null,city:null,vertical:"Conseil",recordOrigin:"manual",sourceUrls:"",leadScore:50,certification:"bronze"},enrichment:{website:"https://acme.test"}});
  const contact=crm.createProspectContact(company.id,{name:"Alice Martin",email,linkedin});
  const draft=crm.createProspectEmailDraft(company.id,{subject:"Ancien message",body:"Ancienne rédaction",contactId:contact.id})!;
  const db=emailReviewDatabase();
  importEmailSource(db,markdown(),"emails.md",true);
  const card=listEmailReviewCards().find((item) => item.source)!;
  return {company,contact,draft,db,card};
}
function response(value:unknown,status=200) {return Response.json(value,{status});}
function providerResult(emailStatus="deliverable",overrides:Record<string,unknown>={}) {
  return {enrichmentStatus:"done",data:{find_email:{email:"alice@acme.test",status:emailStatus},linkedin_enrichment:{linkedinUrl:"https://linkedin.com/in/alice-martin",firstName:"Alice",lastName:"Martin",companyName:"Acme Caraïbes",companyDomain:"acme.test"}},...overrides};
}
function provider(result:unknown=providerResult()) {
  return vi.mocked(fetch).mockImplementation(async (url,options) => {
    if (options?.method === "POST" && new URL(String(url)).pathname === "/api/enrich") return response({id:"enr_test123"});
    if (String(url)==="https://api.lemlist.com/api/enrich/enr_test123") return response(result);
    throw new Error("Unexpected provider endpoint");
  });
}
function request(key:string,body:unknown,method="POST",authorized=true) {
  return new NextRequest(`http://localhost/api/prospect-factory/crm/email-review/${encodeURIComponent(key)}/enrich`,{method,headers:{"Content-Type":"application/json",...(authorized ? {"x-admin-token":"lemlist-test-admin"} : {})},...(method === "GET" ? {} : {body:JSON.stringify(body)})});
}

describe("source Markdown and one-card alternatives",() => {
  it("parses both complete bodies, warnings and references without treating editorial numbers as CRM IDs",() => {
    expect(parseEmailSourceMarkdown(markdown("Alice Martin","Rattachement à confirmer"))).toEqual([expect.objectContaining({number:1,contact:"Alice Martin",p4:"Bonjour Alice,\n\nMa première variante.\n\nDorian",p5:expect.stringContaining("signal précis"),identityWarning:true,sources:[{title:"Signal public",url:"https://example.test/source"}]})]);
    expect(() => parseEmailSourceMarkdown(markdown().replace("#### P5","#### P6"))).toThrow(/incomplète/);
    expect(completeContactName("Thomas T.")).toBe(false);expect(completeContactName("Kiersten Choini...")).toBe(false);
    expect(completeContactName("Stephanie Owens - CSP")).toBe(true);expect(completeContactName("José F. Piera")).toBe(true);
  });
  it("imports idempotently, supersedes older unsent drafts and preserves edits independently for P4 and P5",() => {
    const {db,card,company,draft}=fixture();
    const p4=updateEmailReview(card.id,card.revision,"edit",{subject:card.subject,body:"P4 retravaillé",recipientEmail:""});
    const p5=selectEmailSourceVariant(card.id,p4.revision,"P5");
    expect(p5.body).toContain("signal précis");
    const back=selectEmailSourceVariant(card.id,p5.revision,"P4");
    expect(back.body).toBe("P4 retravaillé");
    importEmailSource(db,markdown(),"emails.md",true);
    expect(listEmailReviewCards()).toHaveLength(1);
    expect(getEmailReviewCard(card.id)).toEqual(back);
    expect(getEmailReviewCard(`copywriting:${draft.id}`).blockers).toContain("Une version V4 de ce message est disponible dans la file");
    expect(crm.listProspectEmailDrafts(company.id)[0].versions[0].body).toBe("Ancienne rédaction");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("refuses ambiguous companies atomically and never merges a truncated name into a full contact",() => {
    const {db}=fixture();
    expect(() => importEmailSource(db,markdown("Alice Martin","","Unknown"),"bad.md",true)).toThrow(/absente ou ambiguë/);
    expect(() => importEmailSource(db,markdown("Alice M..."),"emails.md",true)).toThrow(/identité.*changé/);
    expect(db.prepare("SELECT count(*) AS n FROM prospect_factory_email_source_cards").get()?.n).toBe(1);
  });
  it("retains a hard block for a contact who has already replied, even with a complete recipient",() => {
    const {db,card}=fixture("alice@acme.test");
    importEmailSource(db,markdown("Alice Martin","ÉCHANGE DÉJÀ ENGAGÉ : pas de nouveaux premiers contacts à envoyer."),"emails.md",true);
    const blocked=getEmailReviewCard(card.id);
    expect(blocked.source?.blocked).toMatch(/DÉJÀ ENGAGÉ/);
    expect(() => reserveEmailDelivery(blocked.id,blocked.revision,"dorian@example.test","DATA_ADMIN")).toThrow(/bloquées/);
  });
  it("records an explicit identity check without removing other blockers or the source warnings",() => {
    const {db,card}=fixture();
    importEmailSource(db,markdown("Alice Martin","Rattachement actuel à confirmer"),"emails.md",true);
    const before=getEmailReviewCard(card.id);
    expect(before.source?.identityNeedsConfirmation).toBe(true);
    const after=selectEmailSourceVariant(card.id,before.revision,"confirm_identity");
    expect(after.source?.identityNeedsConfirmation).toBe(false);
    expect(after.source?.attention).toEqual(before.source?.attention);
    expect(after.blockers).toEqual(["Adresse e-mail à compléter"]);
    expect(after.revision).not.toBe(before.revision);
  });
  it("allows linking an unresolved card but rejects a contact already assigned to another source card",() => {
    const {db,card,contact}=fixture();
    db.prepare("UPDATE prospect_factory_email_source_cards SET contact_id=NULL WHERE id=?").run(card.id.slice(7));
    const unresolved=getEmailReviewCard(card.id);
    expect(unresolved.enrichmentBlocker).toMatch(/Reliez/);
    const linked=linkEmailSourceContact(card.id,unresolved.revision,contact.id);
    expect(linked.contactId).toBe(contact.id);
    db.prepare(`INSERT INTO prospect_factory_email_source_cards
      (id,source_key,entry_number,source_name,source_hash,prospect_id,contact_id,contact_name,subject,p4_body,p5_body,metadata_json,created_at,updated_at)
      SELECT ?,source_key,2,source_name,source_hash,prospect_id,contact_id,contact_name,subject,p4_body,p5_body,metadata_json,created_at,updated_at FROM prospect_factory_email_source_cards WHERE id=?`).run(randomUUID(),card.id.slice(7));
    db.prepare("UPDATE prospect_factory_email_source_cards SET contact_id=NULL WHERE id=?").run(card.id.slice(7));
    expect(() => linkEmailSourceContact(card.id,getEmailReviewCard(card.id).revision,contact.id)).toThrow(/déjà la fiche 2/);
  });
  it("accepts source variant actions through the authenticated API and prevents changes to submitted messages",async () => {
    const {card}=fixture("alice@acme.test");
    const changed=await PATCH(request(card.id,{expectedRevision:card.revision,action:"variant",variant:"P5"},"PATCH"),{params:Promise.resolve({key:card.id})});
    expect(changed.status).toBe(200);
    const current=getEmailReviewCard(card.id);expect(current.source?.variant).toBe("P5");
    reserveEmailDelivery(current.id,current.revision,"dorian@example.test","DATA_ADMIN");
    expect(() => selectEmailSourceVariant(current.id,getEmailReviewCard(current.id).revision,"P4")).toThrow(/plus être modifiée/);
  });
});

describe("lemlist enrichment without email delivery",() => {
  it("uses server-side Basic authentication, names/company inputs and only one paid request during concurrent clicks",async () => {
    const {card}=fixture();
    let accept!: (value:Response) => void;
    const mock=vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => {accept=resolve;}));
    const first=startLemlistEnrichment(card.id,card.revision);
    const reused=await startLemlistEnrichment(card.id,getEmailReviewCard(card.id).revision);
    expect(reused.reused).toBe(true);expect(mock).toHaveBeenCalledTimes(1);
    const [url,options]=mock.mock.calls[0];
    expect(new URL(String(url)).searchParams.get("firstName")).toBe("Alice");
    expect(new URL(String(url)).searchParams.get("companyDomain")).toBe("acme.test");
    expect(new URL(String(url)).searchParams.has("findPhone")).toBe(false);
    expect(options?.headers).toMatchObject({Authorization:`Basic ${Buffer.from(":fake-lemlist-secret").toString("base64")}`});
    accept(response({id:"enr_test123"}));
    expect((await first).job.state).toBe("pending");
    expect(JSON.stringify(reused)).not.toContain("fake-lemlist-secret");
  });
  it("polls a persisted job, fills only the champion and records one internal enrichment event with no commercial approach",async () => {
    const {card,company,contact}=fixture();provider();
    const started=await startLemlistEnrichment(card.id,card.revision);
    const result=await refreshLemlistEnrichment(card.id,started.job.id);
    expect(result.card).toMatchObject({recipientEmail:"alice@acme.test",contactLinkedin:"https://www.linkedin.com/in/alice-martin",blockers:[]});
    expect(crm.listProspectContacts(company.id).find((item) => item.id === contact.id)?.email).toBe("alice@acme.test");
    await refreshLemlistEnrichment(card.id,started.job.id);
    const activities=crm.listProspectActivities(company.id);
    expect(activities.filter((item) => item.source === "api")).toHaveLength(1);
    expect(activities.filter((item) => item.actionKind === "approach")).toHaveLength(0);
    expect(emailReviewDatabase().prepare("SELECT count(*) AS n FROM prospect_factory_email_deliveries").get()?.n).toBe(0);
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("enr_test123"))).toHaveLength(1);
  });
  it("preserves manual recipients and existing coordinates when a lookup completes",async () => {
    const {card,company,contact}=fixture();provider();
    const started=await startLemlistEnrichment(card.id,card.revision);
    const current=getEmailReviewCard(card.id);
    updateEmailReview(current.id,current.revision,"edit",{subject:current.subject,body:current.body,recipientEmail:"alternate@acme.test"});
    crm.updateProspectContact(company.id,contact.id,{email:"manual@acme.test",linkedin:"https://linkedin.com/in/manual"});
    const result=await refreshLemlistEnrichment(card.id,started.job.id);
    expect(result.card.recipientEmail).toBe("alternate@acme.test");
    expect(crm.listProspectContacts(company.id).find((item) => item.id===contact.id)).toMatchObject({email:"manual@acme.test",linkedin:"https://linkedin.com/in/manual"});
  });
  it("resumes a persisted provider job after reopening the CRM without another paid submission",async () => {
    const {card}=fixture();const mock=provider();
    const started=await startLemlistEnrichment(card.id,card.revision);
    crm.closeProspectCrmDatabase();
    expect(getEmailReviewCard(card.id).enrichment?.id).toBe(started.job.id);
    const result=await refreshLemlistEnrichment(card.id,started.job.id);
    expect(result.card.recipientEmail).toBe("alice@acme.test");
    expect(mock.mock.calls.filter(([,options]) => options?.method==="POST")).toHaveLength(1);
  });
  it("preserves another contact’s coordinates when the provider returns a duplicate address",async () => {
    const {card,company,contact}=fixture();
    crm.createProspectContact(company.id,{name:"Other Person",email:"alice@acme.test"});provider();
    const started=await startLemlistEnrichment(card.id,card.revision);
    const result=await refreshLemlistEnrichment(card.id,started.job.id);
    expect(result.card.recipientEmail).toBe("");
    expect(result.job).toMatchObject({emailStatus:"identity_mismatch",message:expect.stringContaining("autre contact")});
    expect(crm.listProspectContacts(company.id).find((item) => item.id===contact.id)?.email).toBeNull();
  });
  it("does not charge for a card whose email and LinkedIn are already complete",async () => {
    const {card}=fixture("alice@acme.test","https://linkedin.com/in/alice-martin");
    await expect(startLemlistEnrichment(card.id,card.revision)).rejects.toMatchObject({code:"LEMLIST_ALREADY_COMPLETE"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each(["risky","unknown","unverified"])("quarantines %s email results while keeping the LinkedIn profile",async (status) => {
    const {card}=fixture();provider(providerResult(status));
    const started=await startLemlistEnrichment(card.id,card.revision);
    const result=await refreshLemlistEnrichment(card.id,started.job.id);
    expect(result.card.recipientEmail).toBe("");expect(result.card.enrichment?.email).toBe("alice@acme.test");
    expect(result.card.contactLinkedin).toContain("alice-martin");
    const edited=updateEmailReview(card.id,result.card.revision,"edit",{subject:card.subject,body:card.body,recipientEmail:"alice@acme.test"});
    expect(edited.blockers.join(" ")).toMatch(/doit être vérifiée/);
  });
  it("does not use echoed input or an unverified email as a deliverable result",() => {
    expect(readLemlistResult({enrichmentStatus:"done",input:{email:"input@acme.test"},data:{email:{notFound:true}}}).email).toBe("");
    expect(readLemlistResult({enrichmentStatus:"done",data:{email:{email:"alice@acme.test",notFound:false}}})).toMatchObject({email:"alice@acme.test",emailStatus:"unverified"});
  });
  it("quarantines an identity or employer mismatch without modifying the contact",async () => {
    const {card,contact,company}=fixture();
    provider({enrichmentStatus:"done",data:{find_email:{email:"bob@elsewhere.test",status:"deliverable"},linkedin_enrichment:{firstName:"Bob",lastName:"Durand",linkedinUrl:"https://linkedin.com/in/bob-durand",companyDomain:"elsewhere.test"}}});
    const started=await startLemlistEnrichment(card.id,card.revision);
    const result=await refreshLemlistEnrichment(card.id,started.job.id);
    expect(result.card.enrichment?.emailStatus).toBe("identity_mismatch");expect(result.card.recipientEmail).toBe("");expect(result.card.contactLinkedin).toBe("");
    expect(crm.listProspectContacts(company.id).find((item) => item.id===contact.id)?.email).toBeNull();
  });
  it("never resubmits an uncertain paid request after a timeout or reload",async () => {
    const {card}=fixture();vi.mocked(fetch).mockRejectedValue(new DOMException("Timeout","TimeoutError"));
    const first=await startLemlistEnrichment(card.id,card.revision);
    expect(first.job.state).toBe("unknown");
    const again=await startLemlistEnrichment(card.id,getEmailReviewCard(card.id).revision);
    expect(again.reused).toBe(true);expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("caches an empty result instead of charging again for the same unchanged inputs",async () => {
    const {card}=fixture();provider({enrichmentStatus:"done",data:{email:{notFound:true}}});
    const started=await startLemlistEnrichment(card.id,card.revision);await refreshLemlistEnrichment(card.id,started.job.id);
    const again=await startLemlistEnrichment(card.id,getEmailReviewCard(card.id).revision);
    expect(again.reused).toBe(true);expect(vi.mocked(fetch).mock.calls.filter(([,options]) => options?.method==="POST")).toHaveLength(1);
  });
  it("reports a plan restriction accurately without leaking the provider response or credentials",async () => {
    const {card}=fixture();vi.mocked(fetch).mockResolvedValue(new Response("route is available starting emailPro plan",{status:402}));
    const result=await startLemlistEnrichment(card.id,card.revision);
    expect(result.job).toMatchObject({state:"failed",message:expect.stringContaining("forfait Email Pro")});
    expect(JSON.stringify(result)).not.toContain("fake-lemlist-secret");
  });
  it("blocks unauthenticated, cross-origin, invalid and stale starts before contacting lemlist",async () => {
    const {card}=fixture();const params={params:Promise.resolve({key:card.id})};
    expect((await POST(request(card.id,{expectedRevision:card.revision},"POST",false),params)).status).toBe(401);
    const crossOrigin=request(card.id,{expectedRevision:card.revision});crossOrigin.headers.set("origin","https://evil.test");
    expect((await POST(crossOrigin,params)).status).toBe(403);
    expect((await POST(request(card.id,{expectedRevision:"stale"}),params)).status).toBe(422);
    expect((await POST(request(card.id,{expectedRevision:"f".repeat(64)}),params)).status).toBe(409);
    expect((await GET(request(card.id,null,"GET",false),params)).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
});
