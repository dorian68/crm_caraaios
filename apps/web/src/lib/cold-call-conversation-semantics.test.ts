import { describe,expect,it } from "vitest";
import baselineOracles from "../../../../scripts/fixtures/cold-call-semantic-oracles.fr.json";
import dialogueCorpus from "../../../../scripts/fixtures/cold-call-dialogues.fr.json";
import spokenOracles from "../../../../scripts/fixtures/cold-call-spoken-oracles.fr.json";
import type { CallPlaybook,CallSegment,CallSession } from "./cold-call-contract";
import { CURRENT_CALL_PLAYBOOK,INITIAL_CALL_PLAYBOOK } from "./cold-call-playbook";
import { extractCallReview,isExplicitCallOptOut,isExplicitCallPhoneOptOut,suggestCallScenario } from "./cold-call-ai-rules";

function call(turns:ReadonlyArray<{speaker:string;text:string}>,playbook:CallPlaybook=CURRENT_CALL_PLAYBOOK):CallSession {
  return {id:"SIMULATION-call",prospectId:"SIMULATION-company",contactId:"SIMULATION-contact",revision:1,status:"active",playbook,preparation:{objective:"Vérifier la pertinence",opening:"Bonjour",questions:[],facts:[],hypotheses:[],missing:[],nextStep:"Un accord explicite pour poursuivre"},scenarioId:"right_person",scenarioHistory:[],pinnedPhrase:null,choiceRevision:0,askedQuestions:[],notes:"Note commerciale manuelle à conserver",review:{outcome:"reached",summary:"",learned:"",toConfirm:"",nextAction:"",callbackAt:null,proposals:[],followUpDraft:""},reviewEdited:false,segments:turns.map((turn,index)=>({id:`simulation:${index}`,externalId:String(index),sourceId:"SIMULATION",text:turn.text,speakerRole:turn.speaker as CallSegment["speakerRole"],speaker:null,startMs:index*1000,endMs:index*1000+500,final:true,updatedAt:"2026-10-25T12:00:00.000Z"})),suggestions:[],meetily:null,activityId:null,createdAt:"2026-10-25T12:00:00.000Z",updatedAt:"2026-10-25T12:00:00.000Z",startedAt:"2026-10-25T12:00:00.000Z",closedAt:null,retentionUntil:"2027-04-23T12:00:00.000Z"};
}

describe("independent pre-patch business oracles",()=>{
  for(const oracle of baselineOracles.cases)it(oracle.id,()=>{
    const session=call(oracle.turns,INITIAL_CALL_PLAYBOOK);
    const before=JSON.stringify(session);
    expect(suggestCallScenario(session)?.scenarioId??null).toBe(oracle.expectedScenario);
    if(oracle.expectedOptout!==undefined)expect(session.segments.some(segment=>segment.speakerRole==="prospect"&&isExplicitCallOptOut(segment.text))).toBe(oracle.expectedOptout);
    if(oracle.expectedReviewOutcome!==undefined)expect(extractCallReview(session).outcome).toBe(oracle.expectedReviewOutcome);
    expect(JSON.stringify(session)).toBe(before);
  });
});

describe("long conversations, topic changes and corrected logical sequences",()=>{
  for(const dialogue of dialogueCorpus.dialogues)it(dialogue.id,()=>{
    const session=call([]);
    const segments=new Map<number,CallSegment>();
    for(const step of dialogue.steps){
      if(!step.text||!step.sequenceId)continue;
      segments.set(step.sequenceId,{id:`SIMULATION:${step.sequenceId}`,externalId:String(step.sequenceId),sourceId:"SIMULATION",text:step.text,speakerRole:step.speaker as CallSegment["speakerRole"],speaker:null,startMs:step.sequenceId*1000,endMs:step.sequenceId*1000+500,final:true,updatedAt:"2026-10-25T12:00:00.000Z"});
      session.segments=[...segments.entries()].sort(([a],[b])=>a-b).map(([,segment])=>segment);
      if(Object.hasOwn(step,"expectedScenario"))expect(suggestCallScenario(session)?.scenarioId??null,`séquence ${step.sequenceId}: ${step.text}`).toBe(step.expectedScenario);
    }
    const review=extractCallReview(session);
    expect(review.outcome).toBe(dialogue.expectedOutcome);
    expect(review.callbackAt).toBeNull();
    expect(review.proposals.every(proposal=>proposal.accepted===false)).toBe(true);
    expect(review.proposals.every(proposal=>proposal.sourceSegmentIds.every(id=>session.segments.some(segment=>segment.id===id&&segment.speakerRole==="prospect")))).toBe(true);
    expect(session.notes).toBe("Note commerciale manuelle à conserver");
  });
});

