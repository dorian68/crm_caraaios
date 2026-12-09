import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll,beforeAll,beforeEach,describe,expect,it } from "vitest";
import type { CallReview, CallSuggestion } from "./cold-call-contract";
import { INITIAL_CALL_PLAYBOOK } from "./cold-call-playbook";

const directory=mkdtempSync(join(tmpdir(),"caraaios-calls-test-"));
process.env.PROSPECTS_CRM_DB_PATH=join(directory,"crm.sqlite");
let crm:typeof import("./prospect-factory-crm-db");
let calls:typeof import("./cold-call-db");
beforeAll(async()=>{crm=await import("./prospect-factory-crm-db");calls=await import("./cold-call-db");});
beforeEach(()=>{crm.closeProspectCrmDatabase();for(const suffix of ["","-shm","-wal"])rmSync(process.env.PROSPECTS_CRM_DB_PATH+suffix,{force:true});});
afterAll(()=>{crm.closeProspectCrmDatabase();rmSync(directory,{recursive:true,force:true});});
function account(name="Simulation — exemple") {
  const p=crm.addProspect({warehouseId:`manual:${name}`,snapshot:{dedupeKey:`test:${name}`,companyName:name,commercialName:null,country:"France",territory:"France",region:null,city:null,vertical:"Simulation",recordOrigin:"manual",sourceUrls:"",leadScore:0,certification:"bronze"}});
  const c=crm.createProspectContact(p.id,{name:"Contact simulé",evidenceType:"to_confirm"});
  return {p,c};
}
function create(name?:string){const {p,c}=account(name);return calls.createCallSession({prospectId:p.id,contactId:c.id,requestId:`test:${p.id}`});}
const review:CallReview={outcome:"follow_up",summary:"Échange simulé pour vérification",learned:"",toConfirm:"Périmètre à confirmer",nextAction:"Rappeler le contact",callbackAt:"2026-11-02T09:00:00.000Z",proposals:[],followUpDraft:""};

describe("manual call persistence and isolation",()=>{
  it("preserves notes and the immutable playbook across reload, scenario changes and later revisions",()=>{
    const call=create();
    const edited=calls.patchCallSession(call.id,{expectedRevision:call.revision,notes:"Note saisie pendant l’appel",scenarioId:"budget",status:"active"});
    const back=calls.patchCallSession(call.id,{expectedRevision:edited.revision,goBack:true});
    expect(back.scenarioId).toBe("reception");expect(back.notes).toBe(edited.notes);
    calls.saveCallPlaybook({...call.playbook,name:"Nouvelle édition",scenarios:call.playbook.scenarios.map(s=>({...s,phrase:"Formulation modifiée"}))},call.playbook.version);
    crm.closeProspectCrmDatabase();
    expect(calls.getCallSession(call.id)?.playbook).toEqual(call.playbook);
    expect(calls.getCallSession(call.id)?.notes).toBe(edited.notes);
    expect(calls.listCallPlaybooks()[0].version).toBe(call.playbook.version+1);
  });
  it("adds the improved seed without rewriting a historical session or an operator edition",()=>{
    const call=create();
    const db=crm.getProspectCrmDatabase();
    const historical={...call,playbook:INITIAL_CALL_PLAYBOOK,notes:"SIMULATION : historique à préserver"};
    db.prepare("UPDATE cold_call_sessions SET payload=? WHERE id=?").run(JSON.stringify(historical),call.id);
    calls.migrateColdCalls();
    expect(calls.getCallSession(call.id)).toEqual(historical);
    expect(calls.listCallPlaybooks().find(item=>item.id===INITIAL_CALL_PLAYBOOK.id)?.scenarios.some(item=>item.id==="callback_confirmed")).toBe(true);
    const current=calls.listCallPlaybooks().find(item=>item.id===INITIAL_CALL_PLAYBOOK.id)!;
    const custom=calls.saveCallPlaybook({...current,name:"Édition personnelle conservée"},current.version);
    calls.migrateColdCalls();
    expect(calls.listCallPlaybooks().find(item=>item.id===current.id)).toEqual(custom);
  });
  it("rejects a contact from another account and creation key reuse with another contact",()=>{
    const one=account("un"),two=account("deux");
    expect(()=>calls.createCallSession({prospectId:one.p.id,contactId:two.c.id,requestId:"cross"})).toThrow(/n’appartient/);
    const first=calls.createCallSession({prospectId:one.p.id,contactId:one.c.id,requestId:"retry"});
    expect(calls.createCallSession({prospectId:one.p.id,contactId:one.c.id,requestId:"retry"}).id).toBe(first.id);
    expect(()=>calls.createCallSession({prospectId:two.p.id,contactId:two.c.id,requestId:"retry"})).toThrow(/déjà utilisée/);
  });
  it("protects contact attribution while a preparing call exists, and permits deletion after that session is removed",()=>{
    const call=create();
    expect(()=>crm.deleteProspectContact(call.prospectId,call.contactId)).toThrow(/Ce contact possède des sessions d’appel/);
    expect(crm.getProspect(call.prospectId)?.contacts.some(contact=>contact.id===call.contactId)).toBe(true);
    expect(calls.getCallSession(call.id)?.contactId).toBe(call.contactId);
    calls.deleteCallSession(call.id);
    expect(crm.deleteProspectContact(call.prospectId,call.contactId)).toBe(true);
    expect(crm.getProspect(call.prospectId)?.contacts).toHaveLength(0);
  });
  it("closes a manual call without dependencies and validates its native activity and follow-up only once",()=>{
    const call=create();
    const closed=calls.closeCallSession(call.id,{expectedRevision:call.revision,review},"DATA_ADMIN");
    const retry=calls.closeCallSession(call.id,{expectedRevision:call.revision,review},"DATA_ADMIN");
    expect(retry.activityId).toBe(closed.activityId);
    const activities=crm.listProspectActivities(call.prospectId).filter(a=>a.type==="call");
    expect(activities).toHaveLength(1);expect(activities[0].contactId).toBe(call.contactId);
    expect(crm.getProspect(call.prospectId)?.qualification.nextActionAt).toBe(review.callbackAt);
    expect(calls.getCallSession(call.id)?.status).toBe("closed");
  });
});

