import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll,beforeEach,describe,expect,it } from "vitest";
import { addProspect,closeProspectCrmDatabase,createProspectContact } from "@/lib/prospect-factory-crm-db";
import { POST as createCall,GET as listCalls } from "./route";
import { GET as getCall,PATCH as patchCall } from "./[id]/route";
import { POST as importTranscript } from "./[id]/transcript/route";
import { POST as closeCall } from "./[id]/close/route";
const temporaryDirectory=mkdtempSync(join(tmpdir(),"caraaios-call-routes-"));
const databasePath=join(temporaryDirectory,"crm.sqlite");
const environment=process.env;
function request(path:string,method="GET",body?:unknown,headers:Record<string,string>={}){
  return new NextRequest(`http://localhost${path}`,{method,headers:{"x-admin-token":"call-route-test-token",...(body!==undefined?{"content-type":"application/json"}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
}
function fixture(){
  const p=addProspect({warehouseId:"manual:call-route-simulation",snapshot:{dedupeKey:"test:call-route",companyName:"Simulation de parcours",commercialName:null,country:"France",territory:"France",sourceUrls:"",leadScore:0,recordOrigin:"manual",certification:"bronze",city:null,region:null,vertical:null}});
  const c=createProspectContact(p.id,{name:"Contact de test",evidenceType:"to_confirm"});
  return {p,c};
}
beforeEach(()=>{
  environment.ADMIN_ACCESS_TOKEN="call-route-test-token";environment.ADMIN_SESSION_SECRET="call-route-test-session-secret";environment.ADMIN_ROLE="DATA_ADMIN";environment.PROSPECTS_CRM_DB_PATH=databasePath;
  closeProspectCrmDatabase();for(const suffix of ["","-shm","-wal"])rmSync(databasePath+suffix,{force:true});
});
afterAll(()=>{closeProspectCrmDatabase();rmSync(temporaryDirectory,{force:true,recursive:true});});
describe("private call HTTP workflow",()=>{
  it("requires existing administrative CRM permissions for reads and writes",async()=>{
    expect((await listCalls(new NextRequest("http://localhost/api/prospect-factory/calls"))).status).toBe(401);
    environment.ADMIN_ROLE="MODERATOR";
    expect((await listCalls(request("/api/prospect-factory/calls"))).status).toBe(403);
    expect((await createCall(request("/api/prospect-factory/calls","POST",{}))).status).toBe(403);
  });
  it("rejects cross-origin writes and oversized actual bodies without trusting Content-Length",async()=>{
    expect((await createCall(request("/api/prospect-factory/calls","POST",{},{origin:"https://attacker.example"}))).status).toBe(403);
    const response=await createCall(request("/api/prospect-factory/calls","POST",{payload:"x".repeat(910000)}));
    expect(response.status).toBe(413);
  });
  it("prepares, persists, imports, closes and reloads a real CRM contact through the API",async()=>{
    const {p,c}=fixture();
    const create=await createCall(request("/api/prospect-factory/calls","POST",{prospectId:p.id,contactId:c.id,requestId:"simulation-create"}));
    expect(create.status).toBe(201);const {session}=await create.json();
    const context={params:Promise.resolve({id:session.id})};
    const changed=await patchCall(request("/api/prospect-factory/calls/id","PATCH",{expectedRevision:session.revision,notes:"Note de test",status:"active",scenarioId:"right_person"}),context);
    expect(changed.status).toBe(200);
    const imported=await importTranscript(request("/api/prospect-factory/calls/id/transcript","POST",{format:"text",text:"[00:15 Sarah] Exemple simulé"}),context);
    expect(imported.status).toBe(200);const latest=(await imported.json()).session;
    expect(latest.segments[0]).toMatchObject({speaker:"Sarah",speakerRole:"unknown",startMs:15000});
    const closed=await closeCall(request("/api/prospect-factory/calls/id/close","POST",{expectedRevision:latest.revision,review:{...latest.review,summary:"Résumé de simulation",outcome:"no_answer"}}),context);
    expect(closed.status).toBe(200);
    closeProspectCrmDatabase();
    const reloaded=await getCall(request("/api/prospect-factory/calls/id"),context);
    expect(reloaded.headers.get("cache-control")).toBe("no-store");
    const payload=await reloaded.json();expect(payload.session).toMatchObject({notes:"Note de test",status:"closed",contactId:c.id,prospectId:p.id});
    expect(payload.activities.filter((a:{type:string})=>a.type==="call")).toHaveLength(1);
  });
});
