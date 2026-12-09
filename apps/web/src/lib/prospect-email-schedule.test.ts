import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as crm from "./prospect-factory-crm-db";
import { emailReviewDatabase, findEmailDelivery, getEmailReviewCard, listEmailReviewCards, reserveEmailDelivery, updateEmailReview } from "./prospect-email-review-db";
import { encryptGmailToken, GMAIL_SEND_SCOPE, GMAIL_SETTINGS_SCOPE } from "./prospect-gmail";
import { cancelEmailSchedule, EMAIL_SCHEDULE_SENDER, explicitCampaignTime, gmailSchedulerStatus, nextParisMorning, reconcileEmailSchedules, refreshEmailSchedule, scheduleReviewedEmail, schedulerEnvelope } from "./prospect-email-schedule";
import { claimEmailSchedulesToReconcile, findEmailSchedule, markEmailSchedule, recordScheduledEmailReceipt, reserveEmailSchedule, type EmailSchedule } from "./prospect-email-schedule-db";
import { POST as postEmail } from "@/app/api/prospect-factory/crm/email-review/[key]/route";
import { DELETE as deleteSchedule, GET as getSchedule } from "@/app/api/prospect-factory/crm/email-review/[key]/schedule/route";

const directory=mkdtempSync(join(tmpdir(),"guad-email-schedule-"));
const databasePath=join(directory,"crm.sqlite");
const environment=process.env as Record<string,string|undefined>;
const secret="test-scheduler-shared-secret-which-is-long-enough";
const endpoint="https://script.google.com/macros/s/test-deployment/exec";
const signature={html:"<b>Dorian Exemple</b><br>CARAAIOS",text:"Dorian Exemple\nCARAAIOS"};
const bodyWithoutSignoff="Bonjour Alice,\n\nUn message prêt.";
beforeEach(()=>{
  vi.restoreAllMocks();
  environment.PROSPECTS_CRM_DB_PATH=databasePath;
  environment.ADMIN_ACCESS_TOKEN="schedule-admin-token";
  environment.ADMIN_SESSION_SECRET="schedule-admin-secret-long-enough";
  environment.ADMIN_ROLE="DATA_ADMIN";
  environment.GMAIL_CLIENT_ID="test-client";
  environment.GMAIL_CLIENT_SECRET="test-client-secret";
  environment.GMAIL_SCHEDULER_WEBAPP_URL=endpoint;
  environment.GMAIL_SCHEDULER_SECRET=secret;
  delete environment.GMAIL_TOKEN_ENCRYPTION_KEY;
  crm.closeProspectCrmDatabase();
  for(const suffix of ["","-wal","-shm"]) rmSync(databasePath+suffix,{force:true});
  vi.stubGlobal("fetch",vi.fn(()=>{throw new Error("Unexpected external request");}));
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();delete environment.GMAIL_SCHEDULER_WEBAPP_URL;delete environment.GMAIL_SCHEDULER_SECRET;});
afterAll(()=>{crm.closeProspectCrmDatabase();rmSync(directory,{recursive:true,force:true});});
function fixture(email="alice@example.test") {
  const company=crm.addProspect({warehouseId:`manual:${randomUUID()}`,snapshot:{dedupeKey:randomUUID(),companyName:"Test planning",commercialName:null,country:"France",territory:"Guadeloupe",region:null,city:null,vertical:"Conseil",recordOrigin:"manual",sourceUrls:"",leadScore:50,certification:"bronze"}});
  const contact=crm.createProspectContact(company.id,{name:"Alice Martin",email});
  const draft=crm.createProspectEmailDraft(company.id,{subject:"Objet validé",body:"Bonjour Alice,\n\nUn message prêt.\n\nDorian",contactId:contact.id})!;
  return {company,contact,draft,card:getEmailReviewCard(`copywriting:${draft.id}`)};
}
function connect(email=EMAIL_SCHEDULE_SENDER) {
  const timestamp=new Date().toISOString();
  emailReviewDatabase().prepare("INSERT INTO prospect_factory_gmail_connection(id,email,refresh_token_encrypted,signature_html,signature_text,signature_synced_at,granted_scopes,connected_at) VALUES(1,?,?,?,?,?,?,?)")
    .run(email,encryptGmailToken("test-refresh-token"),signature.html,signature.text,timestamp,`${GMAIL_SEND_SCOPE} ${GMAIL_SETTINGS_SCOPE}`,timestamp);
}
function provider(handler?:(action:string,payload:Record<string,unknown>)=>Promise<Response>|Response) {
  return vi.mocked(fetch).mockImplementation(async(url,init)=>{
    if(String(url)==="https://oauth2.googleapis.com/token") return Response.json({access_token:"test-access-token"});
    expect(String(url)).toBe(endpoint);
    const envelope=JSON.parse(String(init?.body));
    const expected=createHmac("sha256",secret).update(JSON.stringify([1,envelope.action,envelope.nonce,envelope.timestamp,envelope.payload])).digest("hex");
    expect(envelope.signature).toBe(expected);
    if(envelope.action==="health") return Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true});
    if(handler) return handler(envelope.action,envelope.payload);
    return Response.json({ok:true,schedule:{id:envelope.payload.id,state:envelope.action==="cancel" ? "cancelled" : "scheduled",scheduledAt:envelope.payload.scheduledAt}});
  });
}
function request(key:string,method="POST",body?:unknown,authorized=true) {
  return new NextRequest(`http://localhost/api/prospect-factory/crm/email-review/${encodeURIComponent(key)}`,{method,headers:{"Content-Type":"application/json",...(authorized ? {"x-admin-token":"schedule-admin-token"} : {})},...(body ? {body:JSON.stringify(body)} : {})});
}
function actions() {return vi.mocked(fetch).mock.calls.filter(([url])=>String(url)===endpoint).map(([,init])=>JSON.parse(String(init?.body)).action);}

