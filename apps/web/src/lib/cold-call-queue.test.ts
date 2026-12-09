import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll,beforeAll,beforeEach,describe,expect,it } from "vitest";

const directory=mkdtempSync(join(tmpdir(),"caraaios-call-queue-test-"));
const databasePath=join(directory,"crm.sqlite");
process.env.PROSPECTS_CRM_DB_PATH=databasePath;
let crm:typeof import("./prospect-factory-crm-db");
let calls:typeof import("./cold-call-db");
let queue:typeof import("./cold-call-queue");
let routes:typeof import("../app/api/prospect-factory/calls/queue/route");
let nextRoute:typeof import("../app/api/prospect-factory/calls/queue/next/route");
beforeAll(async()=>{crm=await import("./prospect-factory-crm-db");calls=await import("./cold-call-db");queue=await import("./cold-call-queue");routes=await import("../app/api/prospect-factory/calls/queue/route");nextRoute=await import("../app/api/prospect-factory/calls/queue/next/route");});
beforeEach(()=>{crm.closeProspectCrmDatabase();for(const suffix of ["","-shm","-wal"])rmSync(databasePath+suffix,{force:true});process.env.ADMIN_ACCESS_TOKEN="queue-test-token";process.env.ADMIN_SESSION_SECRET="queue-test-secret";process.env.ADMIN_ROLE="DATA_ADMIN";});
afterAll(()=>{crm.closeProspectCrmDatabase();rmSync(directory,{recursive:true,force:true});});
function account(name:string,priority:"high"|"normal"|"low"="normal"){
  const prospect=crm.addProspect({warehouseId:`manual:${name}`,snapshot:{dedupeKey:`test:queue:${name}`,companyName:`Simulation — ${name}`,commercialName:null,country:"France",territory:"France",region:null,city:null,vertical:null,recordOrigin:"manual",sourceUrls:"",leadScore:0,certification:"bronze"},qualification:{priority}});
  const contact=crm.createProspectContact(prospect.id,{name:`Contact simulé ${name}`,phone:"+33100000000",verifiedTitle:"Responsable reporting",evidenceType:"to_confirm"});
  return {prospect,contact,input:{prospectId:prospect.id,contactId:contact.id,requestId:`enqueue:${name}`}};
}

