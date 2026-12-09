import { mockPortfolioForecast } from "./fixtures/portfolio-forecast";
import AxeBuilder from "@axe-core/playwright";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import type { EmailReviewCard } from "../src/lib/prospect-email-review-contract";
import type { EmailListCandidate } from "../src/lib/prospect-email-list-contract";

test.setTimeout(60_000);
const timestamp="2026-10-16T09:00:00.000Z";
const scheduledAt="2026-10-19T06:00:00.000Z";
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const companySummaries=["Acme Caraïbes distribue des équipements professionnels et accompagne les commerces dans leur maintenance.","Atelier du Lagon conçoit et fabrique des aménagements sur mesure pour les hôtels et restaurants.","Maison Horizon gère des résidences touristiques et des services de conciergerie."];
function card(n:number,name:string): EmailReviewCard {
  return {id:`outreach:${uuid(n)}`,prospectId:uuid(n+10),companyName:name,companySummary:companySummaries[n-1] ?? null,contactId:uuid(n+20),contactName:n===1 ? "Alice Martin" : n===2 ? "Thomas Bernard" : "Camille Robert",contactTitle:"Responsable grands comptes",recipientEmail:n===1 ? "alice@example.test" : n===2 ? "thomas@example.test" : "",subject:n===1 ? "Vos revues de comptes partenaires" : "Un bilan mensuel plus simple",body:"Bonjour,\n\nJe suis Dorian, fondateur de Caraaios. Je m’intéresse à la préparation de vos revues de comptes partenaires.\n\nPour ces revues, le rapport est-il déjà assemblé par vos outils ou nécessite-t-il encore une préparation à part ?\n\nDorian",context:"Campagne B — revue de comptes partenaires. Livrable et préparation à confirmer lors d’un premier échange.",priority:n===1 ? "high" : "normal",state:"ready",revision:"1".repeat(64),updatedAt:timestamp,sentAt:null,reviewNote:"",blockers:n===3 ? ["Adresse e-mail à compléter"] : []};
}
async function openReview(page:Page,options:{connected?:boolean;failSchedule?:boolean;empty?:boolean;delay?:number;signatureNeedsReconnect?:boolean;signatureHtml?:string;source?:boolean;unlinkedSource?:boolean;riskyEnrichment?:boolean;lemlistPlanDenied?:boolean;localList?:boolean;localAmbiguous?:boolean;localMissing?:boolean;schedulerConfigured?:boolean;schedulerConnected?:boolean;scheduleUnknown?:boolean;startScheduled?:boolean;startSent?:boolean;confirmScheduleOnRefresh?:boolean;startScheduleFailed?:boolean;quotaRemaining?:number;queueDelay?:number;reconciledOnInitialRead?:boolean;holdDecisions?:boolean;readyCards?:number;noCompanySummary?:boolean;startReview?:boolean;failRestoreOnce?:number[];queueFailureReads?:number[];startState?:EmailReviewCard["state"];nextScheduledAt?:string;emptyEnrichment?:boolean;initialQueue?:EmailReviewCard[];initialFilters?:Record<string,string>}={}) {
  const executionAt=options.nextScheduledAt ?? scheduledAt;
  let cards=options.initialQueue ?? (options.empty ? [] : [card(1,"Acme Caraïbes"),card(2,"Atelier du Lagon"),card(3,"Maison Horizon")]);
  if(options.readyCards) cards=Array.from({length:options.readyCards},(_,index)=>({...card(index+1,["Acme Caraïbes","Atelier du Lagon","Maison Horizon","Quatrième entreprise","Cinquième entreprise"][index] ?? `Entreprise ${index+1}`),recipientEmail:`contact${index+1}@example.test`,blockers:[]}));
  if(options.startState) cards=cards.map(current=>({...current,state:options.startState!}));
  if(options.noCompanySummary) cards=cards.map((current)=>{const legacy={...current};delete legacy.companySummary;return legacy;});
  if(options.startReview) cards=cards.map(current=>({...current,state:"review"}));
  const restoreSelections:string[][]=[];
  const failedRestores=new Set((options.failRestoreOnce ?? []).map(n=>`outreach:${uuid(n)}`));
  type DecisionOutcome="success"|"rejected"|"ambiguous"|"disconnect";
  const heldDecisions=new Map<string,(outcome:DecisionOutcome)=>void>();
  const decisions:{id:string;action:string}[]=[];
  const decisionTraffic={inFlight:0,maxInFlight:0};
  if (options.source && cards[0]) {
    cards[0]={...cards[0],id:`source:${uuid(1)}`,recipientEmail:"",contactLinkedin:"",blockers:["Adresse e-mail à compléter"],source:{name:"CARAAIOS_EMAILS_V4_PROP4_PROP5_VERSION_FINALE.md",number:1,variant:"P4",p4:cards[0].body,p5:"Bonjour Alice,\n\nJ’ai relevé ce signal précis pour vos bilans partenaires.\n\nDorian",evidence:"Signal du dossier à confirmer.",attention:["L’identité et les faits sont à confirmer avant envoi."],references:[{title:"Le signal public",url:"https://example.test/source"}],blocked:"",identityNeedsConfirmation:false}};
  }
  if(options.unlinkedSource && cards[0]) {cards[0].contactId=null;cards[0].contactName="Alice M...";cards[0].enrichmentBlocker="Reliez d’abord cette carte à un contact complet dans la fiche entreprise.";}
  let signature={html:options.signatureHtml ?? '<div><strong>Dorian Exemple</strong><br><a href="https://caraaios.com">Caraaios</a></div>',text:"Dorian Exemple\nCaraaios https://caraaios.com",syncedAt:timestamp,needsReconnect:options.signatureNeedsReconnect ?? false};
  const mailbox=()=>({connected:options.connected!==false,configured:options.connected!==false,email:options.connected===false ? null : "prospection@example.com",signature:options.connected===false ? null : signature});
  const schedule=()=>({id:uuid(100),state:"scheduled" as const,scheduledAt:executionAt,timezone:"Europe/Paris" as const,senderEmail:"prospection@example.com",error:"",providerMessageId:null,sentAt:null});
  const scheduler=()=>({configured:options.schedulerConfigured!==false,connected:options.schedulerConfigured!==false && options.schedulerConnected!==false,email:options.schedulerConnected===false ? null : "prospection@example.com",nextScheduledAt:executionAt,timezone:"Europe/Paris",quotaRemaining:options.quotaRemaining ?? 100,message:"La programmation Google doit être activée avant de valider les messages."});
  if(options.startScheduled && cards[0]) cards[0]={...cards[0],state:options.startScheduleFailed ? "schedule_failed" : options.scheduleUnknown ? "schedule_unknown" : "scheduled",schedule:{...schedule(),state:options.startScheduleFailed ? "schedule_failed" : options.scheduleUnknown ? "schedule_unknown" : "scheduled"},signatureHtml:signature.html,signatureText:signature.text};
  if(options.startSent && cards[0]) cards[0]={...cards[0],state:"sent",sentAt:timestamp,activityRecorded:false,signatureHtml:signature.html,signatureText:signature.text};
  const schedules:string[]=[];
  const mutations:{method:string;action:string}[]=[];
  const mutationPayloads:unknown[]=[];
  const reads={queue:0,stats:0,inFlight:0,maxInFlight:0};
  let cloudSent=false;
  const enrichments:string[]=[];
  const localSearches:unknown[]=[];
  let hasList=options.localList ?? false;
  const personalEntries:EmailListCandidate[]=[{id:uuid(501),name:"Alice Martin",company:"Acme Caraïbes",email:"alice@acme.test",listName:"mes-contacts.csv",match:"exact",reason:"Nom et entreprise concordants"},...(options.localAmbiguous ? [{id:uuid(502),name:"Alice Martin",company:"Acme Caraïbes",email:"alice.martin@acme.test",listName:"mes-contacts.csv",match:"exact" as const,reason:"Nom et entreprise concordants"}] : [])];
  const library=()=>({totalEntries:hasList ? personalEntries.length : 0,lists:hasList ? [{id:uuid(500),name:"mes-contacts.csv",entries:personalEntries.length,importedAt:timestamp}] : []});
  const facets={countries:[],territories:[],verticals:[],origins:[],certifications:[],contacts:[],elapsedMs:0,cached:false};
  await page.route("**/api/**",async (route)=>{
    const request=route.request();const path=new URL(request.url()).pathname;
    let json:unknown;
    if(path==="/api/prospect-factory/crm/email-review") {
      expect(request.method()).toBe("GET");
      reads.queue+=1;reads.inFlight+=1;reads.maxInFlight=Math.max(reads.maxInFlight,reads.inFlight);
      if(options.queueFailureReads?.includes(reads.queue)) {reads.inFlight-=1;await route.fulfill({status:503,json:{error:"Lecture du service e-mails indisponible."}});return;}
      let changed=options.reconciledOnInitialRead && reads.queue===1 ? 1 : 0;
      if(cloudSent && cards[0]?.state==="scheduled") {cards[0]={...cards[0],state:"sent",sentAt:timestamp,activityRecorded:true,schedule:{...cards[0].schedule!,state:"sent",sentAt:timestamp,providerMessageId:"polled-google-message"}};changed+=1;}
      const pending=cards.filter((c)=>["scheduled","scheduling","schedule_unknown"].includes(c.state)).length;
      json={cards,counts:{ready:cards.filter((c)=>c.state==="ready").length,review:cards.filter((c)=>c.state==="review").length,sent:cards.filter((c)=>c.state==="sent").length,scheduled:cards.filter((c)=>["scheduled","scheduling","schedule_unknown","schedule_failed"].includes(c.state)).length,incomplete:cards.filter((c)=>c.blockers.length).length},mailbox:mailbox(),scheduler:scheduler(),reconciliation:{changed,pending,nextCheckAt:null},lemlist:{configured:true},emailList:library()};
      json=structuredClone(json);
      if(options.queueDelay && reads.queue>1) await new Promise((resolve)=>setTimeout(resolve,options.queueDelay));
      reads.inFlight-=1;
    } else if(path==="/api/prospect-factory/crm/email-review/gmail/connect") {
      expect(request.method()).toBe("POST");
      await route.fulfill({status:503,json:{error:"La connexion Google Workspace doit être activée pour cet outil avant de connecter votre compte."}});return;
    } else if(path==="/api/prospect-factory/crm/email-review/gmail/signature") {
      expect(request.method()).toBe("POST");
      signature={...signature,html:'<b>Dorian Exemple — nouvelle signature</b>',text:"Dorian Exemple — nouvelle signature"};
      json={mailbox:mailbox()};
    } else if(path==="/api/prospect-factory/crm/email-review/email-lists") {
      expect(request.method()).toBe("POST");const body=request.postDataJSON();
      expect(body.name).toBeTruthy();expect(body.content).toContain("alice@acme.test");
      const preview={accepted:1,duplicates:0,rejected:0,issues:[],sample:[{name:"Alice Martin",company:"Acme Caraïbes",email:"alice@acme.test",domain:"acme.test",row:2}]};
      if(body.action==="preview") {expect(hasList).toBe(false);json={preview};}
      else {expect(body.action).toBe("import");hasList=true;json={id:uuid(500),idempotent:false,preview,status:library()};}
    } else if(path.endsWith("/email-list")) {
      expect(request.method()).toBe("POST");const body=request.postDataJSON();localSearches.push(body);
      const key=decodeURIComponent(path.split("/").at(-2)!);const current=cards.find((c)=>c.id===key)!;
      expect(body.expectedRevision).toBe(current.revision);
      const candidates=options.localMissing && !body.query ? [] : body.query ? personalEntries.filter((entry)=>entry.email.includes(body.query)) : personalEntries;
      const selected=body.action==="use" ? personalEntries.find((entry)=>entry.id===body.entryId) : candidates.length===1 && !current.recipientEmail ? candidates[0] : undefined;
      if(selected) {current.recipientEmail=selected.email;current.blockers=[];current.emailListMatch={entryId:selected.id,name:selected.listName,email:selected.email,matchedAt:timestamp};current.revision="3".repeat(64);}
      json={card:current,candidates,total:candidates.length,applied:Boolean(selected),message:selected ? "Adresse retrouvée dans « mes-contacts.csv » et ajoutée au destinataire." : candidates.length ? "Plusieurs emails correspondent à ce champion. Choisissez l’adresse à utiliser." : "Aucune adresse correspondante dans votre liste. Essayez une recherche par nom ou entreprise."};
    } else if(path.endsWith("/enrich")) {
      const key=decodeURIComponent(path.split("/").at(-2)!);const current=cards.find((c)=>c.id===key)!;
      if(request.method()==="POST") {
        expect(request.postDataJSON().expectedRevision).toBe(current.revision);enrichments.push(key);
        current.enrichment={id:uuid(400),state:options.lemlistPlanDenied ? "failed" : "pending",email:"",emailStatus:"",linkedin:"",message:options.lemlistPlanDenied ? "Votre abonnement lemlist ne donne pas accès à cette route API. lemlist demande un forfait Email Pro ou supérieur." : "Recherche en cours dans lemlist…",updatedAt:timestamp};
      } else {
        expect(request.method()).toBe("GET");expect(current.enrichment).toBeTruthy();
        current.enrichment={...current.enrichment!,state:"completed",email:"alice@acme.test",emailStatus:options.riskyEnrichment ? "risky" : "deliverable",linkedin:"https://www.linkedin.com/in/alice-martin",message:options.riskyEnrichment ? "L’adresse trouvée reste à vérifier ; elle n’a pas été ajoutée au destinataire." : "Coordonnées retrouvées et enregistrées sur le champion."};
        if(options.emptyEnrichment) current.enrichment={...current.enrichment!,email:"",emailStatus:"",linkedin:"",message:"Recherche terminée."};
        current.contactLinkedin=options.emptyEnrichment ? "" : "https://www.linkedin.com/in/alice-martin";
        if(!options.riskyEnrichment && !options.emptyEnrichment) {current.recipientEmail="alice@acme.test";current.blockers=[];}
      }
      json={card:current,job:current.enrichment};
    } else if(path.endsWith("/schedule")) {
      const key=decodeURIComponent(path.split("/").at(-2)!);const current=cards.find((c)=>c.id===key)!;
      if(request.method()==="DELETE") {expect(request.postDataJSON().expectedRevision).toBe(current.revision);current.state="ready";current.schedule=null;json={cancelled:true,card:current};}
      else {expect(request.method()).toBe("GET");if(options.confirmScheduleOnRefresh) {current.state="sent";current.sentAt=timestamp;current.activityRecorded=true;if(current.schedule) current.schedule={...current.schedule,state:"sent",sentAt:timestamp,providerMessageId:"confirmed-message"};}json={status:current.schedule,card:current};}
    } else if(path==="/api/prospect-factory/crm/email-review/restore") {
      expect(request.method()).toBe("POST");
      const input=request.postDataJSON() as {cards:{id:string;expectedRevision:string}[]};
      restoreSelections.push(input.cards.map(card=>card.id));
      if(options.delay) await new Promise(resolve=>setTimeout(resolve,options.delay));
      json={results:input.cards.map(item=>{
        const current=cards.find(card=>card.id===item.id)!;
        expect(current).toBeTruthy();expect(current.state).toBe("review");
        expect(item.expectedRevision).toBe(current.revision);
        if(failedRestores.delete(item.id)) {
          current.subject="Objet mis à jour par un collègue";current.revision="4".repeat(64);
          return {id:item.id,ok:false,error:"Cet e-mail a changé. Actualisez la carte avant de continuer.",code:"EMAIL_VERSION_CONFLICT",card:structuredClone(current)};
        }
        current.state="ready";current.revision="5".repeat(64);
        return {id:item.id,ok:true,card:structuredClone(current)};
      })};
    } else if(path.startsWith("/api/prospect-factory/crm/email-review/")) {
      const key=decodeURIComponent(path.split("/").at(-1)!);const current=cards.find((c)=>c.id===key)!;
      expect(current).toBeTruthy();
      if(request.method()==="GET") {await route.fulfill({json:{card:current}});return;}
      const body=request.postDataJSON();
      mutations.push({method:request.method(),action:body.action});
      mutationPayloads.push(body);
      expect(body.expectedRevision).toBe(current.revision);
      let outcome:DecisionOutcome="success";
      if(request.method()==="POST" && body.action!=="repair_activity" || request.method()==="PATCH" && body.action==="review") {
        decisions.push({id:key,action:request.method()==="POST" ? "schedule" : "review"});
        decisionTraffic.inFlight+=1;decisionTraffic.maxInFlight=Math.max(decisionTraffic.maxInFlight,decisionTraffic.inFlight);
        if(request.method()==="POST") schedules.push(key);
        if(options.holdDecisions) outcome=await new Promise<DecisionOutcome>((resolve)=>heldDecisions.set(key,resolve));
        if(options.delay) await new Promise((resolve)=>setTimeout(resolve,options.delay));
        decisionTraffic.inFlight-=1;
      }
      if(request.method()==="POST") {
        if(body.action==="repair_activity") {expect(current.state).toBe("sent");current.activityRecorded=true;await route.fulfill({json:{card:current,repaired:true}});return;}
        expect(body.scheduledAt).toBe(executionAt);
        if(options.failSchedule || outcome==="rejected") {current.state="failed";await route.fulfill({status:502,json:{error:"Google a refusé la programmation. Vérifiez votre connexion et les coordonnées puis réessayez."}});return;}
        const uncertain=options.scheduleUnknown || outcome==="ambiguous";
        current.state=uncertain ? "schedule_unknown" : "scheduled";current.schedule={...schedule(),state:uncertain ? "schedule_unknown" : "scheduled"};current.signatureHtml=signature.html;current.signatureText=signature.text;
        if(signature.html) current.body=current.body.replace(/\n\nDorian$/u,"");
        if(outcome==="disconnect") {await route.abort("failed");return;}
        if(uncertain) {await route.fulfill({status:503,json:{error:"La confirmation de programmation est en attente. Actualisez avant toute nouvelle validation."}});return;}
        json={scheduled:true,card:current,scheduledAt:executionAt};
      } else {
        expect(request.method()).toBe("PATCH");
        if(outcome==="rejected") {await route.fulfill({status:409,json:{error:"La mise à revoir n’a pas été enregistrée."}});return;}
        const next={...current,...body.content,state:["edit","variant","link_contact"].includes(body.action) ? current.state : body.action,revision:String(Number(current.revision.slice(-4))+1).padStart(64,"0")};
        if(body.action==="variant" && next.source) {next.source={...next.source,variant:body.variant};next.body=body.variant==="P4" ? next.source.p4 : next.source.p5;}
        if(body.action==="link_contact") {next.contactId=body.contactId;next.contactName="Alice Martin";next.enrichmentBlocker="";}
        next.blockers=next.recipientEmail ? [] : ["Adresse e-mail à compléter"];
        cards=cards.map((c)=>c.id===key ? next : c);json={card:next};
      }
    } else {
      expect(request.method(),`Unexpected mutation ${path}`).toBe("GET");
      if(path==="/api/admin/session") json={configured:true,authenticated:true,role:"DATA_ADMIN"};
      else if(path===`/api/prospect-factory/crm/prospects/${uuid(11)}`) json={prospect:{contacts:[{id:uuid(21),name:"Alice Martin"},{id:uuid(22),name:"Thomas Bernard"}]}};
      else if(path==="/api/prospect-factory/overview") json={status:{databaseSizeBytes:0},snapshot:{schemaVersion:1,generatedAt:timestamp,database:"test",elapsedMs:0,definitions:{},summary:{total:0,distinctDedupeKeys:0},dimensions:{countries:[],territories:[],verticals:[],origins:[]}}};
      else if(path==="/api/prospect-factory/facets") json=facets;
      else if(path==="/api/prospect-factory/prospects") json={rows:[],total:0,nextCursor:null,elapsedMs:0,cached:false};
      else if(path==="/api/prospect-factory/crm/stats") {reads.stats+=1;json={newContactsApproached:0,newAccountsApproached:0,approachEvents:0,followUpApproachEvents:0,reportingTimezone:"Europe/Paris",target:{newContactsApproached:50}};}
      else if(path==="/api/prospect-factory/crm/prospects") json={prospects:[],total:0,limit:25,offset:0,filterOptions:facets,counts:{total:0,byStatus:{to_qualify:0,qualified:0,to_contact:0,contacted:0,in_conversation:0,opportunity:0,won:0,lost:0,disqualified:0},byPriority:{high:0,normal:0,low:0},byTier:{A:0,B:0,C:0,unscored:0},overdueNextActions:0,withoutNextAction:0,pipelineValue:0,weightedPipelineValue:0,wonValue:0}};
      else throw new Error(`Unexpected API in review test: ${path}`);
    }
    await route.fulfill({json});
  });
  await mockPortfolioForecast(page);
  const search = new URLSearchParams({workspace:"tracking",crmView:"emails",...options.initialFilters});
  await page.goto(`/prospects?${search}`);
  await expect(page.getByRole("heading",{name:"E-mails",exact:true})).toBeVisible();
  if(options.queueFailureReads?.includes(1)) await expect(page.getByRole("heading",{name:"Chargement des e-mails impossible"})).toBeVisible();
  else await expect(page.getByLabel("Programmation des e-mails")).toBeVisible();
  if(!options.queueFailureReads?.includes(1) && !options.empty && !options.startScheduled && !options.startSent && !options.startReview && !options.initialQueue) await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
  return {schedules,enrichments,localSearches,reads,decisions,decisionTraffic,mutations,mutationPayloads,restoreSelections,readCards:()=>structuredClone(cards),completeDecision:(n:number,outcome:DecisionOutcome="success")=>{const key=`outreach:${uuid(n)}`;const complete=heldDecisions.get(key);expect(complete,`Decision ${n} is pending`).toBeTruthy();heldDecisions.delete(key);complete!(outcome);},confirmCloudSend:()=>{cloudSent=true;}};
}
async function swipe(page:Page,testInfo:TestInfo,direction:"left"|"right") {
  const header=page.getByRole("article").first().locator("header");
  await header.scrollIntoViewIfNeeded();
  const box=(await header.boundingBox())!;
  const start=box.x+box.width*(direction==="left" ? .78 : .22);
  const end=box.x+box.width*(direction==="left" ? .22 : .78);
  const y=box.y+box.height*.55;
  if(testInfo.project.name==="mobile") {
    const session=await page.context().newCDPSession(page);
    await session.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:start,y}]});
    for(let step=1;step<=8;step++) await session.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:start+(end-start)*step/8,y}]});
    await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});await session.detach();
  } else {
    await page.mouse.move(start,y);await page.mouse.down();await page.mouse.move(end,y,{steps:10});await page.mouse.up();
  }
}