describe("usable follow-up rather than repeating information already supplied",()=>{
  it("acknowledges an agreed callback without asking whether the prospect wants one",()=>{
    const result=suggestCallScenario(call([{speaker:"prospect",text:"Rappelez-moi le 3 novembre 2026 à 10 heures, heure de Paris."}]))!;
    expect(result.scenarioId).toBe("callback_confirmed");expect(result.phrase).toContain("je note");expect(result.question).toBe("");
  });
  it("does not ask again for a meeting slot and participants supplied together",()=>{
    const result=suggestCallScenario(call([{speaker:"prospect",text:"Mardi à dix heures me va pour un point avec notre responsable du contrôle de gestion."}]))!;
    expect(result.scenarioId).toBe("meeting");expect(result.question).toBe("");expect(result.phrase).not.toMatch(/\d/);
  });
  it("does not ask again for an address and topic given in the same email request",()=>{
    const result=suggestCallScenario(call([{speaker:"prospect",text:"Envoyez un e-mail à camille@example.test concernant la consolidation mensuelle."}]))!;
    expect(result.scenarioId).toBe("send_email");expect(result.question).toBe("");expect(result.phrase).not.toContain("envoyé");
  });
  it("uses the authored v2 privacy response without inventing where a number came from",()=>{
    const result=suggestCallScenario(call([{speaker:"prospect",text:"Comment avez-vous obtenu mon numéro ?"}]))!;
    expect(result.scenarioId).toBe("privacy_source");expect(result.phrase).toBe(CURRENT_CALL_PLAYBOOK.scenarios.find(scenario=>scenario.id==="privacy_source")!.phrase);expect(result.phrase).not.toMatch(/annuaire|LinkedIn|Apollo/);
  });
  it("does not route a negated meeting from a substring in convenons",()=>{
    expect(suggestCallScenario(call([{speaker:"prospect",text:"Oui, convenons d’un rendez-vous. Nous préciserons le créneau par écrit."}]))?.scenarioId).toBe("meeting");
    expect(suggestCallScenario(call([{speaker:"prospect",text:"Non, je ne suis pas disponible mardi pour un rendez-vous."}]))?.scenarioId??null).toBeNull();
  });
  for(const [text,expected] of [
    ["Vous facturez combien pour ce type d’accompagnement ?","budget"],
    ["Tout notre reporting passe déjà dans SAP.","equipped"],
    ["Ça vaut un échange. Jeudi dix heures me convient.","meeting"],
    ["Jeudi à dix heures ne me convient pas.",null],
    ["Mardi à dix heures ne me convient pas, mais jeudi à onze heures me va.","meeting"],
    ["Sur ces sujets, c’est déjà notre expert-comptable qui nous accompagne.","incumbent"],
    ["Le budget n’est pas un problème ; vous facturez combien ?","budget"],
  ] as const)it(`holds out: ${text}`,()=>{expect(suggestCallScenario(call([{speaker:"prospect",text}]))?.scenarioId??null).toBe(expected);});
});