describe("correction after a definitive rejection",()=>{
  const originalAt="2026-11-23T06:00:15.000Z";
  const correctedAt="2026-11-25T06:00:00.000Z";
  const originalAddress="old@example.test";
  const correctedAddress="corrected@example.test";

  async function correctionFixture(code="5.1.1", rejectedRecipient=originalAddress, fromSource=false) {
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date("2026-11-20T10:00:00Z"));
    const {card,company,contact}=fixture(originalAddress);
    function addSource() {
      const id=randomUUID();
      const timestamp=new Date().toISOString();
      const metadata={number:1,company:company.snapshot.companyName,contact:contact.name,
        subject:"Source subject",p4:"Variant P4",p5:"Variant P5",evidence:"Verified evidence",attention:[],context:"",sources:[],blocked:""};
      emailReviewDatabase().prepare(`INSERT INTO prospect_factory_email_source_cards
        (id,source_key,entry_number,source_name,source_hash,prospect_id,contact_id,contact_name,subject,p4_body,p5_body,metadata_json,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,id,1,"source.md","test-hash",company.id,contact.id,contact.name,metadata.subject,metadata.p4,metadata.p5,JSON.stringify(metadata),timestamp,timestamp);
      return getEmailReviewCard(`source:${id}`);
    }
    const originalCard=fromSource ? addSource() : card;
    connect();
    provider();
    const original=await scheduleReviewedEmail(originalCard.id,originalCard.revision,"DATA_ADMIN",undefined,"2026-11-23T06:00:00.000Z");
    vi.setSystemTime(new Date("2026-11-24T10:00:00Z"));
    recordScheduledEmailReceipt(markEmailSchedule(originalCard.id,original.schedule.id,"sent","",{providerMessageId:"gmail-original",sentAt:originalAt}));
    const dsn=crm.addProspectActivity(company.id,{
      type:"note",direction:"inbound",contactId:contact.id,actorRole:"DATA_ADMIN",
      idempotencyKey:"gmail-inbound:rejected-message",occurredAt:"2026-11-23T06:00:20.000Z",
      body:`Final-Recipient: rfc822; ${rejectedRecipient}\r\nAction: failed\r\nStatus: ${code}\r\n`,
    })!;
    const evidence=crm.addProspectActivity(company.id,{
      type:"note",direction:"internal",contactId:contact.id,actorRole:"DATA_ADMIN",
      idempotencyKey:`address-remediation:test:${contact.id}:${correctedAddress}`,
      body:`Published correction ${originalAddress} to ${correctedAddress}. https://example.test/team`,
    })!;
    crm.updateProspectContact(company.id,contact.id,{email:correctedAddress});
    function anotherCard() {
      const draft=crm.createProspectEmailDraft(company.id,{subject:"New address",body:"Bonjour Alice.",contactId:contact.id})!;
      return getEmailReviewCard(`copywriting:${draft.id}`);
    }
    return {
      originalCard,company,card:anotherCard(),anotherCard,addSource,
      proof:{originalDeliveryId:original.schedule.id,dsnActivityId:dsn.activity.id,correctionActivityId:evidence.activity.id},
    };
  }

  it("preserves the first send, reserves only one correction, and links the eventual receipt",async()=>{
    const {originalCard,company,card,anotherCard,proof}=await correctionFixture();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,correctedAt)).rejects.toMatchObject({code:"EMAIL_INCOMPLETE"});
    const run=()=>postEmail(request(card.id,"POST",{expectedRevision:card.revision,deliveryAt:correctedAt,correctedAddressRetry:proof}),{params:Promise.resolve({key:card.id})});
    const response=await run();
    expect(response.status).toBe(200);
    const {schedule}=await response.json();
    expect(schedule.state).toBe("scheduled");
    expect(schedule.payload.correctedAddressRetry).toEqual(proof);
    const transmitted=vi.mocked(fetch).mock.calls.map(([,init])=>JSON.parse(String(init?.body))).filter(x=>x.action==="schedule").at(-1);
    expect(transmitted.payload).toMatchObject({recipientEmail:correctedAddress});
    expect(transmitted.payload).not.toHaveProperty("correctedAddressRetry");
    expect((await (await run()).json()).alreadyScheduled).toBe(true);
    expect(actions().filter(x=>x==="schedule")).toHaveLength(2);
    const competitor=anotherCard();
    await expect(scheduleReviewedEmail(competitor.id,competitor.revision,"DATA_ADMIN",undefined,correctedAt,undefined,proof)).rejects.toMatchObject({code:"EMAIL_SCHEDULE_DUPLICATE"});
    expect(findEmailDelivery(originalCard.id)).toMatchObject({state:"sent",recipientEmail:originalAddress,providerMessageId:"gmail-original"});
    vi.setSystemTime(new Date("2026-11-25T06:01:00Z"));
    recordScheduledEmailReceipt(markEmailSchedule(card.id,schedule.id,"sent","",{providerMessageId:"gmail-corrected",sentAt:"2026-11-25T06:01:00.000Z"}));
    expect(crm.listProspectActivities(company.id)).toEqual(expect.arrayContaining([expect.objectContaining({
      direction:"outbound",eventType:"follow_up_completed",metadata:expect.objectContaining({provider_message_id:"gmail-corrected",corrects_delivery_id:proof.originalDeliveryId,dsn_activity_id:proof.dsnActivityId}),
    })]));
  });

  it.each([["4.4.1",originalAddress],["5.1.1","other@example.test"]])("refuses mismatched or temporary DSNs (%s, %s)",async(code,recipient)=>{
    const {card,proof}=await correctionFixture(code,recipient);
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,correctedAt,undefined,proof)).rejects.toMatchObject({code:"EMAIL_CORRECTION_EVIDENCE_REQUIRED"});
    expect(findEmailSchedule(card.id)).toBeNull();
    expect(actions().filter(x=>x==="schedule")).toHaveLength(1);
  });

  it("can correct the exact frozen imported message without releasing its first-contact blocker",async()=>{
    const {card,originalCard,proof}=await correctionFixture("5.1.1",originalAddress,true);
    expect(card.blockers).toContain("Une version V4 de ce message est disponible dans la file");
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,correctedAt)).rejects.toMatchObject({code:"EMAIL_INCOMPLETE"});
    const reserved=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,correctedAt,undefined,proof);
    expect(reserved.schedule).toMatchObject({state:"scheduled",payload:{recipientEmail:correctedAddress,correctedAddressRetry:proof}});
    expect(findEmailDelivery(originalCard.id)).toMatchObject({state:"sent",recipientEmail:originalAddress,providerMessageId:"gmail-original"});
  });

  it("blocks the correction when another imported variant belongs to the contact",async()=>{
    const {card,addSource,proof}=await correctionFixture("5.1.1",originalAddress,true);
    const competing=addSource();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,correctedAt,undefined,proof)).rejects.toMatchObject({code:"EMAIL_INCOMPLETE"});
    expect(findEmailSchedule(card.id)).toBeNull();
    expect(findEmailSchedule(competing.id)).toBeNull();
  });

  it("blocks weekend dates and any later response from the same contact",async()=>{
    const {card,company,proof}=await correctionFixture();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,"2026-11-28T06:00:00.000Z",undefined,proof)).rejects.toMatchObject({code:"EMAIL_CORRECTION_TIME_REQUIRED"});
    crm.addProspectActivity(company.id,{type:"email",direction:"inbound",outcome:"replied",contactId:card.contactId,actorRole:"DATA_ADMIN",body:"Please remove me."});
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,correctedAt,undefined,proof)).rejects.toMatchObject({code:"EMAIL_CORRECTION_INTERACTION"});
    expect(findEmailSchedule(card.id)).toBeNull();
  });
});
describe("short-lived verified scheduler health",()=>{
  it("shares concurrent health checks and reuses success for 30 seconds without freezing tomorrow's date",async()=>{
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(new Date("2026-10-19T21:59:50Z"));
    fixture();connect();
    let respond!:(response:Response)=>void;
    vi.mocked(fetch).mockImplementation(()=>new Promise<Response>(resolve=>{respond=resolve;}));
    const first=gmailSchedulerStatus();const concurrent=gmailSchedulerStatus();
    expect(fetch).toHaveBeenCalledTimes(1);
    respond(Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true,quotaRemaining:100}));
    expect(await first).toMatchObject({connected:true,quotaRemaining:100,nextScheduledAt:"2026-10-20T06:00:00.000Z"});
    expect(await concurrent).toMatchObject({connected:true});
    vi.setSystemTime(new Date("2026-10-19T22:00:10Z"));
    expect(await gmailSchedulerStatus()).toMatchObject({connected:true,nextScheduledAt:"2026-10-21T06:00:00.000Z"});
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-10-19T22:00:21Z"));
    provider();expect(await gmailSchedulerStatus()).toMatchObject({connected:true});
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each([
    {ok:true,email:"other@example.test",timeZone:"Europe/Paris",triggerInstalled:true},
    {ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"UTC",triggerInstalled:true},
    {ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:false},
    {ok:false,error:"Temporarily unavailable"},
  ])("does not cache rejected or unhealthy checks (%j)",async(result)=>{
    fixture();connect();vi.mocked(fetch).mockResolvedValueOnce(Response.json(result));
    expect(await gmailSchedulerStatus()).toMatchObject({connected:false});
    provider();expect(await gmailSchedulerStatus()).toMatchObject({connected:true});
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("invalidates health after reconnection, deployment changes and disconnect",async()=>{
    fixture();connect();provider();await gmailSchedulerStatus();
    emailReviewDatabase().prepare("UPDATE prospect_factory_gmail_connection SET refresh_token_encrypted=? WHERE id=1").run(encryptGmailToken("new-refresh-token"));
    expect(await gmailSchedulerStatus()).toMatchObject({connected:true});
    expect(fetch).toHaveBeenCalledTimes(2);
    environment.GMAIL_SCHEDULER_SECRET=secret+"-rotated";
    vi.mocked(fetch).mockImplementation(async()=>Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true}));
    expect(await gmailSchedulerStatus()).toMatchObject({connected:true});
    expect(fetch).toHaveBeenCalledTimes(3);
    environment.GMAIL_SCHEDULER_WEBAPP_URL="https://script.google.com/macros/s/new-deployment/exec";
    expect(await gmailSchedulerStatus()).toMatchObject({connected:true});
    expect(fetch).toHaveBeenCalledTimes(4);
    emailReviewDatabase().prepare("DELETE FROM prospect_factory_gmail_connection").run();
    expect(await gmailSchedulerStatus()).toMatchObject({connected:false});
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it("keeps the imported signature mandatory even with cached scheduler health",async()=>{
    const {card}=fixture();connect();provider();await gmailSchedulerStatus();
    emailReviewDatabase().prepare("UPDATE prospect_factory_gmail_connection SET signature_synced_at=NULL").run();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"GMAIL_SIGNATURE_RECONNECT_REQUIRED"});
    expect(findEmailSchedule(card.id)).toBeNull();expect(actions()).toEqual(["health"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("schedules through the authorized Apps Script even when the separate CRM OAuth grant is expired",async()=>{
    const {card,company}=fixture();connect();
    provider();const handler=vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async(url,init)=>{
      if(String(url)==="https://oauth2.googleapis.com/token") return Response.json({error:"invalid_grant"},{status:400});
      return handler(url,init);
    });
    const result=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    expect(result.card).toMatchObject({state:"scheduled",signatureHtml:signature.html,signatureText:signature.text});
    expect(actions()).toEqual(["health","schedule"]);
    expect(vi.mocked(fetch).mock.calls.every(([url])=>String(url)===endpoint)).toBe(true);
    expect(findEmailDelivery(card.id)).toBeNull();
    expect(crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound")).toHaveLength(0);
  });
  it("rejects a changed connection while scheduler verification is in flight",async()=>{
    const {card}=fixture();connect();
    let respond!:(response:Response)=>void;
    vi.mocked(fetch).mockImplementation(async(url)=>String(url)==="https://oauth2.googleapis.com/token"
      ? Response.json({access_token:"test-access-token"})
      : new Promise<Response>(resolve=>{respond=resolve;}));
    const scheduled=scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    emailReviewDatabase().prepare("UPDATE prospect_factory_gmail_connection SET refresh_token_encrypted=? WHERE id=1").run(encryptGmailToken("new-refresh-token"));
    respond(Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true}));
    await expect(scheduled).rejects.toMatchObject({code:"GMAIL_CONNECTION_CHANGED"});
    expect(findEmailSchedule(card.id)).toBeNull();expect(actions()).toEqual(["health"]);
  });
  it("uses only the scheduler transport and avoids repeated health round trips for the next card",async()=>{
    vi.useFakeTimers({toFake:["Date","setTimeout","clearTimeout"]});
    const first=fixture("first@example.test");const second=fixture("second@example.test");connect();
    const started=Date.now();
    const requests:{action:string;at:number}[]=[];
    vi.mocked(fetch).mockImplementation(async(url,init)=>{
      const isToken=String(url)==="https://oauth2.googleapis.com/token";
      const envelope=isToken ? null : JSON.parse(String(init?.body));
      requests.push({action:isToken ? "token" : envelope.action,at:Date.now()-started});
      await new Promise(resolve=>setTimeout(resolve,80));
      if(isToken) return Response.json({access_token:"test-access-token"});
      if(envelope.action==="health") return Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true});
      return Response.json({ok:true,schedule:{id:envelope.payload.id,state:"scheduled",scheduledAt:envelope.payload.scheduledAt}});
    });
    const firstSwipe=scheduleReviewedEmail(first.card.id,first.card.revision,"DATA_ADMIN");
    expect(requests).toEqual([{action:"health",at:0}]);
    await vi.advanceTimersByTimeAsync(160);expect((await firstSwipe).card.state).toBe("scheduled");
    expect(requests).toEqual([{action:"health",at:0},{action:"schedule",at:80}]);
    const secondSwipe=scheduleReviewedEmail(second.card.id,second.card.revision,"DATA_ADMIN");
    await vi.advanceTimersByTimeAsync(160);expect((await secondSwipe).card.state).toBe("scheduled");
    await gmailSchedulerStatus();
    expect(requests).toEqual([{action:"health",at:0},{action:"schedule",at:80},{action:"schedule",at:160}]);
  });
});
describe("Google scheduling without immediate sends",()=>{
  it("freezes a verified Gmail reply context and requires a matching provider acknowledgement",async()=>{
    const {card,company}=fixture();connect();
    vi.mocked(fetch).mockImplementation(async(url,init)=>{
      expect(String(url)).toBe(endpoint);const envelope=JSON.parse(String(init?.body));
      if(envelope.action==="health") return Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true,capabilities:{threadReplies:true,replyDraftAdoption:true}});
      const p=envelope.payload;return Response.json({ok:true,schedule:{id:p.id,state:"scheduled",scheduledAt:p.scheduledAt,replyThreadId:p.replyThreadId,replyToMessageId:p.replyToMessageId}});
    });
    const reply={replyToMessageId:"gmail-reference",replyThreadId:"gmail-thread",gmailDraftId:"gmail-draft"};
    const response=await postEmail(request(card.id,"POST",{expectedRevision:card.revision,...reply}),{params:Promise.resolve({key:card.id})});
    expect(response.status).toBe(200);expect(findEmailSchedule(card.id)?.payload).toMatchObject(reply);
    expect(findEmailDelivery(card.id)).toBeNull();expect(crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound")).toHaveLength(0);
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,undefined,{...reply,replyThreadId:"different-thread"})).rejects.toMatchObject({code:"EMAIL_REPLY_CONFLICT"});
  });
  it("does not reserve a reply against an old scheduler or an incomplete reply context",async()=>{
    const {card}=fixture();connect();provider();
    const incomplete=await postEmail(request(card.id,"POST",{expectedRevision:card.revision,replyToMessageId:"reference"}),{params:Promise.resolve({key:card.id})});
    expect(incomplete.status).toBe(422);expect(fetch).not.toHaveBeenCalled();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN",undefined,undefined,{replyToMessageId:"reference",replyThreadId:"thread",gmailDraftId:"draft"})).rejects.toMatchObject({code:"EMAIL_REPLY_UNSUPPORTED"});
    expect(findEmailSchedule(card.id)).toBeNull();expect(actions()).toEqual(["health"]);
  });
  it.each([
    ["2026-11-18T06:00:00.000Z","2026-11-18T06:00:00.000Z"],
    ["2026-03-29T05:00:00Z","2026-03-29T05:00:00.000Z"],
    ["2026-10-25T06:00:00Z","2026-10-25T06:00:00.000Z"],
  ])("preserves explicit Paris-seven timestamps across daylight saving transitions (%s)",(value,expected)=>{
    expect(explicitCampaignTime(value,Date.parse(value)-60_000)).toBe(expected);
    expect(new Intl.DateTimeFormat("fr-FR",{timeZone:"Europe/Paris",hour:"2-digit",minute:"2-digit"}).format(new Date(expected))).toBe("07:00");
  });
  it.each(["not-a-date","2026-11-18T01:00:00Z","2026-11-18T02:00:00Z","2027-02-01T06:00:00Z"])("rejects invalid or non-future campaign time (%s)",value=>{
    expect(()=>explicitCampaignTime(value,Date.parse("2026-11-18T02:00:00Z"))).toThrow(/date future/);
  });
  it("schedules an explicit campaign for today at seven Paris without changing the swipe default",async()=>{
    vi.useFakeTimers({toFake:["Date"]});vi.setSystemTime(new Date("2026-11-18T02:00:00Z"));
    const {card,company}=fixture();connect();provider();
    const response=await postEmail(request(card.id,"POST",{expectedRevision:card.revision,deliveryAt:"2026-11-18T06:00:00.000Z"}),{params:Promise.resolve({key:card.id})});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({scheduled:true,sent:false,schedule:{payload:{scheduledAt:"2026-11-18T06:00:00.000Z",timezone:"Europe/Paris",senderEmail:EMAIL_SCHEDULE_SENDER,signatureHtml:signature.html}}});
    expect(nextParisMorning()).toBe("2026-11-19T07:00:00.000Z");
    expect(findEmailDelivery(card.id)).toBeNull();
    expect(crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound")).toHaveLength(0);
    expect(actions()).toEqual(["health","schedule"]);
  });
  it("rejects conflicting scheduling modes before contacting Google",async()=>{
    const {card}=fixture();connect();
    const response=await postEmail(request(card.id,"POST",{expectedRevision:card.revision,scheduledAt:nextParisMorning(),deliveryAt:"2026-11-18T06:00:00.000Z"}),{params:Promise.resolve({key:card.id})});
    expect(response.status).toBe(422);expect(fetch).not.toHaveBeenCalled();expect(findEmailSchedule(card.id)).toBeNull();
  });
  it.each([
    ["2026-10-18T22:30:00Z","2026-10-20T06:00:00.000Z"],
    ["2026-10-18T12:00:00Z","2026-10-19T06:00:00.000Z"],
    ["2026-10-24T12:00:00Z","2026-10-25T07:00:00.000Z"],
    ["2026-03-28T12:00:00Z","2026-03-29T06:00:00.000Z"],
    ["2026-12-31T12:00:00Z","2027-01-01T07:00:00.000Z"]
  ])("uses Paris calendar tomorrow at eight (%s)",(now,expected)=>{expect(nextParisMorning(new Date(now))).toBe(expected);});
  it("authenticates the full immutable payload, action, nonce and timestamp",()=>{
    const payload={body:"À bientôt\nDorian",recipientEmail:"a@example.test"};
    const envelope=schedulerEnvelope("schedule",payload,secret,123,"nonce-test");
    expect(envelope.signature).toBe(createHmac("sha256",secret).update(JSON.stringify([1,"schedule","nonce-test",123,payload])).digest("hex"));
    expect(envelope.signature).not.toBe(schedulerEnvelope("cancel",payload,secret,123,"nonce-test").signature);
  });
  it("fails closed without Google configuration and never falls back to Gmail send",async()=>{
    const {card}=fixture();connect();delete environment.GMAIL_SCHEDULER_WEBAPP_URL;
    const response=await postEmail(request(card.id,"POST",{expectedRevision:card.revision}),{params:Promise.resolve({key:card.id})});
    expect(response.status).toBe(503);
    expect(findEmailSchedule(card.id)).toBeNull();expect(findEmailDelivery(card.id)).toBeNull();expect(fetch).not.toHaveBeenCalled();
    expect(await gmailSchedulerStatus()).toMatchObject({configured:false,connected:false});
  });
  it("rejects non-Google scheduler endpoints before exposing credentials or contacting them",async()=>{
    const {card}=fixture();connect();environment.GMAIL_SCHEDULER_WEBAPP_URL="https://attacker.example/macros/s/whatever/exec";
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SCHEDULER_NOT_CONFIGURED"});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("verifies a Caraaios Workspace deployment with a signed health request and does not schedule mail",async()=>{
    fixture();connect();
    const workspaceEndpoint="https://script.google.com/a/macros/caraaios.com/s/test-deployment_1/exec";
    environment.GMAIL_SCHEDULER_WEBAPP_URL=workspaceEndpoint;
    vi.mocked(fetch).mockImplementation(async(url,init)=>{
      expect(String(url)).toBe(workspaceEndpoint);
      expect(init?.method).toBe("POST");
      const envelope=JSON.parse(String(init?.body));
      expect(envelope.action).toBe("health");
      expect(envelope.payload).toEqual({senderEmail:EMAIL_SCHEDULE_SENDER});
      expect(envelope.signature).toBe(createHmac("sha256",secret).update(JSON.stringify([1,envelope.action,envelope.nonce,envelope.timestamp,envelope.payload])).digest("hex"));
      return Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true});
    });
    expect(await gmailSchedulerStatus()).toMatchObject({configured:true,connected:true,email:EMAIL_SCHEDULE_SENDER,timezone:"Europe/Paris"});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    "https://script.google.com/a/macros/other.example/s/test-deployment/exec",
    "https://script.google.com/a/macros/caraaios.com.evil.example/s/test-deployment/exec",
    "https://script.google.com.evil.example/a/macros/caraaios.com/s/test-deployment/exec",
    "http://script.google.com/a/macros/caraaios.com/s/test-deployment/exec",
    "https://script.google.com:443/a/macros/caraaios.com/s/test-deployment/exec",
    "https://script.google.com:8443/a/macros/caraaios.com/s/test-deployment/exec",
    "https://user:password@script.google.com/a/macros/caraaios.com/s/test-deployment/exec",
    "https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec?secret=should-not-leak",
    "https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec?",
    "https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec#fragment",
    "https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec#",
    "https://script.google.com/a/macros/caraaios.com/s/test-deployment/dev",
    "https://script.google.com/a/macros/caraaios.com/s/invalid%2Fdeployment/exec",
    "https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec/extra",
    "https://script.google.com/a/macros/other.example/../caraaios.com/s/test-deployment/exec",
    "https://script.google.com:443/macros/s/test-deployment/exec",
    "https://script.google.com/macros/s/test-deployment/exec?secret=should-not-leak",
    "https://script.google.com/macros/s/invalid%2Fdeployment/exec",
  ])("rejects untrusted or malformed scheduler URLs without contacting them (%s)",async(url)=>{
    fixture();connect();environment.GMAIL_SCHEDULER_WEBAPP_URL=url;
    expect(await gmailSchedulerStatus()).toMatchObject({configured:false,connected:false});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("schedules exactly once with the correct sender and signature, without recording a sent activity",async()=>{
    const {card,company}=fixture();connect();provider();
    const original=crm.listProspectEmailDrafts(company.id);
    const result=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    expect(result.schedule).toMatchObject({state:"scheduled",payload:{reviewKey:card.id,senderEmail:EMAIL_SCHEDULE_SENDER,recipientEmail:card.recipientEmail,subject:card.subject,body:bodyWithoutSignoff,signatureHtml:signature.html,signatureText:signature.text,scheduledAt:nextParisMorning(),timezone:"Europe/Paris"}});
    const submission=vi.mocked(fetch).mock.calls.filter(([url])=>String(url)===endpoint).map(([,init])=>JSON.parse(String(init?.body))).find(envelope=>envelope.action==="schedule");
    expect(submission.payload).toEqual(result.schedule.payload);
    expect(submission.payload.body).not.toContain("Dorian");
    expect(result.card.body).toBe(bodyWithoutSignoff);
    expect(crm.listProspectEmailDrafts(company.id)).toEqual(original);
    expect(result.card.state).toBe("scheduled");
    expect((await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")).alreadyScheduled).toBe(true);
    expect(actions()).toEqual(["health","schedule"]);
    expect(findEmailDelivery(card.id)).toBeNull();
    expect(crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound")).toHaveLength(0);
    expect(crm.getProspect(company.id)?.qualification.status).not.toBe("contacted");
    expect(()=>updateEmailReview(card.id,result.card.revision,"edit",{subject:"Changed",body:"Changed",recipientEmail:card.recipientEmail})).toThrow(/programmé/);
    expect(()=>reserveEmailDelivery(card.id,card.revision,EMAIL_SCHEDULE_SENDER,"DATA_ADMIN")).toThrow(/programmation/);
  });
  it("makes the current swipe HTTP action schedule-only",async()=>{
    const {card}=fixture();connect();provider();
    const response=await postEmail(request(card.id,"POST",{expectedRevision:card.revision}),{params:Promise.resolve({key:card.id})});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({scheduled:true,sent:false,card:{state:"scheduled"}});
    expect(actions()).toEqual(["health","schedule"]);
  });
  it("keeps the frozen message available after the original draft is changed or removed",async()=>{
    const {card,company,draft}=fixture();connect();provider();await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    crm.appendProspectEmailDraftVersion(company.id,draft.id,{expectedVersion:1,content:{subject:"New subject",body:"New body",contactId:card.contactId}});
    expect(getEmailReviewCard(card.id)).toMatchObject({state:"scheduled",subject:card.subject,body:bodyWithoutSignoff,signatureHtml:signature.html});
    emailReviewDatabase().prepare("DELETE FROM prospect_factory_email_drafts WHERE id=?").run(draft.id);
    expect(listEmailReviewCards()).toEqual([expect.objectContaining({id:card.id,state:"scheduled",subject:card.subject,body:bodyWithoutSignoff})]);
  });
  it("preserves a legacy Google snapshot through reuse, status checks and activity reconciliation",async()=>{
    const {card,company}=fixture();connect();
    const {schedule}=reserveEmailSchedule(card.id,card.revision,{email:EMAIL_SCHEDULE_SENDER,signature},nextParisMorning(),"DATA_ADMIN");
    const legacyPayload={...schedule.payload,body:card.body};
    emailReviewDatabase().prepare("UPDATE prospect_factory_email_schedules SET payload_json=?,state='scheduled' WHERE id=?").run(JSON.stringify(legacyPayload),schedule.id);
    expect(reserveEmailSchedule(card.id,card.revision,{email:EMAIL_SCHEDULE_SENDER,signature},nextParisMorning(),"DATA_ADMIN")).toMatchObject({reserved:false,schedule:{payload:legacyPayload}});
    expect(getEmailReviewCard(card.id)).toMatchObject({body:card.body,state:"scheduled"});
    provider((action,payload)=>{
      expect(action).toBe("status");
      return Response.json({ok:true,schedule:{id:payload.id,state:"sent",scheduledAt:legacyPayload.scheduledAt,providerMessageId:"legacy-cloud-receipt",sentAt:"2026-10-19T06:01:00.000Z"}});
    });
    await refreshEmailSchedule(card.id);await refreshEmailSchedule(card.id);
    expect(findEmailSchedule(card.id)?.payload).toEqual(legacyPayload);
    expect(findEmailDelivery(card.id)).toMatchObject({body:card.body,state:"sent"});
    expect(getEmailReviewCard(card.id)).toMatchObject({body:card.body,state:"sent"});
    const outbound=crm.listProspectActivities(company.id).filter(activity=>activity.direction==="outbound");
    expect(outbound).toHaveLength(1);
    expect(outbound[0].body).toBe(`${card.body}\n\n-- \n${signature.text}`);
    expect(actions()).toEqual(["status"]);
  });
  it("locks lost confirmations and reconciles by status without submitting again",async()=>{
    const {card,company}=fixture();connect();provider(()=>{throw new TypeError("Network interrupted after acceptance");});
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SCHEDULE_UNCERTAIN"});
    const reservation=findEmailSchedule(card.id)!;
    expect(reservation.state).toBe("schedule_unknown");
    await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    expect(actions().filter(a=>a==="schedule")).toHaveLength(1);
    provider((action,payload)=>{expect(action).toBe("status");return Response.json({ok:true,schedule:{id:payload.id,state:"scheduled",scheduledAt:reservation.payload.scheduledAt}});});
    expect((await refreshEmailSchedule(card.id)).state).toBe("scheduled");
    expect(crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound")).toHaveLength(0);
  });
  it("prevents concurrent reservations and double first contact across cards",async()=>{
    const {card}=fixture();const other=fixture();connect();provider();
    await Promise.all([scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN"),scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")]);
    expect(actions().filter(a=>a==="schedule")).toHaveLength(1);
    await expect(scheduleReviewedEmail(other.card.id,other.card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SCHEDULE_DUPLICATE"});
  });
  it("verifies the sender before any cloud reservation",async()=>{
    const {card}=fixture();connect("other@example.test");provider();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SCHEDULER_MAILBOX_MISMATCH"});
    expect(actions()).toEqual([]);expect(findEmailSchedule(card.id)).toBeNull();
  });
  it("blocks scheduling until the Google worker trigger is installed",async()=>{
    const {card}=fixture();connect();
    vi.mocked(fetch).mockImplementation(async(url)=>{
      if(String(url)==="https://oauth2.googleapis.com/token") return Response.json({access_token:"test-token"});
      return Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:false});
    });
    expect(await gmailSchedulerStatus()).toMatchObject({configured:true,connected:false});
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN")).rejects.toMatchObject({code:"EMAIL_SCHEDULER_NOT_CONNECTED"});
    expect(findEmailSchedule(card.id)).toBeNull();
  });
  it("rejects a stale displayed schedule date instead of silently choosing another day",async()=>{
    const {card}=fixture();connect();provider();
    await expect(scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN","2026-01-01T07:00:00.000Z")).rejects.toMatchObject({code:"EMAIL_SCHEDULE_DATE_CHANGED"});
    expect(fetch).not.toHaveBeenCalled();expect(findEmailSchedule(card.id)).toBeNull();
  });
  it("requires a provider receipt before logging an email as sent and repairs the journal idempotently",async()=>{
    const {card,company}=fixture();connect();provider();const reservation=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    provider((_action,payload)=>Response.json({ok:true,schedule:{id:payload.id,state:"sent",scheduledAt:reservation.schedule.payload.scheduledAt,providerMessageId:"gmail-cloud-receipt",sentAt:"2026-10-19T06:01:00.000Z"}}));
    vi.spyOn(crm,"addProspectActivity").mockImplementationOnce(()=>{throw new Error("Journal unavailable");});
    await expect(refreshEmailSchedule(card.id)).rejects.toThrow("Journal unavailable");
    expect(findEmailSchedule(card.id)?.state).toBe("sent");
    await refreshEmailSchedule(card.id);await refreshEmailSchedule(card.id);
    const outbound=crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound");
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({subject:card.subject,body:bodyWithoutSignoff+"\n\n-- \n"+signature.text,metadata:expect.objectContaining({sender_email:EMAIL_SCHEDULE_SENDER,provider_message_id:"gmail-cloud-receipt"})});
    expect(outbound[0].body.match(/Dorian/g)).toHaveLength(1);
    expect(getEmailReviewCard(card.id)).toMatchObject({state:"sent",activityRecorded:true});
    expect(actions().filter(a=>a==="schedule")).toHaveLength(1);
  });
  it("does not treat missing or mismatched Google receipts as a send",async()=>{
    const {card,company}=fixture();connect();provider();const reservation=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    provider((_action,payload)=>Response.json({ok:true,schedule:{id:payload.id,state:"sent",scheduledAt:reservation.schedule.payload.scheduledAt}}));
    await expect(refreshEmailSchedule(card.id)).rejects.toMatchObject({code:"EMAIL_SCHEDULE_UNCERTAIN"});
    expect(findEmailSchedule(card.id)?.state).toBe("scheduled");expect(findEmailDelivery(card.id)).toBeNull();
    expect(crm.listProspectActivities(company.id).filter(a=>a.direction==="outbound")).toHaveLength(0);
  });
  it("requires confirmed Google cancellation before allowing edits and a new reservation",async()=>{
    const {card}=fixture();connect();provider();const first=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    provider(()=>{throw new Error("Connection interrupted");});
    await expect(cancelEmailSchedule(card.id)).rejects.toMatchObject({code:"EMAIL_SCHEDULE_UNCERTAIN"});
    expect(()=>updateEmailReview(card.id,getEmailReviewCard(card.id).revision,"review")).toThrow(/programmé/);
    provider();expect((await cancelEmailSchedule(card.id)).state).toBe("cancelled");
    const current=getEmailReviewCard(card.id);
    const edited=updateEmailReview(card.id,current.revision,"edit",{subject:"Revised subject",body:card.body,recipientEmail:card.recipientEmail});
    const next=await scheduleReviewedEmail(card.id,edited.revision,"DATA_ADMIN");
    expect(next.schedule.id).not.toBe(first.schedule.id);expect(next.schedule.payload.subject).toBe("Revised subject");
  });
  it("protects schedule status and cancellation endpoints with CRM auth and origin checks",async()=>{
    const {card}=fixture();const context={params:Promise.resolve({key:card.id})};
    expect((await getSchedule(request(card.id,"GET",undefined,false),context)).status).toBe(401);
    expect((await deleteSchedule(request(card.id,"DELETE",undefined,false),context)).status).toBe(401);
    const cross=request(card.id,"DELETE");cross.headers.set("origin","https://attacker.test");
    expect((await deleteSchedule(cross,context)).status).toBe(403);expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects a stale cancellation instead of cancelling a newer frozen reservation",async()=>{
    const {card}=fixture();connect();provider();
    const {card:scheduledCard}=await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    const context={params:Promise.resolve({key:card.id})};
    const previousCalls=vi.mocked(fetch).mock.calls.length;
    const stale=await deleteSchedule(request(card.id,"DELETE",{expectedRevision:card.revision}),context);
    expect(stale.status).toBe(409);expect(vi.mocked(fetch).mock.calls.length).toBe(previousCalls);
    const correct=await deleteSchedule(request(card.id,"DELETE",{expectedRevision:scheduledCard.revision}),context);
    expect(correct.status).toBe(200);expect(await correct.json()).toMatchObject({cancelled:true,card:{state:"ready"}});
  });
  it("never uses the activity repair action to submit an unsent or merely scheduled message",async()=>{
    const {card}=fixture();connect();provider();
    const context={params:Promise.resolve({key:card.id})};
    const repair=()=>postEmail(request(card.id,"POST",{action:"repair_activity",expectedRevision:card.revision}),context);
    expect((await repair()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
    await scheduleReviewedEmail(card.id,card.revision,"DATA_ADMIN");
    const count=vi.mocked(fetch).mock.calls.length;
    expect((await repair()).status).toBe(409);expect(vi.mocked(fetch).mock.calls.length).toBe(count);
  });
});

function queuedSchedule(index=0,scheduledAt=new Date(Date.now()-60_000).toISOString()) {
  const {card,company}=fixture(`scheduled-${index}@example.test`);
  const {schedule}=reserveEmailSchedule(card.id,card.revision,{email:EMAIL_SCHEDULE_SENDER,signature},scheduledAt,"DATA_ADMIN");
  return {company,schedule:markEmailSchedule(card.id,schedule.id,"scheduled")};
}
function sentReceipt(schedule:EmailSchedule) {
  return {id:schedule.id,state:"sent",scheduledAt:schedule.payload.scheduledAt,providerMessageId:`receipt-${schedule.id}`,sentAt:new Date(Date.now()-1_000).toISOString()};
}
describe("bounded automatic Google receipt reconciliation",()=>{
  it("drains more than 200 due messages across bounded batches and updates activities, status and weekly metrics once",async()=>{
    const queued=Array.from({length:205},(_,index)=>queuedSchedule(index));
    // Batch size is under test here; machine/SQLite speed must not consume the separate wall-clock guard.
    vi.spyOn(Date,"now").mockReturnValue(Date.now());
    const byId=new Map(queued.map(item=>[item.schedule.id,item.schedule]));
    provider((action,payload)=>{
      expect(action).toBe("status");expect(payload.senderEmail).toBe(EMAIL_SCHEDULE_SENDER);
      const ids=payload.ids as string[];
      expect(ids.length).toBeLessThanOrEqual(200);
      return Response.json({ok:true,schedules:ids.map(id=>sentReceipt(byId.get(id)!))});
    });
    const first=await reconcileEmailSchedules();
    expect(first).toMatchObject({changed:200,pending:5});
    expect(Date.parse(first.nextCheckAt!)-Date.now()).toBeLessThanOrEqual(1_000);
    expect(await reconcileEmailSchedules()).toEqual({changed:5,pending:0,nextCheckAt:null});
    expect(await reconcileEmailSchedules()).toEqual({changed:0,pending:0,nextCheckAt:null});
    expect(actions()).toEqual(["status","status"]);
    const stats=crm.getProspectActivityStats(new Date(Date.now()-3_600_000).toISOString(),new Date().toISOString());
    expect(stats).toMatchObject({newContactsApproached:205,approachEvents:205});
    expect(queued.every(item=>crm.getProspect(item.company.id)?.qualification.status==="contacted")).toBe(true);
  },60_000);
  it("repairs persisted sent receipts locally even without scheduler credentials, preserving the actual send time",async()=>{
    const {schedule,company}=queuedSchedule();
    const receipt=sentReceipt(schedule);
    markEmailSchedule(schedule.reviewKey,schedule.id,"sent","",receipt);
    delete environment.GMAIL_SCHEDULER_WEBAPP_URL;
    expect(await reconcileEmailSchedules()).toEqual({changed:1,pending:0,nextCheckAt:null});
    expect(await reconcileEmailSchedules()).toEqual({changed:0,pending:0,nextCheckAt:null});
    const activity=crm.listProspectActivities(company.id).filter(item=>item.type==="email");
    expect(activity).toHaveLength(1);expect(activity[0].occurredAt).toBe(receipt.sentAt);
    expect(findEmailDelivery(schedule.reviewKey)?.activityId).toBe(activity[0].id);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("leaves future reservations untouched and exposes their first due check",async()=>{
    const due=new Date(Date.now()+86_400_000).toISOString();
    queuedSchedule(0,due);
    expect(await reconcileEmailSchedules()).toEqual({changed:0,pending:1,nextCheckAt:due});
    expect(fetch).not.toHaveBeenCalled();
  });
  it("shares simultaneous reconciliations instead of duplicating provider requests",async()=>{
    const {schedule}=queuedSchedule();
    let respond!:(value:Response)=>void;
    provider(()=>new Promise<Response>(resolve=>{respond=resolve;}));
    const first=reconcileEmailSchedules();
    const second=reconcileEmailSchedules();
    expect(first).toBe(second);
    respond(Response.json({ok:true,schedules:[sentReceipt(schedule)]}));
    expect(await first).toEqual({changed:1,pending:0,nextCheckAt:null});
    expect(await second).toEqual({changed:1,pending:0,nextCheckAt:null});
    expect(actions()).toEqual(["status"]);
  });
  it("backs off failed status batches durably while allowing the next batch to progress",async()=>{
    const queued=Array.from({length:201},(_,index)=>queuedSchedule(index));
    const byId=new Map(queued.map(item=>[item.schedule.id,item.schedule]));
    let attempts=0;
    provider((_action,payload)=>{
      if(++attempts===1) throw new Error("Google unavailable");
      return Response.json({ok:true,schedules:(payload.ids as string[]).map(id=>sentReceipt(byId.get(id)!))});
    });
    expect(await reconcileEmailSchedules()).toMatchObject({changed:0,pending:201});
    const next=await reconcileEmailSchedules();
    expect(next).toMatchObject({changed:1,pending:200});
    expect(Date.parse(next.nextCheckAt!)).toBeGreaterThan(Date.now()+20_000);
    crm.closeProspectCrmDatabase();
    expect(await reconcileEmailSchedules()).toMatchObject({changed:0,pending:200});
    expect(actions()).toEqual(["status","status"]);
    expect(emailReviewDatabase().prepare("SELECT count(*) AS count FROM prospect_factory_email_deliveries").get()).toMatchObject({count:1});
  },20_000);
  it("repairs a journal failure on a later automatic pass without contacting Google or logging twice",async()=>{
    const {schedule,company}=queuedSchedule();
    provider(()=>Response.json({ok:true,schedules:[sentReceipt(schedule)]}));
    vi.spyOn(crm,"addProspectActivity").mockImplementationOnce(()=>{throw new Error("Journal temporarily unavailable");});
    expect(await reconcileEmailSchedules()).toMatchObject({changed:1,pending:1});
    expect(findEmailSchedule(schedule.reviewKey)?.state).toBe("sent");
    emailReviewDatabase().prepare("UPDATE prospect_factory_email_schedule_checks SET next_check_at='2000-01-01T00:00:00.000Z'").run();
    expect(await reconcileEmailSchedules()).toEqual({changed:1,pending:0,nextCheckAt:null});
    expect(await reconcileEmailSchedules()).toEqual({changed:0,pending:0,nextCheckAt:null});
    expect(actions()).toEqual(["status"]);
    expect(crm.listProspectActivities(company.id).filter(activity=>activity.type==="email")).toHaveLength(1);
  });
  it("does not invent receipts for missing, duplicate or malformed batch results",async()=>{
    const valid=queuedSchedule(0),duplicate=queuedSchedule(1),invalid=queuedSchedule(2),missing=queuedSchedule(3);
    provider(()=>Response.json({ok:true,schedules:[sentReceipt(valid.schedule),sentReceipt(duplicate.schedule),sentReceipt(duplicate.schedule),{id:invalid.schedule.id,state:"bogus"}]}));
    expect(await reconcileEmailSchedules()).toMatchObject({changed:1,pending:3});
    for(const item of [duplicate,invalid,missing]) {
      expect(findEmailSchedule(item.schedule.reviewKey)?.state).toBe("scheduled");
      expect(findEmailDelivery(item.schedule.reviewKey)).toBeNull();
    }
    expect(actions()).toEqual(["status"]);
  });
  it("uses leases across independent database claims and recovers expired leases",()=>{
    queuedSchedule();
    const now=Date.now();
    const first=claimEmailSchedulesToReconcile(200,now);
    expect(first).toHaveLength(1);
    expect(claimEmailSchedulesToReconcile(200,now+1_000)).toHaveLength(0);
    expect(claimEmailSchedulesToReconcile(200,now+30_001).map(item=>item.id)).toEqual(first.map(item=>item.id));
  });
  it("yields unprocessed checks when its runtime budget expires and resumes without changing send state",async()=>{
    const {schedule}=queuedSchedule();
    let now=Date.now();
    vi.spyOn(Date,"now").mockImplementation(()=>now);
    let attempts=0;
    provider(()=>{
      if(++attempts===1) now+=10_001;
      return Response.json({ok:true,schedules:[sentReceipt(schedule)]});
    });
    expect(await reconcileEmailSchedules()).toMatchObject({changed:0,pending:1});
    expect(findEmailSchedule(schedule.reviewKey)?.state).toBe("scheduled");
    expect(findEmailDelivery(schedule.reviewKey)).toBeNull();
    expect(await reconcileEmailSchedules()).toEqual({changed:1,pending:0,nextCheckAt:null});
    expect(actions()).toEqual(["status","status"]);
  });
  it.each([[0,0],[1500,1500],[-1,null],[1.5,null],["100",null],[undefined,null]])("exposes only a valid remaining Gmail quota (%s)",async(quota,expected)=>{
    fixture();connect();
    vi.mocked(fetch).mockResolvedValue(Response.json({ok:true,email:EMAIL_SCHEDULE_SENDER,timeZone:"Europe/Paris",triggerInstalled:true,quotaRemaining:quota}));
    expect(await gmailSchedulerStatus()).toMatchObject({connected:true,quotaRemaining:expected});
  });
});