test("opens the review tab filtered by a campaign note, including drafts without an address",async({page})=>{
  const campaign = "Révision Guadeloupe · vague 2";
  const review = await openReview(page,{
    initialFilters:{crmEmailTab:"review",crmEmailQuery:campaign},
    initialQueue:[
      {...card(1,"Acme Caraïbes"),state:"review",reviewNote:campaign},
      {...card(2,"Atelier du Lagon"),state:"review",reviewNote:"Autre campagne"},
      {...card(3,"Maison Horizon"),state:"review",reviewNote:`${campaign} · Adresse à vérifier`},
      {...card(4,"Quatrième entreprise"),reviewNote:campaign},
    ],
  });
  await expect(page.getByRole("tab",{name:/À revoir/})).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("region",{name:"Sélection des e-mails à revoir"})).toContainText("2 affichés");
  await expect(page.getByText("Acme Caraïbes",{exact:true})).toBeVisible();
  await expect(page.getByText("Maison Horizon",{exact:true})).toBeVisible();
  await expect(page.getByText("Atelier du Lagon",{exact:true})).toHaveCount(0);
  await expect(page.getByText("Quatrième entreprise",{exact:true})).toHaveCount(0);
  expect(review.mutations).toEqual([]);
  expect(review.schedules).toEqual([]);
});