describe("contact permissions and source attribution",()=>{
  it("proposes a phone-only restriction for validation without global disqualification",()=>{
    const text="Ne m’appelez plus au téléphone, mais envoyez-moi un e-mail.";
    expect(isExplicitCallPhoneOptOut(text)).toBe(true);expect(isExplicitCallOptOut(text)).toBe(false);
    const review=extractCallReview(call([{speaker:"prospect",text}]));
    expect(review.outcome).toBe("follow_up");expect(review.proposals).toContainEqual(expect.objectContaining({field:"phonePreference",value:text,sourceSegmentIds:["simulation:0"],accepted:false}));
  });
  it("does not turn temporal restrictions, quoted policy questions or unknown speech into a phone block",()=>{
    for(const text of ["Ne m’appelez pas pendant les clôtures.","Ne m’appelez pas aujourd’hui, mais mardi prochain.","Quand un collaborateur vous dit « ne m’appelez plus au téléphone », que faites-vous ?"]){expect(isExplicitCallPhoneOptOut(text),text).toBe(false);}
    expect(extractCallReview(call([{speaker:"unknown",text:"Ne m’appelez plus au téléphone, envoyez un e-mail."}])).proposals).toEqual([]);
    expect(extractCallReview(call([{speaker:"salesperson",text:"Nous n’avons pas de budget et notre ERP est SAP."}])).proposals).toEqual([]);
  });
  it("does not propose reported speech, negated roles or denied pains as positive CRM facts",()=>{
    const review=extractCallReview(call([{speaker:"prospect",text:"Vous avez dit que nous utilisons SAP ; ce n’est pas le cas."},{speaker:"prospect",text:"Je ne suis pas responsable du reporting."},{speaker:"prospect",text:"Nous ne rencontrons aucune difficulté avec ce processus."}]));
    expect(review.proposals).toEqual([]);
  });
  it("keeps permanent opt-out and generic refusal distinct in the proposed outcome",()=>{
    expect(extractCallReview(call([{speaker:"prospect",text:"Non merci, ça ne nous intéresse pas."}])).outcome).toBe("not_interested");
    expect(extractCallReview(call([{speaker:"prospect",text:"Merci de supprimer mes coordonnées de votre fichier."}])).outcome).toBe("do_not_contact");
    expect(extractCallReview(call([{speaker:"unknown",text:"Merci de supprimer mes coordonnées de votre fichier."}])).outcome).toBe("reached");
  });
});

describe("independent spoken holdout before freezing the engine",()=>{
  for(const oracle of spokenOracles.cases)it(oracle.key,()=>{expect(suggestCallScenario(call([{speaker:"prospect",text:oracle.utterance}]))?.scenarioId??null).toBe(oracle.id);});
  it("proposes a requested callback without inventing the missing date",()=>{
    const review=extractCallReview(call([{speaker:"prospect",text:spokenOracles.cases.find(item=>item.key==="spoken-callback-driving")!.utterance}]));
    expect(review.outcome).toBe("follow_up");expect(review.callbackAt).toBeNull();expect(review.proposals.every(proposal=>!proposal.accepted)).toBe(true);
  });
  it("does not propose an outbound callback when the prospect will take the initiative",()=>{
    const session=call([{speaker:"prospect",text:"N’envoyez rien pour le moment, je vous rappelle moi-même si besoin."}]);
    expect(suggestCallScenario(session)).toBeNull();expect(extractCallReview(session).outcome).toBe("reached");expect(extractCallReview(session).callbackAt).toBeNull();
  });
  it("does not turn a negated interest or a rejected channel into a global refusal",()=>{
    expect(extractCallReview(call([{speaker:"prospect",text:"Ce n’est pas que ça ne m’intéresse pas, je dois d’abord en discuter en interne."}])).outcome).toBe("reached");
    expect(extractCallReview(call([{speaker:"prospect",text:"Non, un mail ne m’intéresse pas. Je préfère qu’on en parle dix minutes."}])).outcome).toBe("interested");
  });
  it("does not infer a meeting when the prospect prefers email instead of talking",()=>{
    for(const text of ["Je préfère un mail plutôt qu’un point.","Je préfère qu’on n’en parle pas.","Non merci, pas intéressé."]){expect(suggestCallScenario(call([{speaker:"prospect",text}]))?.scenarioId??null,text).not.toBe("meeting");}
  });
  it("keeps quoted or commercially spoken talk preferences outside prospect facts",()=>{
    const review=extractCallReview(call([{speaker:"salesperson",text:"Je préfère qu’on en parle dix minutes."},{speaker:"unknown",text:"Je préfère qu’on en parle dix minutes."}]));
    expect(review.outcome).toBe("reached");expect(review.proposals).toEqual([]);expect(review.toConfirm).toContain("Locuteur non identifié");
  });
});
