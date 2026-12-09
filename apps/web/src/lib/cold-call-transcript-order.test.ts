import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll,beforeAll,beforeEach,describe,expect,it } from "vitest";
import type { CallSession } from "./cold-call-contract";
import { suggestCallScenario } from "./cold-call-ai-rules";

const directory=mkdtempSync(join(tmpdir(),"caraaios-call-transcript-order-"));
const databasePath=join(directory,"SIMULATION-crm.sqlite");
process.env.PROSPECTS_CRM_DB_PATH=databasePath;
let crm:typeof import("./prospect-factory-crm-db");
let calls:typeof import("./cold-call-db");
beforeAll(async()=>{crm=await import("./prospect-factory-crm-db");calls=await import("./cold-call-db");});
beforeEach(()=>{crm.closeProspectCrmDatabase();for(const suffix of ["","-shm","-wal"])rmSync(databasePath+suffix,{force:true});});
afterAll(()=>{crm.closeProspectCrmDatabase();rmSync(directory,{recursive:true,force:true});});
function create() {
  const prospect=crm.addProspect({warehouseId:"manual:SIMULATION-order",snapshot:{dedupeKey:"SIMULATION-order",companyName:"SIMULATION — ordre de transcription",commercialName:null,country:"France",territory:"France",region:null,city:null,vertical:null,recordOrigin:"manual",sourceUrls:"",leadScore:0,certification:"bronze"}});
  const contact=crm.createProspectContact(prospect.id,{name:"Contact SIMULATION",evidenceType:"to_confirm"});
  const session=calls.createCallSession({prospectId:prospect.id,contactId:contact.id,requestId:"SIMULATION-order"});
  return calls.patchCallSession(session.id,{expectedRevision:session.revision,status:"active",meetily:{meetingId:"SIMULATION-MEETING",recordingId:null}});
}
type FixtureSegment={id:string;text:string;startMs:number|null;endMs:number|null;sourceTiming?:Record<string,string|number>};
function segment(sequence:number,startMs:number|null,text=`SIMULATION séquence ${sequence}`):FixtureSegment{return {id:`seq:${sequence}`,text,startMs,endMs:startMs===null?null:startMs+500,sourceTiming:{sequence_id:sequence}};}
function sync(session:CallSession,segments:FixtureSegment[]) {
  return calls.importCallTranscript(session.id,{format:"json",sourceId:`meetily:${session.meetily!.meetingId}`,meetingId:session.meetily!.meetingId,reconcile:true,text:JSON.stringify({segments})});
}
const dialogue=()=>[
  segment(6,6000),
  segment(10,null,"Le budget n’est plus le problème, mais nous voulons éviter de perturber la clôture."),
  segment(7,7000),segment(8,8000),segment(9,9000),
  segment(11,11000,"Oui, convenons d’un rendez-vous avec le contrôle de gestion. Nous préciserons le créneau par écrit."),
];

describe("authoritative Meetily sequence with genuinely absent timing",()=>{
  it("persists source sequence order without inventing a time for the segment delivered early",()=>{
    const session=sync(create(),dialogue());
    expect(session.segments.map(item=>item.sourceTiming?.sequence_id)).toEqual([6,7,8,9,10,11]);
    expect(session.segments.find(item=>item.externalId==="seq:10")).toMatchObject({startMs:null,endMs:null,sourceTiming:{sequence_id:10}});
    crm.closeProspectCrmDatabase();
    const persisted=calls.getCallSession(session.id)!;
    expect(persisted.segments.map(item=>item.externalId)).toEqual(["seq:6","seq:7","seq:8","seq:9","seq:10","seq:11"]);
  });
  it("routes the real last meeting acceptance rather than the older untimed budget correction",()=>{
    const session=sync(create(),dialogue());
    expect(suggestCallScenario(session)?.scenarioId??null).toBe("meeting");
  });
  it("keeps a corrected segment’s identity and the operator’s speaker role",()=>{
    const session=sync(create(),dialogue());
    const before=session.segments.find(item=>item.externalId==="seq:10")!;
    const confirmed=calls.patchCallSession(session.id,{expectedRevision:session.revision,segmentRoles:{[before.id]:"prospect"},notes:"SIMULATION : conserver la correction manuelle."});
    const corrected=sync(confirmed,dialogue().map(item=>item.id==="seq:10"?{...item,text:"Le budget n’est pas la difficulté exprimée. SIMULATION correction."}:item));
    expect(corrected.segments.filter(item=>item.id===before.id)).toHaveLength(1);
    expect(corrected.segments.find(item=>item.id===before.id)).toMatchObject({speakerRole:"prospect",speakerRoleConfirmed:true,startMs:null,endMs:null,text:"Le budget n’est pas la difficulté exprimée. SIMULATION correction."});
    expect(corrected.notes).toBe(confirmed.notes);expect(corrected.segments).toHaveLength(6);
  });
  it("reinjects only the Meetily group into its original positions, preserving other source positions",()=>{
    const session=create();
    calls.importCallTranscript(session.id,{format:"json",sourceId:"SIMULATION-manual-independent",text:JSON.stringify({segments:[{id:"manual-known",text:"SIMULATION MANUAL known",startMs:1000},{id:"manual-unknown",text:"SIMULATION MANUAL unknown",startMs:null}]})});
    const imported=sync(calls.getCallSession(session.id)!,[segment(1,500,"SIMULATION A1"),segment(3,3000,"SIMULATION A3"),segment(2,null,"SIMULATION A2")]);
    expect(imported.segments.map(item=>item.text)).toEqual(["SIMULATION A1","SIMULATION MANUAL known","SIMULATION A2","SIMULATION MANUAL unknown","SIMULATION A3"]);
    expect(imported.segments[1].sourceId).toBe("SIMULATION-manual-independent");expect(imported.segments[3]).toMatchObject({sourceId:"SIMULATION-manual-independent",startMs:null});
  });
  it("keeps chronological ordering when all times are known",()=>{
    const session=sync(create(),[segment(1,4000),segment(2,1000),segment(3,2000)]);
    expect(session.segments.map(item=>item.sourceTiming?.sequence_id)).toEqual([2,3,1]);
  });
  it("keeps known start-time order when only an end time is missing",()=>{
    const session=sync(create(),[{...segment(1,4000),endMs:null},segment(2,1000),segment(3,2000)]);
    expect(session.segments.map(item=>item.sourceTiming?.sequence_id)).toEqual([2,3,1]);
  });
  it("keeps the existing ordering when a source sequence is missing or ambiguous",()=>{
    const session=create();
    const incomplete=sync(session,[segment(1,3000),{id:"missing",text:"SIMULATION missing sequence",startMs:null,endMs:null},segment(3,1000)]);
    expect(incomplete.segments.map(item=>item.externalId)).toEqual(["seq:3","seq:1","missing"]);
    const duplicate=sync(incomplete,[segment(1,3000),{...segment(1,null),id:"duplicate-id"},segment(3,1000)]);
    expect(duplicate.segments.map(item=>item.externalId)).toEqual(["seq:3","seq:1","duplicate-id"]);
  });
  it("does not reinterpret sequence metadata from a non-Meetily import",()=>{
    const session=create();
    const imported=calls.importCallTranscript(session.id,{format:"json",sourceId:"SIMULATION-manual",text:JSON.stringify({segments:[segment(1,3000),segment(2,null),segment(3,1000)]})});
    expect(imported.segments.map(item=>item.externalId)).toEqual(["seq:3","seq:1","seq:2"]);
  });
});