test("keeps an initial queue failure distinct from an empty or disconnected mailbox",async({page})=>{
  const {reads,schedules}=await openReview(page,{queueFailureReads:[1]});
  const workspace=page.getByRole("region",{name:"E-mails",exact:true});
  await expect(workspace.getByRole("alert")).toContainText("Lecture du service e-mails indisponible");
  await expect(workspace.getByRole("tablist")).toHaveCount(0);
  await expect(workspace.getByRole("button",{name:"Connecter Gmail"})).toHaveCount(0);
  await expect(workspace.getByText("Aucun e-mail à valider",{exact:true})).toHaveCount(0);
  await workspace.getByRole("button",{name:"Réessayer le chargement"}).click();
  await expect(workspace.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
  await expect(workspace.getByRole("tab",{name:/^À valider/})).toContainText("3");
  expect(reads.queue).toBe(2);expect(schedules).toHaveLength(0);
});

test("preserves the loaded cards and counts when refreshing fails then recovers",async({page})=>{
  const {reads,schedules}=await openReview(page,{queueFailureReads:[2]});
  const workspace=page.getByRole("region",{name:"E-mails",exact:true});
  await workspace.getByRole("button",{name:"Actualiser les e-mails"}).click();
  await expect(workspace.getByRole("alert")).toContainText("Les dernières données chargées restent affichées");
  await expect(workspace.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
  await expect(workspace.getByRole("tab",{name:/^À valider/})).toContainText("3");
  await workspace.getByRole("button",{name:"Réessayer l’actualisation"}).click();
  await expect(workspace.getByRole("alert")).toHaveCount(0);
  expect(reads.queue).toBe(3);expect(schedules).toHaveLength(0);
});

for(const [state,label] of [["sending","Envoi en cours"],["unknown","Envoi à vérifier"]] as const) test(`shows ${state} without allowing another send or edit`,async({page})=>{
  const {schedules}=await openReview(page,{startState:state});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article.locator(`[data-state="${state}"]`)).toHaveText(label);
  await expect(article.getByText("Priorité haute",{exact:true})).toBeVisible();
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await expect(article.getByRole("button",{name:"Modifier cet e-mail"})).toHaveCount(0);
  await page.keyboard.press("Alt+ArrowRight");
  expect(schedules).toHaveLength(0);
});

test("shows a failed delivery separately from priority and allows a validated retry",async({page})=>{
  const {schedules}=await openReview(page,{startState:"failed"});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article.locator('[data-state="failed"]')).toHaveText("Échec d’envoi");
  await expect(article.getByText("Priorité haute",{exact:true})).toBeVisible();
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeEnabled();
  expect(schedules).toHaveLength(0);
});

test("uses the server execution slot throughout the scheduling flow",async({page})=>{
  const {schedules}=await openReview(page,{nextScheduledAt:"2026-12-30T15:45:00.000Z"});
  const workspace=page.getByRole("region",{name:"E-mails",exact:true});
  await expect(page.getByLabel("Programmation des e-mails")).toContainText("30 déc. 2026, 16:45 · heure de Paris");
  const button=workspace.getByRole("button",{name:/Programmer l’envoi/});
  await expect(button).toContainText("30 déc. 2026, 16:45");
  await expect(button).not.toContainText("demain");
  await button.click();
  await workspace.getByRole("tab",{name:/^Programmés/}).click();
  await expect(workspace.getByRole("list",{name:"E-mails programmés"})).toContainText("Envoi prévu le 30 déc. 2026, 16:45 · heure de Paris");
  expect(schedules).toHaveLength(1);
});

test("keeps configuration collapsed while retaining signature and schedule context",async({page})=>{
  await openReview(page);
  const workspace=page.getByRole("region",{name:"E-mails",exact:true});
  const settings=workspace.locator("details").filter({has:page.getByText("Paramètres d’envoi",{exact:true})});
  await expect(settings).not.toHaveAttribute("open");
  await expect(workspace.getByText("Signature Gmail ajoutée aux messages.",{exact:true})).toBeVisible();
  await expect(workspace.getByLabel("Programmation des e-mails")).toBeVisible();
  await expect(workspace.getByRole("region",{name:"Signature Gmail",exact:true})).toBeVisible();
  await expect(workspace.getByRole("region",{name:"Validations en cours",exact:true})).toHaveCount(0);
  await workspace.getByText("Paramètres d’envoi",{exact:true}).click();
  await expect(settings).toContainText("Quota quotidien Google restant : 100 destinataires");
  await expect(workspace.getByRole("button",{name:"Actualiser la signature Gmail"})).toBeVisible();
});