describe("transcription reconciliation",()=>{
  it("isolates two consecutive calls and refuses a Meetily meeting bound elsewhere",()=>{
    const first=create();
    const second=calls.createCallSession({prospectId:first.prospectId,contactId:first.contactId,requestId:"second"});
    calls.importCallTranscript(first.id,{format:"text",text:"Simulation du premier appel"});
    expect(calls.getCallSession(second.id)?.segments).toEqual([]);
    const bound=calls.patchCallSession(first.id,{expectedRevision:calls.getCallSession(first.id)!.revision,meetily:{meetingId:"meeting-one",recordingId:null}});
    expect(()=>calls.patchCallSession(second.id,{expectedRevision:second.revision,meetily:{meetingId:"meeting-one",recordingId:null}})).toThrow(/autre appel/);
    expect(()=>calls.importCallTranscript(second.id,{format:"json",text:'{"segments":[{"id":"1","text":"Autre appel"}]}',sourceId:"meetily:meeting-one",meetingId:"meeting-one"})).toThrow(/explicitement/);
    expect(bound.meetily?.meetingId).toBe("meeting-one");
  });
  it("deduplicates repeated notifications, updates corrections and removes retracted snapshot segments",()=>{
    const call=create();
    const bound=calls.patchCallSession(call.id,{expectedRevision:1,meetily:{meetingId:"meeting",recordingId:null}});
    const input={format:"json" as const,sourceId:"meetily:meeting",meetingId:"meeting",eventId:"e1",text:JSON.stringify({segments:[{id:"1",text:"Nous utilisons un ER",startMs:0,speaker:"1"},{id:"2",text:"Phrase provisoire",startMs:300}]})};
    const imported=calls.importCallTranscript(bound.id,input);
    const repeated=calls.importCallTranscript(bound.id,input);
    expect(repeated.revision).toBe(imported.revision);expect(repeated.segments).toHaveLength(2);
    const assigned=calls.patchCallSession(call.id,{expectedRevision:repeated.revision,segmentRoles:{[repeated.segments[0].id]:"prospect"}});
    const corrected=calls.importCallTranscript(call.id,{...input,eventId:"e2",reconcile:true,text:JSON.stringify({segments:[{id:"1",text:"Nous utilisons un ERP",startMs:0,endMs:250,speaker:"1"}]})});
    expect(corrected.segments).toHaveLength(1);expect(corrected.segments[0]).toMatchObject({text:"Nous utilisons un ERP",speakerRole:"prospect",startMs:0,endMs:250});
    expect(corrected.revision).toBe(assigned.revision+1);
    expect(()=>calls.importCallTranscript(call.id,{...input,text:'{"segments":[{"id":"1","text":"Contenu divergent"}]}'})).toThrow(/autre contenu/);
  });
  it("retains unknown speaker and timestamp uncertainty in plain text and supports subtitle timestamps",()=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"text",text:"Phrase sans métadonnées"});
    expect(imported.segments[0]).toMatchObject({speaker:null,speakerRole:"unknown",startMs:null,endMs:null});
    const timed=calls.importCallTranscript(call.id,{format:"srt",text:"1\n00:00:01,500 --> 00:00:03,000\nUne phrase simulée\n"});
    expect(timed.segments.find(s=>s.text==="Une phrase simulée")).toMatchObject({startMs:1500,endMs:3000,speaker:null});
  });
});