describe("persistent call queue",()=>{
  it("keeps different named extensions and a mobile on one contact without duplicating a queued person",()=>{
    const fixture=account("multiple-phones");
    const phoneNumbers=[
      {number:"+17346191250",extension:"741",label:"Bureau"},
      {number:"+17346191250",extension:"750",label:"Bureau"},
      {number:"+17343919185",label:"Mobile"},
      {number:"+17343919185",label:"Mobile répété"}
    ];
    const input={...fixture.input,phoneNumbers};
    const added=queue.enqueueCall(input);
    expect(added.entry.phoneNumbers).toEqual(phoneNumbers.slice(0,3));
    expect(queue.enqueueCall(input).entry.id).toBe(added.entry.id);
    expect(queue.listCallQueue().counts.waiting).toBe(1);
    expect(calls.listCallSessions(fixture.prospect.id)).toHaveLength(0);
    crm.closeProspectCrmDatabase();
    expect(queue.listCallQueue().entries[0].phoneNumbers).toEqual(phoneNumbers.slice(0,3));
  });

  it("adds a verified number to an existing entry while preserving its place and the other entries",()=>{
    const first=account("phone-import-first"),second=account("phone-import-second");
    const initial=queue.enqueueCall(first.input).entry;
    const other=queue.enqueueCall(second.input).entry;
    const imported=queue.enqueueCall({...first.input,requestId:"phone-import",phoneNumbers:[{number:"+33634481629",label:"Mobile"}]}).entry;
    expect(imported).toMatchObject({id:initial.id,position:initial.position,status:initial.status,sessionId:null,phone:first.contact.phone});
    expect(queue.listCallQueue().entries.map(row=>row.id)).toEqual([initial.id,other.id]);
    expect(crm.getProspect(first.prospect.id)?.contacts.find(c=>c.id===first.contact.id)?.phone).toBe(first.contact.phone);
    expect(()=>queue.enqueueCall({...first.input,requestId:"invalid-phone-import",phoneNumbers:[{number:"+33123;tel:bad",label:"Mobile"}]})).toThrow();
  });

  it("uses actual CRM identity and priority, persists default order and allows manual ordering above that default",()=>{
    const low=account("low","low"),normal=account("normal"),high=account("high","high");
    queue.enqueueCall(low.input);queue.enqueueCall(normal.input);queue.enqueueCall(high.input);
    const state=queue.listCallQueue();
    expect(state.entries.map(e=>e.contactId)).toEqual([high.contact.id,normal.contact.id,low.contact.id]);
    expect(state.entries[0]).toMatchObject({companyName:high.prospect.snapshot.companyName,contactName:high.contact.name,phone:high.contact.phone,title:"Responsable reporting",priority:"high"});
    const lower=state.entries[2];
    const moved=queue.updateCallQueue(lower.id,{expectedRevision:lower.revision,action:"move_up"});
    expect(moved.entries.map(e=>e.contactId)).toEqual([high.contact.id,low.contact.id,normal.contact.id]);
    const prioritized=queue.updateCallQueue(lower.id,{expectedRevision:moved.entry.revision,action:"prioritize"});
    expect(prioritized.entries[0].id).toBe(lower.id);expect(prioritized.entry.priority).toBe("high");
    crm.closeProspectCrmDatabase();
    expect(queue.listCallQueue().entries.map(e=>e.id)).toEqual(prioritized.entries.map(e=>e.id));
  });

  it("deduplicates active contacts and preserves every enqueue request receipt after completion",()=>{
    const first=account("first");
    const initial=queue.enqueueCall(first.input);
    expect(queue.enqueueCall(first.input).entry.id).toBe(initial.entry.id);
    expect(queue.enqueueCall({...first.input,requestId:"second-click"}).entry.id).toBe(initial.entry.id);
    expect(queue.listCallQueue().counts.waiting).toBe(1);
    const opened=queue.launchNextCall();
    calls.closeCallSession(opened.session!.id,{expectedRevision:opened.session!.revision,review:opened.session!.review},"DATA_ADMIN");
    expect(queue.listCallQueue().counts.done).toBe(1);
    expect(queue.enqueueCall({...first.input,requestId:"second-click"}).entry.id).toBe(initial.entry.id);
    expect(queue.listCallQueue().counts.waiting).toBe(0);
    expect(queue.enqueueCall({...first.input,requestId:"deliberate-new-call"}).entry.id).not.toBe(initial.entry.id);
    const other=account("other");
    expect(()=>queue.enqueueCall({...other.input,requestId:first.input.requestId})).toThrow(/déjà été utilisée/);
  });

  it("claims only one session, resumes retry and next requests, then advances after closure without mixing transcripts",()=>{
    const first=account("first"),second=account("second");
    const queued=queue.enqueueCall(first.input);queue.enqueueCall(second.input);
    const opened=queue.updateCallQueue(queued.entry.id,{expectedRevision:queued.entry.revision,action:"launch"});
    expect(opened.session).toMatchObject({prospectId:first.prospect.id,contactId:first.contact.id,status:"preparing"});
    const retry=queue.updateCallQueue(queued.entry.id,{expectedRevision:queued.entry.revision,action:"launch"});
    expect(retry.session?.id).toBe(opened.session?.id);
    expect(queue.launchNextCall().session?.id).toBe(opened.session?.id);
    expect(calls.listCallSessions(first.prospect.id)).toHaveLength(1);
    const other=opened.entries.find(e=>e.contactId===second.contact.id)!;
    expect(()=>queue.updateCallQueue(other.id,{expectedRevision:other.revision,action:"launch"})).toThrow(/déjà ouvert/);
    const transcript=calls.importCallTranscript(opened.session!.id,{format:"text",text:"Premier appel simulé — contenu privé distinct"});
    calls.closeCallSession(transcript.id,{expectedRevision:transcript.revision,review:{...transcript.review,outcome:"no_answer"}},"DATA_ADMIN");
    const next=queue.launchNextCall();
    expect(next.entry.contactId).toBe(second.contact.id);expect(next.session?.id).not.toBe(opened.session?.id);
    expect(next.session?.segments).toHaveLength(0);
    expect(calls.getCallSession(opened.session!.id)?.segments[0].text).toContain("Premier appel");
    expect(next.counts).toMatchObject({done:1,in_progress:1,waiting:0});
  });

  it("rejects a contact from another account and never opens or requeues a do-not-contact record",()=>{
    const first=account("first"),other=account("other");
    expect(()=>queue.enqueueCall({...first.input,contactId:other.contact.id})).toThrow(/n’appartient/);
    const waiting=queue.enqueueCall(first.input);
    const outside=calls.createCallSession({prospectId:first.prospect.id,contactId:first.contact.id,requestId:"external-simulated-session"});
    calls.closeCallSession(outside.id,{expectedRevision:outside.revision,review:{...outside.review,outcome:"do_not_contact"}},"DATA_ADMIN");
    expect(queue.listCallQueue().entries[0].blocked).toBe(true);
    expect(()=>queue.updateCallQueue(waiting.entry.id,{expectedRevision:waiting.entry.revision,action:"launch"})).toThrow(/ne plus être appelé/);
    expect(()=>queue.enqueueCall({...first.input,requestId:"new-request"})).toThrow(/ne plus être appelé/);
    expect(()=>queue.launchNextCall()).toThrow(/Aucun contact appelable/);
    const eligible=queue.enqueueCall(other.input);
    expect(queue.launchNextCall().entry.id).toBe(eligible.entry.id);
  });

  it("skips explicitly, restores safely, and rejects stale ordering or duplicate restored contacts",()=>{
    const first=account("first"),second=account("second");
    const one=queue.enqueueCall(first.input);const two=queue.enqueueCall(second.input);
    const updatedFirst=queue.listCallQueue().entries.find(e=>e.id===one.entry.id)!;
    const moved=queue.updateCallQueue(two.entry.id,{expectedRevision:two.entry.revision,action:"move_up"});
    expect(()=>queue.updateCallQueue(updatedFirst.id,{expectedRevision:updatedFirst.revision,action:"move_down"})).toThrow(/file a changé/);
    const skipped=queue.updateCallQueue(moved.entry.id,{expectedRevision:moved.entry.revision,action:"skip"});
    expect(skipped.entry.status).toBe("skipped");
    const restored=queue.updateCallQueue(skipped.entry.id,{expectedRevision:skipped.entry.revision,action:"restore"});
    expect(restored.entry.status).toBe("waiting");
    const skippedAgain=queue.updateCallQueue(restored.entry.id,{expectedRevision:restored.entry.revision,action:"skip"});
    queue.enqueueCall({...second.input,requestId:"new-row-after-skip"});
    expect(()=>queue.updateCallQueue(skippedAgain.entry.id,{expectedRevision:skippedAgain.entry.revision,action:"restore"})).toThrow(/déjà présent/);
  });

  it("can prepare a new session if an unfinished linked session was explicitly deleted",()=>{
    const fixture=account("first");queue.enqueueCall(fixture.input);
    const initial=queue.launchNextCall();calls.deleteCallSession(initial.session!.id);
    expect(queue.listCallQueue().entries[0]).toMatchObject({status:"waiting",sessionId:null});
    const resumed=queue.launchNextCall();expect(resumed.session?.id).not.toBe(initial.session?.id);
    expect(resumed.entry.contactId).toBe(fixture.contact.id);
  });
  it("keeps two contacts at the same company separate and requires a new queue item after a skipped session was later closed",()=>{
    const first=account("same-company");
    const other=crm.createProspectContact(first.prospect.id,{name:"Deuxième interlocuteur simulé",evidenceType:"to_confirm"});
    const one=queue.enqueueCall(first.input);
    const two=queue.enqueueCall({prospectId:first.prospect.id,contactId:other.id,requestId:"same-company-other-contact"});
    expect(two.counts.waiting).toBe(2);expect(two.entry.id).not.toBe(one.entry.id);
    const opened=queue.launchNextCall();
    const skipped=queue.updateCallQueue(opened.entry.id,{expectedRevision:opened.entry.revision,action:"skip"});
    calls.closeCallSession(opened.session!.id,{expectedRevision:opened.session!.revision,review:opened.session!.review},"DATA_ADMIN");
    expect(()=>queue.updateCallQueue(skipped.entry.id,{expectedRevision:skipped.entry.revision,action:"restore"})).toThrow(/déjà clôturée/);
    const next=queue.launchNextCall();expect(next.session?.prospectId).toBe(first.prospect.id);expect(next.session?.contactId).toBe(other.id);
  });
});

it("protects the global queue with CRM permissions and exposes an actionable empty state",async()=>{
  expect((await routes.GET(new NextRequest("http://localhost/api/prospect-factory/calls/queue"))).status).toBe(401);
  process.env.ADMIN_ROLE="MODERATOR";
  const authRequest=()=>new NextRequest("http://localhost/api/prospect-factory/calls/queue",{headers:{"x-admin-token":"queue-test-token"}});
  expect((await routes.GET(authRequest())).status).toBe(403);
  process.env.ADMIN_ROLE="DATA_ADMIN";
  const listed=await routes.GET(authRequest());expect(await listed.json()).toEqual({entries:[],counts:{waiting:0,in_progress:0,done:0,skipped:0}});
  const next=await nextRoute.POST(new NextRequest("http://localhost/api/prospect-factory/calls/queue/next",{method:"POST",headers:{"x-admin-token":"queue-test-token","content-type":"application/json"},body:"{}"}));
  expect(next.status).toBe(404);expect(await next.json()).toMatchObject({code:"QUEUE_EMPTY"});
});