test("does not imply contact data was found when enrichment completed without results",async({page})=>{
  const {schedules,enrichments}=await openReview(page,{source:true,emptyEnrichment:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await article.getByRole("button",{name:"Rechercher avec lemlist"}).click();
  await expect(article).toContainText("Recherche terminée · aucune coordonnée retournée.");
  await expect(article).toContainText("Adresse e-mail à compléter");
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  expect(enrichments).toHaveLength(1);expect(schedules).toHaveLength(0);
});
test("shows compact company context that follows swipes without becoming part of the email",async({page},testInfo)=>{
  const {schedules,mutationPayloads}=await openReview(page);
  const first=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  const company=first.getByRole("region",{name:"L’entreprise en bref",exact:true});
  await expect(company).toContainText(companySummaries[0]);
  await expect(company.getByRole("textbox")).toHaveCount(0);
  await expect(first.getByRole("region",{name:"Message",exact:true})).not.toContainText(companySummaries[0]);
  const bounds=await company.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.height).toBeLessThan(testInfo.project.name==="mobile" ? 160 : 110);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await first.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("company-context.png"),fullPage:true});
  await first.getByRole("button",{name:"Modifier cet e-mail",exact:true}).click();
  await expect(company).toBeVisible();
  const editor=page.getByRole("textbox",{name:"Message",exact:true});
  const body=await editor.inputValue();
  expect(body).not.toContain(companySummaries[0]);
  await editor.fill(`${body}\n\nUne précision pour ce premier échange.`);
  await page.getByRole("button",{name:"Enregistrer",exact:true}).click();
  await expect(company).toContainText(companySummaries[0]);
  await swipe(page,testInfo,"left");
  const second=page.getByRole("article",{name:"E-mail pour Atelier du Lagon"});
  await expect(second).toBeVisible();
  await expect(second.getByRole("region",{name:"L’entreprise en bref",exact:true})).toContainText(companySummaries[1]);
  await expect(second).not.toContainText(companySummaries[0]);
  await swipe(page,testInfo,"right");
  await expect(page.getByRole("article",{name:"E-mail pour Maison Horizon"})).toBeVisible();
  await expect.poll(()=>schedules.length).toBe(1);
  const payload=JSON.stringify(mutationPayloads);
  expect(payload).not.toContain("companySummary");
  for(const summary of companySummaries) expect(payload).not.toContain(summary);
});