describe("manual decisions and review safety",()=>{
  it("honors a validated phone-only preference without disqualifying the account or a written follow-up",()=>{
    const call=create();
    const quote="Ne m’appelez plus au téléphone, mais envoyez-moi un e-mail.";
    const imported=calls.importCallTranscript(call.id,{format:"json",text:JSON.stringify({segments:[{id:"preference",text:quote,speakerRole:"prospect"}]})});
    const closed=calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:{...review,callbackAt:null,nextAction:"Préparer le suivi par e-mail",proposals:[{id:"phone-pref",field:"phonePreference",value:quote,sourceSegmentIds:[imported.segments[0].id],accepted:true}] }},"DATA_ADMIN");
    expect(closed.review.outcome).toBe("follow_up");
    expect(crm.getProspect(call.prospectId)?.qualification.status).not.toBe("disqualified");
    expect(crm.getProspect(call.prospectId)?.qualification.nextActionLabel).toBe("Préparer le suivi par e-mail");
    expect(()=>calls.createCallSession({prospectId:call.prospectId,contactId:call.contactId,requestId:"forbidden-phone-retry"})).toThrow(/ne plus être appelé/);
    expect(crm.listProspectActivities(call.prospectId).filter(item=>item.type==="call")).toHaveLength(1);
  });
  it.each([
    ["Ne m’appelez pas aujourd’hui, rappelez demain.","prospect"],
    ["Ne m’appelez plus au téléphone, mais envoyez-moi un e-mail.","unknown"],
  ] as const)("does not create a phone block from a report or unconfirmed speaker: %s",(quote,speakerRole)=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"json",text:JSON.stringify({segments:[{id:"preference",text:quote,speakerRole}]})});
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:{...review,callbackAt:null,proposals:[{id:"phone-pref",field:"phonePreference",value:quote,sourceSegmentIds:[imported.segments[0].id],accepted:true}]}},"DATA_ADMIN")).toThrow();
    expect(calls.getCallSession(call.id)?.status).toBe("preparing");
    expect(calls.createCallSession({prospectId:call.prospectId,contactId:call.contactId,requestId:"allowed-unconfirmed"})).toBeTruthy();
  });
  it("refuses a phone reminder that contradicts a validated no-calls preference",()=>{
    const call=create();
    const quote="Ne m’appelez plus au téléphone, mais envoyez-moi un e-mail.";
    const imported=calls.importCallTranscript(call.id,{format:"json",text:JSON.stringify({segments:[{id:"preference",text:quote,speakerRole:"prospect"}]})});
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:{...review,proposals:[{id:"phone-pref",field:"phonePreference",value:quote,sourceSegmentIds:[imported.segments[0].id],accepted:true}]}},"DATA_ADMIN")).toThrow(/retirez le rappel/);
    expect(calls.getCallSession(call.id)?.activityId).toBeNull();
  });
  it("ignores an AI suggestion arriving after manual navigation, and leaves pinned text stable",()=>{
    const call=create();
    const suggestion:CallSuggestion={id:"simulated-response",scenarioId:"budget",situation:"Test simulé",phrase:"Proposition IA",question:"Question",basedOnChoiceRevision:call.choiceRevision,createdAt:new Date().toISOString()};
    const chosen=calls.patchCallSession(call.id,{expectedRevision:1,scenarioId:"meeting"});
    expect(calls.saveCallSuggestion(call.id,suggestion).suggestions).toEqual([]);
    const pinned=calls.patchCallSession(call.id,{expectedRevision:chosen.revision,pinnedPhrase:"Phrase que je suis en train de lire"});
    const late=calls.saveCallSuggestion(call.id,{...suggestion,basedOnChoiceRevision:pinned.choiceRevision});
    expect(late.pinnedPhrase).toBe(pinned.pinnedPhrase);expect(late.suggestions).toEqual([]);
    expect(()=>calls.patchCallSession(call.id,{expectedRevision:1,notes:"ancienne note"})).toThrow(/modifiée/);
  });
  it("preserves manually corrected review when regeneration finishes",()=>{
    const call=create();
    const corrected=calls.patchCallSession(call.id,{expectedRevision:1,review:{...review,summary:"Correction humaine"}});
    expect(calls.saveCallReviewDraft(call.id,review,1).review.summary).toBe("Correction humaine");
    expect(calls.getCallSession(call.id)?.revision).toBe(corrected.revision);
  });
  it("requires source excerpts from this call before updating the contact",()=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"text",text:"Je suis responsable consolidation"});
    const proposal={id:"function",field:"verifiedTitle" as const,value:"Responsable consolidation",sourceSegmentIds:["other-call-segment"],accepted:true};
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:{...review,proposals:[proposal]}},"DATA_ADMIN")).toThrow(/extrait/);
    expect(crm.getProspect(call.prospectId)?.contacts[0].verifiedTitle).toBeNull();
    const confirmed=calls.patchCallSession(call.id,{expectedRevision:imported.revision,segmentRoles:{[imported.segments[0].id]:"prospect"}});
    calls.closeCallSession(call.id,{expectedRevision:confirmed.revision,review:{...review,proposals:[{...proposal,sourceSegmentIds:[imported.segments[0].id]}]}},"DATA_ADMIN");
    expect(crm.getProspect(call.prospectId)?.contacts[0].verifiedTitle).toBe("Responsable consolidation");
  });
  it("rejects contact conflicts and salesperson quotes before writing any activity, and lets the operator correct the review",()=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"text",text:"Voici mon adresse : test@example.test"});
    const s=imported.segments[0];
    const proposal={id:"email",field:"email" as const,value:"test@example.test",sourceSegmentIds:[s.id],accepted:true};
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:{...review,proposals:[proposal]}},"DATA_ADMIN")).toThrow(/locuteur prospect/);
    const confirmed=calls.patchCallSession(call.id,{expectedRevision:imported.revision,segmentRoles:{[s.id]:"salesperson"}});
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:confirmed.revision,review:{...review,proposals:[proposal]}},"DATA_ADMIN")).toThrow(/locuteur prospect/);
    const prospect=calls.patchCallSession(call.id,{expectedRevision:confirmed.revision,segmentRoles:{[s.id]:"prospect"}});
    crm.createProspectContact(call.prospectId,{name:"Autre contact simulé",email:"test@example.test",evidenceType:"to_confirm"});
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:prospect.revision,review:{...review,proposals:[proposal]}},"DATA_ADMIN")).toThrow(/autre contact/);
    expect(crm.listProspectActivities(call.prospectId).filter(a=>a.type==="call")).toEqual([]);
    expect(calls.patchCallSession(call.id,{expectedRevision:prospect.revision,review}).review.proposals).toEqual([]);
  });
  it("rejects source drift after a reviewed segment was corrected",()=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"json",sourceId:"manual-reviewed",text:'[{"id":"1","text":"Mon rôle est direction finance","speakerRole":"prospect"}]'});
    const draft=calls.saveCallReviewDraft(call.id,{...review,proposals:[{id:"role",field:"verifiedTitle",value:"Direction finance",sourceSegmentIds:[imported.segments[0].id],accepted:true}]},imported.revision);
    const corrected=calls.importCallTranscript(call.id,{format:"json",sourceId:"manual-reviewed",text:'[{"id":"1","text":"Mon rôle n’est pas la direction finance","speakerRole":"prospect"}]'});
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:corrected.revision,review:draft.review},"DATA_ADMIN")).toThrow(/corrigée/);
    expect(crm.listProspectActivities(call.prospectId).filter(a=>a.type==="call")).toHaveLength(0);
  });
  it("rolls back the native activity and reminder when a later contact update fails",()=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"json",text:'[{"id":"1","text":"Fonction simulée","speakerRole":"prospect"}]'});
    const db=crm.getProspectCrmDatabase();
    db.exec("CREATE TRIGGER simulated_contact_failure BEFORE UPDATE OF verified_title ON prospect_factory_contacts BEGIN SELECT RAISE(ABORT, 'simulation failure'); END;");
    const proposed={...review,proposals:[{id:"role",field:"verifiedTitle" as const,value:"Fonction simulée",sourceSegmentIds:[imported.segments[0].id],accepted:true}]};
    expect(()=>calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:proposed},"DATA_ADMIN")).toThrow(/simulation failure/);
    expect(crm.listProspectActivities(call.prospectId).filter(a=>a.type==="call")).toHaveLength(0);
    expect(calls.getCallSession(call.id)?.status).toBe("preparing");
    expect(crm.getProspect(call.prospectId)?.qualification.nextActionAt).toBeNull();
    db.exec("DROP TRIGGER simulated_contact_failure");
    expect(calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:proposed},"DATA_ADMIN").status).toBe("closed");
  });
  it("blocks further calls and clears reminders after an explicit do-not-contact decision",()=>{
    const call=create();
    const closed=calls.closeCallSession(call.id,{expectedRevision:1,review:{...review,outcome:"do_not_contact"}},"DATA_ADMIN");
    expect(closed.review.callbackAt).toBeNull();
    expect(crm.getProspect(call.prospectId)?.qualification.status).toBe("disqualified");
    expect(()=>calls.createCallSession({prospectId:call.prospectId,contactId:call.contactId,requestId:"forbidden"})).toThrow(/ne plus être appelé/);
    calls.deleteCallSession(call.id);
    expect(calls.getCallSession(call.id)).toBeNull();
    expect(()=>calls.createCallSession({prospectId:call.prospectId,contactId:call.contactId,requestId:"still-forbidden"})).toThrow(/ne plus être appelé/);
  });
  it("purges expired private sessions with their segments and dedupe receipts, retaining commercial audit and contact opposition",()=>{
    const call=create();
    const imported=calls.importCallTranscript(call.id,{format:"text",text:"Simulation de suppression"});
    calls.closeCallSession(call.id,{expectedRevision:imported.revision,review:{...review,outcome:"do_not_contact"}},"DATA_ADMIN");
    const retained=create("Conservation simulée");
    const db=crm.getProspectCrmDatabase();
    db.prepare("UPDATE cold_call_sessions SET retention_until='2020-01-01T00:00:00.000Z' WHERE id=?").run(call.id);
    expect(calls.getCallRetentionStatus().expired).toBe(1);
    expect(()=>calls.purgeExpiredCallSessions("2999-01-01T00:00:00.000Z")).toThrow(/date de purge/);
    expect(calls.purgeExpiredCallSessions()).toBe(1);
    expect(calls.getCallSession(call.id)).toBeNull();expect(calls.getCallSession(retained.id)).not.toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS count FROM cold_call_transcript_events WHERE session_id=?").get(call.id)?.count).toBe(0);
    expect(crm.listProspectActivities(call.prospectId).filter(a=>a.type==="call")).toHaveLength(1);
    expect(()=>calls.createCallSession({prospectId:call.prospectId,contactId:call.contactId,requestId:"purged-block-persists"})).toThrow(/ne plus être appelé/);
  });
});