test("keeps legacy cards without company context clean and fully actionable",async({page},testInfo)=>{
  const {schedules}=await openReview(page,{noCompanySummary:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article.getByRole("region",{name:"L’entreprise en bref",exact:true})).toHaveCount(0);
  await expect(article.getByRole("heading",{name:"Alice Martin",exact:true})).toBeVisible();
  await expect(article.getByRole("region",{name:"Message",exact:true})).toContainText("Je suis Dorian");
  await swipe(page,testInfo,"right");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await expect.poll(()=>schedules.length).toBe(1);
  await expect(page.getByRole("region",{name:"L’entreprise en bref",exact:true})).toHaveCount(0);
});

test("defers a card, edits the backlog and schedules the revised message once",async({page})=>{
  const {schedules}=await openReview(page,{delay:400});
  await page.getByRole("button",{name:/À revoir.*Glisser à gauche/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await page.getByRole("tab",{name:/^À revoir/}).click();
  await expect(page.getByRole("list",{name:"E-mails à revoir"})).toContainText("Acme Caraïbes");
  await page.getByRole("button",{name:"Modifier",exact:true}).click();
  await page.getByLabel("Objet",{exact:true}).fill("Une revue de compte plus fluide");
  await page.getByRole("textbox",{name:"Message",exact:true}).fill("Bonjour Alice,\n\nVoici mon message relu.\n\nDorian");
  await page.getByRole("button",{name:"Enregistrer",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Une revue de compte plus fluide"})).toBeVisible();
  await page.getByRole("button",{name:"Remettre en validation",exact:true}).click();
  await page.getByRole("tab",{name:/^À valider/}).click();
  const active=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(active).toContainText("Voici mon message relu.");
  await active.getByRole("button",{name:/Programmer l’envoi/}).click();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  expect(schedules).toHaveLength(1);
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await expect(page.getByRole("list",{name:"E-mails programmés"})).toContainText("Une revue de compte plus fluide");
  await page.getByRole("button",{name:/Voir l’e-mail/}).click();
  await expect(page.getByRole("article")).toContainText("La programmation est confirmée par Google");
});
test("restores individually selected review emails together and keeps unselected messages in review",async({page},testInfo)=>{
  const {restoreSelections,schedules,readCards}=await openReview(page,{startReview:true,delay:700});
  await page.getByRole("tab",{name:/^À revoir/}).click();
  const toolbar=page.getByRole("region",{name:"Sélection des e-mails à revoir"});
  const selectAll=toolbar.getByRole("checkbox",{name:/Tout sélectionner/});
  await expect(toolbar.getByRole("button",{name:"Remettre la sélection en validation"})).toBeDisabled();
  await page.getByRole("checkbox",{name:"Sélectionner l’e-mail pour Acme Caraïbes · Alice Martin",exact:true}).check();
  await expect(selectAll).toBeChecked({indeterminate:true});
  const third=page.getByRole("checkbox",{name:"Sélectionner l’e-mail pour Maison Horizon · Camille Robert",exact:true});
  await third.check();
  await expect(toolbar).toContainText("2 e-mails sélectionnés");
  await expect(page.getByRole("list",{name:"E-mails à revoir"}).getByRole("listitem")).toHaveCount(3);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  const violations=await new AxeBuilder({page}).include('#email-review-panel').withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze();
  expect(violations.violations).toEqual([]);
  await toolbar.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("review-bulk-selection.png"),fullPage:true});
  await toolbar.getByRole("button",{name:"Remettre les 2 en validation",exact:true}).click();
  await expect(page.getByRole("button",{name:"Déplacement en cours…",exact:true})).toBeDisabled();
  await expect(page.getByRole("searchbox",{name:"Rechercher un e-mail"})).toBeDisabled();
  await expect(page.getByRole("tab",{name:/^À valider/})).toBeDisabled();
  await expect(page.getByRole("status").filter({hasText:"2 e-mails remis en validation."})).toBeVisible();
  await expect(page.getByRole("list",{name:"E-mails à revoir"}).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("list",{name:"E-mails à revoir"})).toContainText("Atelier du Lagon");
  expect(restoreSelections).toEqual([[`outreach:${uuid(1)}`,`outreach:${uuid(3)}`]]);
  expect(readCards().map(card=>card.state)).toEqual(["ready","review","ready"]);
  expect(schedules).toHaveLength(0);
  await page.getByRole("tab",{name:/^À valider/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
});

test("reads and navigates signed drafts within the filtered list with no CRM mutation",async({page})=>{
  const first = card(1,"Acme Caraïbes");
  const last = {...card(3,"Maison Horizon"),body:"Bonjour, voici le second message de la campagne."};
  const filter = "Révision Guadeloupe · vague 2";
  const {mutations,readCards,schedules} = await openReview(page,{
    initialFilters:{crmEmailTab:"review",crmEmailQuery:filter},
    initialQueue:[
      {...first,state:"review",reviewNote:filter,body:`${first.body.replace(/\n\nDorian$/,"")}\n\n-- \nDorian Exemple\nCaraaios https://caraaios.com`},
      {...card(2,"Atelier du Lagon"),state:"review",reviewNote:"Autre campagne"},
      {...last,state:"review",reviewNote:filter},
    ],
  });
  const trigger = page.getByRole("button",{name:/Lire l’e-mail pour Acme Caraïbes/});
  await trigger.click();
  const reader = page.getByRole("dialog");
  await expect(reader).toHaveAccessibleName(first.subject);
  await expect(reader.getByText(first.recipientEmail,{exact:true})).toBeVisible();
  await expect(reader.getByRole("region",{name:"Message",exact:true})).toContainText("Pour ces revues, le rapport est-il déjà assemblé");
  await expect(reader.getByText("Dorian Exemple",{exact:true})).toHaveCount(1);
  const dismiss = reader.getByRole("button",{name:"Fermer la lecture de l’e-mail"});
  await expect(dismiss).toBeFocused();
  const signatureLink = reader.getByRole("link",{name:"Caraaios"});
  await dismiss.press("Shift+Tab");
  await expect(signatureLink).toBeFocused();
  await signatureLink.press("Tab");
  await expect(dismiss).toBeFocused();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(reader).toHaveAccessibleName(first.subject);

  const previous = reader.getByRole("button",{name:"E-mail précédent"});
  const next = reader.getByRole("button",{name:"E-mail suivant"});
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(reader.getByText(last.companyName,{exact:true})).toBeVisible();
  await expect(reader.getByRole("region",{name:"Message",exact:true})).toContainText(last.body);
  await expect(reader.getByText("Dorian Exemple",{exact:true})).toHaveCount(1);
  await expect(next).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await expect(reader.getByText(last.companyName,{exact:true})).toBeVisible();
  await previous.click();
  await expect(reader).toHaveAccessibleName(first.subject);
  await page.keyboard.press("ArrowLeft");
  await expect(reader).toHaveAccessibleName(first.subject);
  await page.keyboard.press("ArrowRight");
  await expect(reader.getByText(last.companyName,{exact:true})).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(reader).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("searchbox",{name:"Rechercher un e-mail"})).toHaveValue(filter);
  expect(mutations).toEqual([]);
  expect(schedules).toEqual([]);
  expect(readCards().map(({state})=>state)).toEqual(["review","review","review"]);
});

test("selects only filtered review emails and clears the selection when filters or tabs change",async({page})=>{
  const {restoreSelections}=await openReview(page,{startReview:true});
  await page.getByRole("tab",{name:/^À revoir/}).click();
  const toolbar=page.getByRole("region",{name:"Sélection des e-mails à revoir"});
  const selectAll=toolbar.getByRole("checkbox",{name:/Tout sélectionner/});
  await selectAll.check();
  await expect(toolbar).toContainText("3 e-mails sélectionnés");
  await toolbar.getByRole("button",{name:"Désélectionner",exact:true}).click();
  await expect(selectAll).not.toBeChecked();
  await page.getByRole("checkbox",{name:"Avec une adresse e-mail",exact:true}).check();
  await selectAll.check();
  await expect(toolbar).toContainText("2 e-mails sélectionnés");
  await page.getByRole("searchbox",{name:"Rechercher un e-mail"}).fill("Atelier");
  await expect(toolbar).toContainText("0 e-mail sélectionné");
  await selectAll.check();
  await expect(toolbar).toContainText("1 e-mail sélectionné");
  await page.getByRole("tab",{name:/^Envoyés/}).click();
  await page.getByRole("tab",{name:/^À revoir/}).click();
  await expect(toolbar).toContainText("0 e-mail sélectionné");
  await selectAll.check();
  await toolbar.getByRole("button",{name:"Remettre l’e-mail en validation",exact:true}).click();
  await expect(page.getByRole("status").filter({hasText:"1 e-mail remis en validation."})).toBeVisible();
  expect(restoreSelections).toEqual([[`outreach:${uuid(2)}`]]);
  await page.getByRole("searchbox",{name:"Rechercher un e-mail"}).fill("");
  await page.getByRole("checkbox",{name:"Avec une adresse e-mail",exact:true}).uncheck();
  await expect(page.getByRole("list",{name:"E-mails à revoir"}).getByRole("listitem")).toHaveCount(2);
});

test("keeps only failed review emails selected and retries with the updated revision",async({page})=>{
  const {restoreSelections,schedules}=await openReview(page,{startReview:true,failRestoreOnce:[2]});
  await page.getByRole("tab",{name:/^À revoir/}).click();
  const toolbar=page.getByRole("region",{name:"Sélection des e-mails à revoir"});
  const error=page.getByRole("region",{name:"E-mails",exact:true}).getByRole("alert");
  await toolbar.getByRole("checkbox",{name:/Tout sélectionner/}).check();
  await toolbar.getByRole("button",{name:"Remettre les 3 en validation",exact:true}).click();
  await expect(error).toContainText("1 e-mail n’a pas pu être déplacé et reste sélectionné");
  await expect(page.getByRole("list",{name:"E-mails à revoir"}).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("checkbox",{name:"Sélectionner l’e-mail pour Atelier du Lagon · Thomas Bernard",exact:true})).toBeChecked();
  await expect(page.getByRole("heading",{name:"Objet mis à jour par un collègue"})).toBeVisible();
  await toolbar.getByRole("button",{name:"Remettre l’e-mail en validation",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Aucun e-mail à revoir"})).toBeVisible();
  await expect(error).toHaveCount(0);
  expect(restoreSelections).toEqual([[`outreach:${uuid(1)}`,`outreach:${uuid(2)}`,`outreach:${uuid(3)}`],[`outreach:${uuid(2)}`]]);
  expect(schedules).toHaveLength(0);
});

test("restores a large selection in bounded batches while the toolbar stays available on scroll",async({page})=>{
  const {restoreSelections,schedules}=await openReview(page,{startReview:true,readyCards:105});
  await page.getByRole("tab",{name:/^À revoir/}).click();
  const toolbar=page.getByRole("region",{name:"Sélection des e-mails à revoir"});
  await toolbar.getByRole("checkbox",{name:/Tout sélectionner/}).check();
  await page.getByRole("list",{name:"E-mails à revoir"}).getByRole("listitem").nth(10).scrollIntoViewIfNeeded();
  const bounds=await toolbar.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y+bounds!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await toolbar.getByRole("button",{name:"Remettre les 105 en validation",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Aucun e-mail à revoir"})).toBeVisible();
  expect(restoreSelections.map(batch=>batch.length)).toEqual([100,5]);
  expect(new Set(restoreSelections.flat()).size).toBe(105);
  expect(schedules).toHaveLength(0);
});

test("supports actual mouse or touch swipes in both directions",async({page},testInfo)=>{
  const {schedules}=await openReview(page);
  await swipe(page,testInfo,"left");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await swipe(page,testInfo,"right");
  await expect(page.getByRole("article",{name:"E-mail pour Maison Horizon"})).toBeVisible();
  expect(schedules).toHaveLength(1);
  await expect(page.getByRole("tab",{name:/^À revoir/})).toContainText("1");
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
});
test("keeps a rejected card recoverable without interrupting the next review",async({page})=>{
  const {schedules}=await openReview(page,{failSchedule:true});
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("region",{name:"Validations en cours"})).toContainText("Google a refusé la programmation");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await page.getByLabel("Suivi des validations",{exact:true}).click();
  await page.getByRole("button",{name:"Vérifier Acme Caraïbes",exact:true}).click();
  await page.getByLabel("Rechercher un e-mail").fill("Acme Caraïbes");
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("0");expect(schedules).toHaveLength(1);
});

test("selects the signal variant and finds the recipient coordinates before scheduling",async({page})=>{
  const {schedules,enrichments}=await openReview(page,{source:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await article.getByRole("button",{name:"Signal précis"}).click();
  await expect(article.getByRole("region",{name:"Message",exact:true})).toContainText("J’ai relevé ce signal précis");
  await article.getByRole("button",{name:"Rechercher avec lemlist"}).click();
  await expect(article.getByRole("button",{name:"Actualiser la recherche"})).toBeVisible();
  await expect(article.getByRole("link",{name:/Profil LinkedIn/})).toHaveAttribute("href","https://www.linkedin.com/in/alice-martin");
  await expect(article).toContainText("alice@acme.test");
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeEnabled();
  expect(enrichments).toHaveLength(1);expect(schedules).toHaveLength(0);
  await article.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  expect(schedules).toHaveLength(1);
});

test("keeps a risky enrichment out of the recipient and preserves the source draft",async({page})=>{
  const {schedules,enrichments}=await openReview(page,{source:true,riskyEnrichment:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await article.getByRole("button",{name:"Rechercher avec lemlist"}).click();
  await expect(article).toContainText("À vérifier avant utilisation");
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await expect(article.getByRole("button",{name:"Intérêt métier"})).toHaveAttribute("aria-pressed","true");
  expect(enrichments).toHaveLength(1);expect(schedules).toHaveLength(0);
});

test("explains a lemlist plan refusal on the card without changing the email or sending",async({page})=>{
  const {schedules}=await openReview(page,{source:true,lemlistPlanDenied:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await article.getByRole("button",{name:"Rechercher avec lemlist"}).click();
  await expect(article).toContainText("forfait Email Pro ou supérieur");
  await expect(article.getByRole("button",{name:"Réessayer avec lemlist"})).toBeEnabled();
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  expect(schedules).toHaveLength(0);
});

test("requires choosing a complete CRM contact for a source name that cannot be matched safely",async({page})=>{
  const {schedules,enrichments}=await openReview(page,{source:true,unlinkedSource:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article.getByRole("button",{name:"Rechercher avec lemlist"})).toBeDisabled();
  await article.getByRole("button",{name:"Choisir le bon contact dans le CRM"}).click();
  await article.getByLabel("Contact à associer").selectOption(uuid(21));
  await expect(article.getByRole("heading",{name:"Alice Martin"})).toBeVisible();
  await expect(article.getByRole("button",{name:"Rechercher avec lemlist"})).toBeEnabled();
  expect(schedules).toHaveLength(0);expect(enrichments).toHaveLength(0);
});

test("imports a personal file, previews it and fills the card without calling lemlist or sending",async({page})=>{
  const {schedules,enrichments,localSearches}=await openReview(page,{source:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  const original=await article.getByRole("region",{name:"Message",exact:true}).innerText();
  await article.getByRole("button",{name:"Rechercher dans les listes"}).click();
  const dialog=page.getByRole("dialog",{name:"Ma liste d’emails"});await expect(dialog).toBeVisible();
  await dialog.getByLabel("Fichier de contacts").setInputFiles({name:"mes-contacts.csv",mimeType:"text/csv",buffer:Buffer.from("Prénom;Nom;Entreprise;Email\nAlice;Martin;Acme Caraïbes;alice@acme.test")});
  await expect(dialog.getByLabel("Nom de la liste")).toHaveValue("mes-contacts.csv");
  await dialog.getByRole("button",{name:"Prévisualiser la liste"}).click();
  await expect(dialog.getByRole("region",{name:"Aperçu de l’import"})).toContainText("alice@acme.test");
  await dialog.getByRole("button",{name:"Importer 1 adresse"}).click();
  await expect(dialog.getByRole("status")).toContainText("1 adresse importée");
  await dialog.getByRole("button",{name:"Fermer",exact:true}).click();
  await expect(dialog).not.toBeVisible();
  await article.getByRole("button",{name:"Rechercher dans les listes"}).click();
  await expect(article).toContainText("Adresse issue de « mes-contacts.csv »");
  await expect(article).toContainText("alice@acme.test");
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeEnabled();
  await expect(article.getByRole("region",{name:"Message",exact:true})).toHaveText(original,{useInnerText:true});
  await expect(article.getByRole("button",{name:"Rechercher avec lemlist"})).toBeVisible();
  expect(localSearches).toHaveLength(1);expect(schedules).toHaveLength(0);expect(enrichments).toHaveLength(0);
});

test("lets the user choose an ambiguous email and refine a missing result",async({page})=>{
  const {schedules,enrichments}=await openReview(page,{source:true,localList:true,localAmbiguous:true,localMissing:true});
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await article.getByRole("button",{name:"Rechercher dans les listes"}).click();
  const results=article.getByRole("region",{name:"Résultats dans ma liste"});
  await expect(results).toContainText("Aucune adresse correspondante");
  await results.getByLabel("Affiner la recherche dans ma liste").fill("alice");
  await results.getByRole("button",{name:"Rechercher",exact:true}).click();
  await expect(results.getByRole("button",{name:/^Utiliser alice/})).toHaveCount(2);
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await results.getByRole("button",{name:"Utiliser alice.martin@acme.test",exact:true}).click();
  await expect(article).toContainText("alice.martin@acme.test");
  await expect(article.getByRole("button",{name:/Programmer l’envoi/})).toBeEnabled();
  expect(schedules).toHaveLength(0);expect(enrichments).toHaveLength(0);
});

test("keeps the import dialog accessible and ignores background swipe shortcuts",async({page})=>{
  const {schedules,enrichments}=await openReview(page);
  await page.getByRole("button",{name:"Importer ma liste",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Ma liste d’emails"});
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Alt+ArrowLeft");await page.keyboard.press("Alt+ArrowRight");
  const violations=(await new AxeBuilder({page}).include('dialog[open]').analyze()).violations.filter((issue)=>["critical","serious"].includes(issue.impact ?? ""));
  expect(violations.map((issue)=>({id:issue.id,targets:issue.nodes.map((node)=>node.target)}))).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
  await expect(page.getByRole("tab",{name:/^À revoir/})).toContainText("0");
  expect(schedules).toHaveLength(0);expect(enrichments).toHaveLength(0);
});
test("blocks incomplete emails and shows the mailbox connection requirement",async({page})=>{
  const {schedules}=await openReview(page,{connected:false});
  await expect(page.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await page.getByLabel("Rechercher un e-mail").fill("Maison Horizon");
  await expect(page.getByRole("article")).toContainText("Adresse e-mail à compléter");
  await page.getByRole("button",{name:"Modifier cet e-mail"}).click();
  await page.getByLabel("Adresse du destinataire").fill("camille@example.test");
  await page.getByRole("button",{name:"Enregistrer",exact:true}).click();
  await expect(page.getByRole("article")).toContainText("camille@example.test");
  await expect(page.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await page.getByRole("button",{name:/Connecter Gmail/}).click();
  await expect(page.locator('[aria-labelledby="email-review-title"]').getByRole("alert")).toContainText("connexion Google Workspace doit être activée");expect(schedules).toHaveLength(0);
});
test("previews the imported signature and updates it without sending a message",async({page})=>{
  const {schedules}=await openReview(page);
  const signature=page.getByRole("region",{name:"Signature Gmail",exact:true});
  await expect(signature).toContainText("Dorian Exemple");
  await expect(signature.getByRole("link",{name:"Caraaios"})).toHaveAttribute("href","https://caraaios.com");
  await page.getByText("Paramètres d’envoi",{exact:true}).click();
  await page.getByRole("button",{name:"Actualiser la signature Gmail"}).click();
  await expect(signature).toContainText("nouvelle signature");
  await expect(page.getByRole("status")).toContainText("signature Gmail est à jour");expect(schedules).toHaveLength(0);
});

test("removes only the redundant sign-off from preview and editor while preserving the Gmail signature",async({page},testInfo)=>{
  const {schedules,mutations,readCards}=await openReview(page);
  const originalBody=card(1,"Acme Caraïbes").body;
  const expectedBody=originalBody.slice(0,-"\n\nDorian".length);
  const message=page.getByRole("region",{name:"Message",exact:true});
  await expect(message.locator(":scope > div").first()).toHaveText(expectedBody);
  await expect(message).toContainText("Je suis Dorian, fondateur de Caraaios.");
  await expect(message.getByRole("region",{name:"Signature Gmail",exact:true})).toContainText("Dorian Exemple");
  await expect(message.getByRole("link",{name:"Caraaios",exact:true})).toHaveAttribute("href","https://caraaios.com");
  await page.getByRole("button",{name:"Modifier cet e-mail",exact:true}).click();
  const editor=page.getByRole("textbox",{name:"Message",exact:true});
  await expect(editor).toHaveValue(expectedBody);
  expect(await page.evaluate(()=>window.dispatchEvent(new Event("beforeunload",{cancelable:true})))).toBe(true);
  await editor.fill(`${expectedBody}\n\nUne précision utile.`);
  expect(await page.evaluate(()=>window.dispatchEvent(new Event("beforeunload",{cancelable:true})))).toBe(false);
  await editor.fill(expectedBody);
  await page.getByRole("button",{name:"Annuler",exact:true}).click();
  await expect(message.locator(":scope > div").first()).toHaveText(expectedBody);
  expect(readCards()[0].body).toBe(originalBody);
  expect(mutations).toHaveLength(0);
  expect(schedules).toHaveLength(0);
  await message.scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("single-gmail-signature.png"),fullPage:true});
});

test("keeps imported P4 and P5 sources intact while cleaning each draft sign-off",async({page})=>{
  const {schedules,readCards}=await openReview(page,{source:true});
  const originals=readCards()[0].source!;
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  const body=article.getByRole("region",{name:"Message",exact:true}).locator(":scope > div").first();
  await expect(body).toHaveText(originals.p4.slice(0,-"\n\nDorian".length));
  await article.getByRole("button",{name:"Signal précis"}).click();
  await expect(article.getByRole("button",{name:"Signal précis"})).toHaveAttribute("aria-pressed","true");
  await expect(body).toHaveText("Bonjour Alice,\n\nJ’ai relevé ce signal précis pour vos bilans partenaires.");
  await article.getByRole("button",{name:"Modifier cet e-mail",exact:true}).click();
  await expect(page.getByRole("textbox",{name:"Message",exact:true})).toHaveValue("Bonjour Alice,\n\nJ’ai relevé ce signal précis pour vos bilans partenaires.");
  await page.getByRole("button",{name:"Annuler",exact:true}).click();
  await article.getByRole("button",{name:"Intérêt métier"}).click();
  await expect(body).toHaveText(originals.p4.slice(0,-"\n\nDorian".length));
  await expect(article.getByRole("region",{name:"Signature Gmail",exact:true})).toContainText("Dorian Exemple");
  expect(readCards()[0].source).toMatchObject({p4:originals.p4,p5:originals.p5});
  expect(schedules).toHaveLength(0);
});

for(const setup of [{name:"disconnected mailbox",options:{connected:false}},{name:"no HTML signature",options:{signatureHtml:""}}]) test(`preserves the plain sign-off for ${setup.name}`,async({page})=>{
  const {schedules,mutations}=await openReview(page,setup.options);
  const originalBody=card(1,"Acme Caraïbes").body;
  const message=page.getByRole("region",{name:"Message",exact:true});
  await expect(message.locator(":scope > div").first()).toHaveText(originalBody);
  await expect(message.getByRole("region",{name:"Signature Gmail",exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"Modifier cet e-mail",exact:true}).click();
  await expect(page.getByRole("textbox",{name:"Message",exact:true})).toHaveValue(originalBody);
  expect(mutations).toHaveLength(0);
  expect(schedules).toHaveLength(0);
});

for(const state of ["scheduled","sent"] as const) test(`preserves the actual frozen legacy ${state} body with its original sign-off`,async({page})=>{
  const {schedules,readCards}=await openReview(page,{startScheduled:state==="scheduled",startSent:state==="sent"});
  await page.getByRole("tab",{name:state==="scheduled" ? /^Programmés/ : /^Envoyés/}).click();
  await page.getByRole("button",{name:/Voir l’e-mail/}).click();
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  const message=article.getByRole("region",{name:"Message",exact:true});
  await expect(message.locator(":scope > div").first()).toHaveText(card(1,"Acme Caraïbes").body);
  await expect(message.getByRole("region",{name:"Signature Gmail",exact:true})).toContainText("Dorian Exemple");
  await expect(article.getByRole("button",{name:"Modifier cet e-mail",exact:true})).toHaveCount(0);
  expect(readCards()[0].body).toBe(card(1,"Acme Caraïbes").body);
  expect(schedules).toHaveLength(0);
});

test("requires importing the signature for a previously connected mailbox",async({page})=>{
  const {schedules}=await openReview(page,{signatureNeedsReconnect:true});
  await expect(page.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await page.getByRole("button",{name:"Importer ma signature Gmail"}).click();
  await expect(page.locator('[aria-labelledby="email-review-title"]').getByRole("alert")).toContainText("connexion Google Workspace");
  expect(schedules).toHaveLength(0);
});

test("shows the exact Paris departure and keeps scheduled cards frozen until cancellation",async({page},testInfo)=>{
  const {schedules}=await openReview(page);
  const banner=page.getByLabel("Programmation des e-mails");
  await expect(banner).toContainText("19 oct. 2026, 08:00");
  await expect(page.locator('[aria-labelledby="email-review-title"]')).toContainText("prospection@example.com");
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await page.getByRole("tab",{name:/^Programmés/}).click();
  const list=page.getByRole("list",{name:"E-mails programmés"});
  await expect(list).toContainText("19 oct. 2026, 08:00");
  await expect(list).toContainText("Depuis prospection@example.com");
  await list.getByRole("button",{name:/Voir l’e-mail/}).click();
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article.getByRole("button",{name:"Modifier cet e-mail"})).toHaveCount(0);
  await expect(article.getByRole("button",{name:"Rechercher avec lemlist"})).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath("review-scheduled.png"),fullPage:true});
  await page.keyboard.press("Alt+ArrowRight");
  expect(schedules).toHaveLength(1);
  await article.getByRole("button",{name:"Annuler la programmation"}).click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("0");
  await page.getByRole("tab",{name:/^À valider/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"}).getByRole("button",{name:"Modifier cet e-mail"})).toBeVisible();
  expect(schedules).toHaveLength(1);
});

for(const option of ["schedulerConfigured","schedulerConnected"] as const) test(`blocks scheduling when ${option} is false without blocking backlog decisions`,async({page})=>{
  const {schedules}=await openReview(page,{[option]:false});
  await expect(page.getByLabel("Programmation des e-mails")).toContainText("Programmation Google à connecter");
  await expect(page.getByRole("button",{name:/Programmer l’envoi/})).toBeDisabled();
  await page.keyboard.press("Alt+ArrowRight");
  expect(schedules).toHaveLength(0);
  await page.getByRole("button",{name:/À revoir.*Glisser à gauche/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  expect(schedules).toHaveLength(0);
});

test("keeps an uncertain cloud receipt out of Sent and prevents duplicate validation",async({page})=>{
  const {schedules}=await openReview(page,{scheduleUnknown:true});
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("region",{name:"Validations en cours"})).toContainText("confirmation de programmation est en attente");
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("0");
  await page.getByLabel("Suivi des validations",{exact:true}).click();
  await page.getByRole("button",{name:"Vérifier Acme Caraïbes",exact:true}).click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await page.getByRole("list",{name:"E-mails programmés"}).getByRole("button",{name:/Voir l’e-mail/}).click();
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(article).toContainText("Programmation à vérifier");
  await expect(article.getByRole("button",{name:"Annuler la programmation"})).toHaveCount(0);
  await article.getByRole("button",{name:"Vérifier la programmation"}).click();
  await expect(page.getByRole("status")).toContainText("Ne validez pas de nouveau cet e-mail");
  await page.keyboard.press("Alt+ArrowRight");
  expect(schedules).toHaveLength(1);
});

test("repairs a historical sent activity without scheduling another email",async({page})=>{
  const {schedules}=await openReview(page,{startSent:true});
  await page.getByRole("tab",{name:/^Envoyés/}).click();
  await page.getByRole("button",{name:/Voir l’e-mail/}).click();
  await page.getByRole("button",{name:"Compléter l’historique"}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toContainText("enregistré dans l’activité");
  expect(schedules).toHaveLength(0);
});

test("moves a scheduled card to Sent only after a confirmed Google receipt",async({page})=>{
  const {schedules}=await openReview(page,{startScheduled:true,confirmScheduleOnRefresh:true});
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("0");
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await page.getByRole("button",{name:/Voir l’e-mail/}).click();
  await page.getByRole("button",{name:"Vérifier la programmation"}).click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("0");
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("1");
  await page.getByRole("tab",{name:/^Envoyés/}).click();
  await expect(page.getByRole("list",{name:"E-mails envoyés"})).toContainText("Acme Caraïbes");
  expect(schedules).toHaveLength(0);
});

test("cancels a definite pre-send failure so the draft can be edited safely",async({page})=>{
  const {schedules}=await openReview(page,{startScheduled:true,startScheduleFailed:true});
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await page.getByRole("list",{name:"E-mails programmés"}).getByRole("button",{name:"Annuler la programmation"}).click();
  await page.getByRole("tab",{name:/^À valider/}).click();
  const article=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await article.getByRole("button",{name:"Modifier cet e-mail"}).click();
  await expect(page.getByRole("textbox",{name:"Message",exact:true})).toBeEditable();
  expect(schedules).toHaveLength(0);
});
test("automatically reconciles due schedules and refreshes the CRM once without a reload loop",async({page})=>{
  await page.clock.install({time:new Date("2026-10-19T08:00:00.000Z")});
  const {reads,confirmCloudSend,schedules}=await openReview(page,{startScheduled:true});
  await expect.poll(()=>reads.stats).toBeGreaterThan(0);
  const previousStats=reads.stats;
  confirmCloudSend();
  await page.clock.runFor(30_100);
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("1");
  await expect.poll(()=>reads.stats).toBeGreaterThan(previousStats);
  await page.clock.runFor(60_000);
  expect(reads.queue).toBeLessThanOrEqual(4);
  expect(reads.maxInFlight).toBe(1);
  expect(schedules).toHaveLength(0);
});

test("coalesces focus and visibility refreshes and updates the parent after a cloud receipt",async({page})=>{
  const {reads,confirmCloudSend,schedules}=await openReview(page,{startScheduled:true,queueDelay:300});
  await expect.poll(()=>reads.stats).toBeGreaterThan(0);
  const previousStats=reads.stats;
  confirmCloudSend();
  await page.evaluate(()=>{window.dispatchEvent(new Event("focus"));document.dispatchEvent(new Event("visibilitychange"));});
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("1");
  await expect.poll(()=>reads.stats).toBeGreaterThan(previousStats);
  expect(reads.maxInFlight).toBe(1);
  expect(reads.queue).toBeLessThanOrEqual(4);
  expect(schedules).toHaveLength(0);
});

test("keeps an unfinished edit intact while cloud polling is paused",async({page})=>{
  await page.clock.install({time:new Date("2026-10-19T08:00:00.000Z")});
  const {reads,confirmCloudSend}=await openReview(page,{startScheduled:true});
  await page.getByRole("button",{name:"Modifier cet e-mail"}).click();
  await page.getByLabel("Objet",{exact:true}).fill("Mon texte encore en cours");
  const previousReads=reads.queue;
  confirmCloudSend();
  await page.clock.runFor(65_000);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  expect(reads.queue).toBe(previousReads);
  await expect(page.getByLabel("Objet",{exact:true})).toHaveValue("Mon texte encore en cours");
  await page.getByRole("button",{name:"Annuler",exact:true}).click();
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("1");
});

test("does not let an older background read overwrite a newly scheduled card",async({page})=>{
  const {reads,schedules}=await openReview(page,{startScheduled:true,queueDelay:800});
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect.poll(()=>reads.inFlight).toBe(1);
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("2");
  await expect.poll(()=>reads.inFlight).toBe(0);
  await expect(page.getByRole("article")).toContainText("Maison Horizon");
  expect(reads.maxInFlight).toBe(1);
  expect(schedules).toHaveLength(1);
});

test("refreshes CRM counters when the email refresh button records a receipt",async({page})=>{
  const {reads,confirmCloudSend}=await openReview(page,{startScheduled:true});
  await expect.poll(()=>reads.stats).toBeGreaterThan(0);
  const previousStats=reads.stats;
  confirmCloudSend();
  await page.getByRole("button",{name:"Actualiser les e-mails"}).click();
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("1");
  await expect.poll(()=>reads.stats).toBeGreaterThan(previousStats);
});

test("refreshes the parent after receipts reconciled during the initial load",async({page})=>{
  const {reads}=await openReview(page,{reconciledOnInitialRead:true});
  await expect.poll(()=>reads.stats).toBeGreaterThan(1);
  expect(reads.queue).toBeLessThanOrEqual(3);
});

test("explains the daily Google quota without blocking a valid schedule",async({page},testInfo)=>{
  const {schedules}=await openReview(page,{quotaRemaining:0});
  const banner=page.getByLabel("Programmation des e-mails");
  await expect(banner).toContainText("Quota Google disponible : 0 destinataire");
  await expect(banner).toContainText("Les envois attendront le renouvellement du quota");
  const scheduleButton=page.getByRole("button",{name:/Programmer l’envoi/});
  await expect(scheduleButton).toBeEnabled();
  await page.screenshot({path:testInfo.outputPath("google-quota-ready.png"),fullPage:true});
  await scheduleButton.click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
  expect(schedules).toHaveLength(1);
});

test("describes a confirmed scheduling failure accurately after verification",async({page})=>{
  await openReview(page,{startScheduled:true,startScheduleFailed:true});
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await page.getByRole("button",{name:/Voir l’e-mail/}).click();
  await page.getByRole("button",{name:"Vérifier la programmation"}).click();
  await expect(page.getByRole("status")).toContainText("Google confirme que cet envoi a échoué");
});

test("renders accessible responsive cards and useful empty states",async({page},testInfo)=>{
  await openReview(page);
  await expect(page.getByRole("button",{name:"E-mails",exact:true})).toHaveAttribute("aria-pressed","true");
  const issues=(await new AxeBuilder({page}).include('[aria-labelledby="email-review-title"]').analyze()).violations.filter((issue)=>["critical","serious"].includes(issue.impact ?? ""));
  expect(issues).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.getByRole("heading",{name:"E-mails",exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:testInfo.outputPath("review-ready.png"),fullPage:true});
  await page.getByRole("tab",{name:/^À revoir/}).click();
  await expect(page.getByRole("heading",{name:"Aucun e-mail à revoir"})).toBeVisible();
  await page.getByRole("tab",{name:/^Envoyés/}).click();
  await expect(page.getByRole("heading",{name:"Aucun e-mail envoyé"})).toBeVisible();
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await expect(page.getByRole("heading",{name:"Aucun e-mail programmé"})).toBeVisible();
});


async function captureNextCardLatency(page:Page,company:string) {
  await page.evaluate((name)=>{
    const measured=window as unknown as Window & {swipeLatencyMs:number|null};
    measured.swipeLatencyMs=null;
    window.addEventListener("pointerup",()=>{
      const started=performance.now();
      const check=()=>{
        const next=document.querySelector(`article[aria-label="E-mail pour ${name}"]`);
        if(next && next.getBoundingClientRect().width>0) measured.swipeLatencyMs=performance.now()-started;
        else if(performance.now()-started<5_000) requestAnimationFrame(check);
      };
      requestAnimationFrame(check);
    },{once:true,capture:true});
  },company);
}

function departingIsProtected(page:Page) {
  return page.evaluate(()=>{const event=new Event("beforeunload",{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;});
}

test("advances real swipes while Google is slow and handles out-of-order receipts without a queue reload",async({page},testInfo)=>{
  const {reads,decisions,schedules,decisionTraffic,completeDecision}=await openReview(page,{holdDecisions:true,readyCards:5});
  const previousReads=reads.queue;
  await captureNextCardLatency(page,"Atelier du Lagon");
  await swipe(page,testInfo,"left");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible({timeout:1_200});
  await expect.poll(()=>page.evaluate(()=>(window as unknown as Window & {swipeLatencyMs:number|null}).swipeLatencyMs)).not.toBeNull();
  const firstAdvance=await page.evaluate(()=>(window as unknown as Window & {swipeLatencyMs:number}).swipeLatencyMs);
  await captureNextCardLatency(page,"Maison Horizon");
  await swipe(page,testInfo,"right");
  await expect(page.getByRole("article",{name:"E-mail pour Maison Horizon"})).toBeVisible({timeout:1_200});
  await expect.poll(()=>page.evaluate(()=>(window as unknown as Window & {swipeLatencyMs:number|null}).swipeLatencyMs)).not.toBeNull();
  const secondAdvance=await page.evaluate(()=>(window as unknown as Window & {swipeLatencyMs:number}).swipeLatencyMs);
  expect(firstAdvance).toBeLessThan(1_200);expect(secondAdvance).toBeLessThan(1_200);
  await expect.poll(()=>decisions.length).toBe(2);
  expect(decisionTraffic.inFlight).toBe(2);
  await expect(page.getByRole("region",{name:"Validations en cours"})).toContainText("Acme Caraïbes");
  await expect(page.getByRole("region",{name:"Validations en cours"})).toContainText("Atelier du Lagon");
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("0");
  expect(await departingIsProtected(page)).toBe(true);
  await page.screenshot({path:testInfo.outputPath("swipe-background-validation.png"),fullPage:true});
  await new Promise((resolve)=>setTimeout(resolve,3_000));
  await expect(page.getByRole("article",{name:"E-mail pour Maison Horizon"})).toBeVisible();
  await page.getByRole("button",{name:"Modifier cet e-mail"}).click();
  await page.getByLabel("Objet",{exact:true}).fill("Objet encore en cours de rédaction");
  completeDecision(2);
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
  await expect(page.getByRole("article",{name:"E-mail pour Maison Horizon"})).toBeVisible();
  expect(await departingIsProtected(page)).toBe(true);
  completeDecision(1);
  await expect(page.getByRole("tab",{name:/^À revoir/})).toContainText("1");
  await expect(page.getByLabel("Objet",{exact:true})).toHaveValue("Objet encore en cours de rédaction");
  await expect(page.getByLabel("Objet",{exact:true})).toBeFocused();
  await page.getByRole("button",{name:"Annuler",exact:true}).click();
  await expect.poll(()=>departingIsProtected(page)).toBe(false);
  expect(reads.queue).toBe(previousReads);
  expect(schedules).toHaveLength(1);
  const latencyPath=testInfo.outputPath("swipe-latency.json");
  await writeFile(latencyPath,JSON.stringify({firstAdvanceMs:firstAdvance,secondAdvanceMs:secondAdvance,networkDelayMs:3_000,queueReadsAfterSwipes:reads.queue-previousReads}));
  await testInfo.attach("swipe-latency.json",{path:latencyPath,contentType:"application/json"});
});

test("bounds pending decisions at three and prevents duplicate gestures",async({page})=>{
  const {decisions,decisionTraffic,completeDecision,schedules}=await openReview(page,{holdDecisions:true,readyCards:5});
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await page.keyboard.press("Alt+ArrowRight");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  expect(decisions).toHaveLength(1);
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Maison Horizon"})).toBeVisible();
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Quatrième entreprise"})).toBeVisible();
  await expect(page.getByRole("button",{name:/Confirmation des 3 cartes/})).toBeDisabled();
  await page.keyboard.press("Alt+ArrowRight");
  expect(decisions).toHaveLength(3);
  expect(decisionTraffic.maxInFlight).toBe(3);
  completeDecision(2);
  await expect(page.getByRole("button",{name:/Programmer l’envoi/})).toBeEnabled();
  await expect(page.getByRole("article",{name:"E-mail pour Quatrième entreprise"})).toBeVisible();
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Cinquième entreprise"})).toBeVisible();
  completeDecision(4);completeDecision(1);completeDecision(3);
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("4");
  await expect(page.getByRole("article",{name:"E-mail pour Cinquième entreprise"})).toBeVisible();
  expect(new Set(schedules).size).toBe(4);
  expect(schedules).toHaveLength(4);
  expect(decisionTraffic.maxInFlight).toBe(3);
});

test("recovers a refused background scheduling without losing the next draft or resending automatically",async({page})=>{
  const {completeDecision,schedules}=await openReview(page,{holdDecisions:true,readyCards:5});
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  completeDecision(1,"rejected");
  await expect(page.getByRole("region",{name:"Validations en cours"})).toContainText("Google a refusé la programmation");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  expect(schedules).toHaveLength(1);
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("0");
  await page.getByLabel("Suivi des validations",{exact:true}).click();
  await page.getByRole("button",{name:"Vérifier Acme Caraïbes",exact:true}).click();
  await page.getByLabel("Rechercher un e-mail").fill("Acme Caraïbes");
  const recovered=page.getByRole("article",{name:"E-mail pour Acme Caraïbes"});
  await expect(recovered).toContainText("Vos revues de comptes partenaires");
  await expect(recovered.getByRole("button",{name:/Programmer l’envoi/})).toBeEnabled();
  await recovered.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect.poll(()=>schedules.length).toBe(2);
  completeDecision(1);
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
});

test("keeps an ambiguous background receipt frozen while allowing the next prospect to progress",async({page})=>{
  const {completeDecision,schedules}=await openReview(page,{holdDecisions:true,readyCards:5});
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  completeDecision(1,"ambiguous");
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("0");
  await page.getByLabel("Suivi des validations",{exact:true}).click();
  await page.getByRole("button",{name:"Vérifier Acme Caraïbes",exact:true}).click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
  await expect(page.getByRole("tab",{name:/^Envoyés/})).toContainText("0");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await page.getByRole("tab",{name:/^Programmés/}).click();
  await page.getByRole("list",{name:"E-mails programmés"}).getByRole("button",{name:/Voir l’e-mail/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toContainText("Programmation à vérifier");
  await page.keyboard.press("Alt+ArrowRight");
  expect(schedules).toHaveLength(1);
});

test("reconciles a lost response with a single-card read and never repeats the send request",async({page})=>{
  const {completeDecision,schedules,reads}=await openReview(page,{holdDecisions:true,readyCards:5});
  const beforeReads=reads.queue;
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  completeDecision(1,"disconnect");
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("0");
  await page.getByLabel("Suivi des validations",{exact:true}).click();
  await page.getByRole("button",{name:"Vérifier Acme Caraïbes",exact:true}).click();
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  expect(schedules).toHaveLength(1);
  expect(reads.queue).toBe(beforeReads);
});

test("restores a rejected backlog decision without taking the current card away",async({page})=>{
  const {completeDecision,schedules}=await openReview(page,{holdDecisions:true,readyCards:5});
  await page.getByRole("button",{name:/À revoir.*Glisser à gauche/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  completeDecision(1,"rejected");
  await expect(page.getByRole("region",{name:"Validations en cours"})).toContainText("mise à revoir n’a pas été enregistrée");
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await expect(page.getByRole("tab",{name:/^À revoir/})).toContainText("0");
  await page.getByLabel("Suivi des validations",{exact:true}).click();
  await page.getByRole("button",{name:"Vérifier Acme Caraïbes",exact:true}).click();
  await page.getByLabel("Rechercher un e-mail").fill("Acme Caraïbes");
  await expect(page.getByRole("article",{name:"E-mail pour Acme Caraïbes"})).toBeVisible();
  expect(schedules).toHaveLength(0);
});


test("protects in-app navigation until the background validation is confirmed",async({page})=>{
  const {completeDecision,schedules}=await openReview(page,{holdDecisions:true,readyCards:5});
  let dialogs=0;
  page.on("dialog",async dialog=>{dialogs+=1;await dialog.dismiss();});
  await page.getByRole("button",{name:/Programmer l’envoi/}).click();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  await page.getByRole("button",{name:"Liste",exact:true}).click();
  expect(dialogs).toBe(1);
  await expect(page.getByRole("heading",{name:"E-mails",exact:true})).toBeVisible();
  await expect(page.getByRole("article",{name:"E-mail pour Atelier du Lagon"})).toBeVisible();
  completeDecision(1);
  await expect(page.getByRole("tab",{name:/^Programmés/})).toContainText("1");
  await page.getByRole("button",{name:"Liste",exact:true}).click();
  await expect(page.getByRole("heading",{name:"E-mails",exact:true})).toHaveCount(0);
  expect(dialogs).toBe(1);
  expect(schedules).toHaveLength(1);
});
