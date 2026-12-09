import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { addProspectActivity, getProspect, getProspectCrmDatabase } from "./prospect-factory-crm-db";
import type { CallPlaybook, CallPreparation, CallReview, CallSegment, CallSession, CallSessionPatch, CallSuggestion, TranscriptImport } from "./cold-call-contract";
import { callPlaybookSchema, callPreparationSchema, callReviewSchema, initialCallPreparation, parseCallTranscript, transcriptFingerprint, transcriptImportSchema } from "./cold-call-domain";
import { CURRENT_CALL_PLAYBOOK, INITIAL_CALL_PLAYBOOK } from "./cold-call-playbook";
import { isExplicitCallPhoneOptOut } from "./cold-call-ai-rules";

export class ColdCallError extends Error {
  constructor(message: string, public status = 422, public code = "INVALID_CALL_INPUT", public current?: CallSession) { super(message); this.name = "ColdCallError"; }
}

// This additive runtime migration deliberately uses the existing private CRM DB,
// its WAL/foreign-key configuration and its existing administrative RBAC.
export function migrateColdCalls() {
  const db = getProspectCrmDatabase();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cold_call_playbooks (
      id TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL,
      created_at TEXT NOT NULL, PRIMARY KEY(id,version)
    );
    CREATE TABLE IF NOT EXISTS cold_call_sessions (
      id TEXT PRIMARY KEY,
      prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE RESTRICT,
      contact_id TEXT NOT NULL REFERENCES prospect_factory_contacts(id) ON DELETE RESTRICT,
      request_id TEXT NOT NULL UNIQUE, request_fingerprint TEXT NOT NULL,
      meeting_id TEXT UNIQUE,
      revision INTEGER NOT NULL, payload TEXT NOT NULL,
      retention_until TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cold_call_sessions_prospect ON cold_call_sessions(prospect_id,updated_at);
    CREATE TABLE IF NOT EXISTS cold_call_transcript_events (
      session_id TEXT NOT NULL REFERENCES cold_call_sessions(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL, event_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
      PRIMARY KEY(session_id,source_id,event_id)
    );
    CREATE TABLE IF NOT EXISTS cold_call_contact_blocks (
      contact_id TEXT PRIMARY KEY REFERENCES prospect_factory_contacts(id) ON DELETE CASCADE,
      session_id TEXT, blocked_at TEXT NOT NULL, reason TEXT NOT NULL
    );
  `);
  db.prepare("INSERT OR IGNORE INTO cold_call_playbooks(id,version,payload,created_at) VALUES(?,?,?,?)").run(INITIAL_CALL_PLAYBOOK.id, 1, JSON.stringify(INITIAL_CALL_PLAYBOOK), INITIAL_CALL_PLAYBOOK.createdAt);
  // Upgrade only the untouched distributed seed. Never overwrite an edition
  // authored by the operator, and never UPDATE an existing call's snapshot.
  db.prepare(`INSERT OR IGNORE INTO cold_call_playbooks(id,version,payload,created_at)
    SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM cold_call_playbooks WHERE id=? AND version=1 AND payload=?)
    AND NOT EXISTS (SELECT 1 FROM cold_call_playbooks WHERE id=? AND version>1)`).run(CURRENT_CALL_PLAYBOOK.id,CURRENT_CALL_PLAYBOOK.version,JSON.stringify(CURRENT_CALL_PLAYBOOK),CURRENT_CALL_PLAYBOOK.createdAt,INITIAL_CALL_PLAYBOOK.id,JSON.stringify(INITIAL_CALL_PLAYBOOK),INITIAL_CALL_PLAYBOOK.id);
  return db;
}
function timestamp() { return new Date().toISOString(); }
function requireSession(id: string): CallSession {
  const current = getCallSession(id);
  if (!current) throw new ColdCallError("Session d’appel introuvable.", 404, "CALL_NOT_FOUND");
  return current;
}
function checkRevision(current: CallSession, expected: number) {
  if (current.revision !== expected) throw new ColdCallError("La session a été modifiée. Rechargez-la avant de réessayer.", 409, "REVISION_CONFLICT", current);
}
function stampReviewEvidence(review:CallReview,current:CallSession):CallReview {
  return {...review,proposals:review.proposals.map(p=>({...p,sourceTexts:Object.fromEntries(p.sourceSegmentIds.flatMap(id=>{const s=current.segments.find(segment=>segment.id===id);return s?[[id,s.text]]:[];}))}))};
}
function persist(next: CallSession, previousRevision: number) {
  const result = migrateColdCalls().prepare("UPDATE cold_call_sessions SET revision=?,payload=?,meeting_id=?,updated_at=? WHERE id=? AND revision=?").run(next.revision, JSON.stringify(next), next.meetily?.meetingId ?? null, next.updatedAt, next.id, previousRevision);
  if (!result.changes) throw new ColdCallError("La session a été modifiée.", 409, "REVISION_CONFLICT", requireSession(next.id));
  return next;
}
function mutate(id: string, expected: number, change: (current: CallSession) => void, allowClosed = false) {
  const current = requireSession(id);
  checkRevision(current, expected);
  if (!allowClosed && current.status === "closed") throw new ColdCallError("Cet appel est clôturé.", 409, "CALL_CLOSED");
  change(current);
  current.updatedAt = timestamp();
  current.revision += 1;
  return persist(current, expected);
}

export function listCallPlaybooks(): CallPlaybook[] {
  return (migrateColdCalls().prepare("SELECT payload FROM cold_call_playbooks p WHERE version=(SELECT MAX(version) FROM cold_call_playbooks p2 WHERE p2.id=p.id) ORDER BY created_at DESC").all() as {payload:string}[]).map(r => JSON.parse(r.payload));
}
export function saveCallPlaybook(playbook: CallPlaybook, expectedVersion?: number, options: { withinTransaction?: boolean } = {}): CallPlaybook {
  const parsed = callPlaybookSchema.parse(playbook);
  const db = migrateColdCalls();
  const begin = options.withinTransaction ? "SAVEPOINT commercial_playbook_write" : "BEGIN IMMEDIATE";
  const commit = options.withinTransaction ? "RELEASE SAVEPOINT commercial_playbook_write" : "COMMIT";
  const rollback = options.withinTransaction ? "ROLLBACK TO SAVEPOINT commercial_playbook_write; RELEASE SAVEPOINT commercial_playbook_write" : "ROLLBACK";
  db.exec(begin);
  try {
    const current = db.prepare("SELECT MAX(version) AS version FROM cold_call_playbooks WHERE id=?").get(parsed.id) as {version:number|null};
    const version = current.version ?? 0;
    if (version !== (expectedVersion ?? 0)) throw new ColdCallError("Le playbook a été modifié. Rechargez la dernière version.", 409, "PLAYBOOK_VERSION_CONFLICT");
    const next = { ...parsed, version: version + 1, createdAt: timestamp() };
    db.prepare("INSERT INTO cold_call_playbooks(id,version,payload,created_at) VALUES(?,?,?,?)").run(next.id,next.version,JSON.stringify(next),next.createdAt);
    db.exec(commit); return next;
  } catch(error) { db.exec(rollback); throw error; }
}
export function getCallSession(id: string): CallSession | null {
  const row = migrateColdCalls().prepare("SELECT payload FROM cold_call_sessions WHERE id=?").get(id) as {payload:string}|undefined;
  return row ? JSON.parse(row.payload) : null;
}
export function listCallSessions(prospectId: string): CallSession[] {
  return (migrateColdCalls().prepare("SELECT payload FROM cold_call_sessions WHERE prospect_id=? ORDER BY updated_at DESC LIMIT 100").all(prospectId) as {payload:string}[]).map(r => JSON.parse(r.payload));
}
export function createCallSession(input: {prospectId:string;contactId:string;requestId:string;playbookId?:string}): CallSession {
  z.object({prospectId:z.string().uuid(),contactId:z.string().uuid(),requestId:z.string().min(1).max(200),playbookId:z.string().max(100).optional()}).strict().parse(input);
  const db = migrateColdCalls();
  const fingerprint = createHash("sha256").update(JSON.stringify([input.prospectId,input.contactId,input.playbookId ?? INITIAL_CALL_PLAYBOOK.id])).digest("hex");
  const previous = db.prepare("SELECT payload,request_fingerprint FROM cold_call_sessions WHERE request_id=?").get(input.requestId) as {payload:string;request_fingerprint:string}|undefined;
  if (previous) {
    if (previous.request_fingerprint !== fingerprint) throw new ColdCallError("Cette clé de création est déjà utilisée pour un autre appel.",409,"IDEMPOTENCY_CONFLICT");
    return JSON.parse(previous.payload);
  }
  const prospect = getProspect(input.prospectId);
  if (!prospect) throw new ColdCallError("Compte CRM introuvable.",404,"PROSPECT_NOT_FOUND");
  if (!prospect.contacts.some(c => c.id === input.contactId)) throw new ColdCallError("Ce contact n’appartient pas au compte sélectionné.",422,"CONTACT_MISMATCH");
  if (db.prepare("SELECT 1 FROM cold_call_contact_blocks WHERE contact_id=?").get(input.contactId)) throw new ColdCallError("Ce contact a demandé à ne plus être appelé.",409,"DO_NOT_CONTACT");
  const playbook = listCallPlaybooks().find(p => p.id === (input.playbookId ?? INITIAL_CALL_PLAYBOOK.id));
  if (!playbook) throw new ColdCallError("Playbook introuvable.",404,"PLAYBOOK_NOT_FOUND");
  const createdAt = timestamp();
  const retentionUntil = new Date(Date.now() + 180 * 86400000).toISOString();
  const session: CallSession = { id:randomUUID(),prospectId:input.prospectId,contactId:input.contactId,revision:1,status:"preparing",playbook,preparation:initialCallPreparation(prospect,playbook.scenarios[0].phrase,playbook),scenarioId:playbook.scenarios[0].id,scenarioHistory:[],pinnedPhrase:null,choiceRevision:0,askedQuestions:[],notes:"",review:{outcome:"reached",summary:"",learned:"",toConfirm:"",nextAction:"",callbackAt:null,proposals:[],followUpDraft:""},reviewEdited:false,segments:[],suggestions:[],meetily:null,activityId:null,createdAt,updatedAt:createdAt,startedAt:null,closedAt:null,retentionUntil };
  db.prepare("INSERT INTO cold_call_sessions(id,prospect_id,contact_id,request_id,request_fingerprint,revision,payload,retention_until,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(session.id,session.prospectId,session.contactId,input.requestId,fingerprint,session.revision,JSON.stringify(session),retentionUntil,createdAt);
  return session;
}

export const callSessionPatchSchema = z.object({ expectedRevision:z.number().int().positive(),status:z.enum(["preparing","active"]).optional(),preparation:callPreparationSchema.optional(),scenarioId:z.string().max(100).optional(),goBack:z.boolean().optional(),pinnedPhrase:z.string().max(3000).nullable().optional(),pinnedQuestion:z.string().max(1000).nullable().optional(),selectedPrompt:z.object({scenarioId:z.string().min(1).max(100),phrase:z.string().min(1).max(3000),question:z.string().max(1000)}).strict().nullable().optional(),askedQuestions:z.array(z.string().max(1000)).max(200).optional(),notes:z.string().max(50000).optional(),review:callReviewSchema.optional(),segmentRoles:z.record(z.enum(["prospect","salesperson","unknown"])).optional(),meetily:z.object({meetingId:z.string().min(1).max(200),recordingId:z.string().max(200).nullable()}).strict().nullable().optional() }).strict();
export function patchCallSession(id: string, patch: CallSessionPatch): CallSession {
  const parsed = callSessionPatchSchema.parse(patch);
  return mutate(id,parsed.expectedRevision,current => {
    if (parsed.meetily !== undefined && JSON.stringify(parsed.meetily) !== JSON.stringify(current.meetily)) {
      if (current.segments.some(s=>s.sourceId.startsWith("meetily:"))) throw new ColdCallError("Une transcription Meetily est déjà liée. Utilisez une nouvelle session pour une autre réunion.",409,"MEETING_ALREADY_BOUND");
      if (parsed.meetily && migrateColdCalls().prepare("SELECT id FROM cold_call_sessions WHERE meeting_id=? AND id<>?").get(parsed.meetily.meetingId,id)) throw new ColdCallError("Cette réunion est déjà rattachée à un autre appel.",409,"MEETING_ALREADY_BOUND");
      current.meetily = parsed.meetily;
    }
    if (parsed.goBack || parsed.scenarioId !== undefined) {
      const next = parsed.goBack ? current.scenarioHistory.pop() ?? current.scenarioId : parsed.scenarioId!;
      if (!current.playbook.scenarios.some(s => s.id === next)) throw new ColdCallError("Scénario absent du playbook de cet appel.");
      if (!parsed.goBack && next !== current.scenarioId) current.scenarioHistory.push(current.scenarioId);
      current.scenarioId = next; current.selectedPrompt = null; current.choiceRevision += 1;
    }
    if (parsed.selectedPrompt !== undefined) {
      if (parsed.selectedPrompt !== null && parsed.selectedPrompt.scenarioId !== current.scenarioId) throw new ColdCallError("La formulation choisie doit correspondre au scénario actif.",422,"PROMPT_SCENARIO_MISMATCH");
      current.selectedPrompt = parsed.selectedPrompt;
      if (!parsed.goBack && parsed.scenarioId === undefined) current.choiceRevision += 1;
    }
    if (parsed.pinnedPhrase !== undefined || parsed.pinnedQuestion !== undefined) {
      if (parsed.pinnedPhrase !== undefined) {
        current.pinnedPhrase = parsed.pinnedPhrase;
        // A legacy client can still pin a phrase alone. It must not accidentally
        // retain the contextual question from a previous, different suggestion.
        if (parsed.pinnedQuestion === undefined) delete current.pinnedQuestion;
      }
      if (current.pinnedPhrase === null) current.pinnedQuestion = null;
      else if (parsed.pinnedQuestion !== undefined) current.pinnedQuestion = parsed.pinnedQuestion;
      current.choiceRevision += 1;
    }
    if (parsed.notes !== undefined) current.notes = parsed.notes;
    if (parsed.segmentRoles) {
      if(Object.keys(parsed.segmentRoles).some(id=>!current.segments.some(s=>s.id===id))) throw new ColdCallError("Segment absent de cet appel.",422,"SEGMENT_MISMATCH");
      current.segments=current.segments.map(s=>parsed.segmentRoles?.[s.id] ? {...s,speakerRole:parsed.segmentRoles[s.id],speakerRoleConfirmed:true} : s);
      current.choiceRevision += 1;
    }
    if (parsed.askedQuestions !== undefined) current.askedQuestions = parsed.askedQuestions;
    if (parsed.preparation !== undefined) current.preparation = parsed.preparation;
    if (parsed.review !== undefined) { current.review = stampReviewEvidence(parsed.review,current); current.reviewEdited = true; }
    if (parsed.status) { current.status = parsed.status; if (parsed.status === "active") current.startedAt ||= timestamp(); }
  });
}
export function saveCallPreparation(id:string,preparation:CallPreparation,expectedRevision:number) { return mutate(id,expectedRevision,current => { current.preparation = callPreparationSchema.parse(preparation); }); }
export function saveCallReviewDraft(id:string,review:CallReview,expectedRevision:number) {
  const current = requireSession(id);
  if (current.reviewEdited || current.status === "closed") return current;
  return mutate(id,expectedRevision,value => { value.review = stampReviewEvidence(callReviewSchema.parse(review),value); });
}
export function saveCallSuggestion(id:string,suggestion:CallSuggestion) {
  const current = requireSession(id);
  if (current.status === "closed" || current.pinnedPhrase !== null || current.choiceRevision !== suggestion.basedOnChoiceRevision || !current.playbook.scenarios.some(s=>s.id===suggestion.scenarioId)) return current;
  return mutate(id,current.revision,value => { value.suggestions = [...value.suggestions.filter(s=>s.id!==suggestion.id),suggestion].slice(-30); });
}

function orderTranscriptSegments(segments:CallSegment[]) {
  const ordered=[...segments].sort((a,b)=>(a.startMs??Number.MAX_SAFE_INTEGER)-(b.startMs??Number.MAX_SAFE_INTEGER));
  const sourcePositions=new Map<string,number[]>();
  for(let position=0;position<ordered.length;position++) {
    const sourceId=ordered[position].sourceId;
    if(!sourceId.startsWith("meetily:"))continue;
    const positions=sourcePositions.get(sourceId)??[];
    positions.push(position);sourcePositions.set(sourceId,positions);
  }
  for(const positions of sourcePositions.values()) {
    const group=positions.map(position=>ordered[position]);
    const sequences=group.map(segment=>segment.sourceTiming?.sequence_id);
    if(!group.some(segment=>segment.startMs===null)
      || !sequences.every(sequence=>typeof sequence==="number"&&Number.isSafeInteger(sequence)&&sequence>=0)
      || new Set(sequences).size!==sequences.length)continue;
    // Community's FIFO sequence is authoritative when a start time is absent.
    // Reorder the whole source group, then reinsert it at its original slots:
    // other imports keep their positions and no non-transitive comparator mixes
    // time and sequence comparisons. Missing timestamps remain missing.
    const bySequence=[...group].sort((a,b)=>(a.sourceTiming!.sequence_id as number)-(b.sourceTiming!.sequence_id as number));
    positions.forEach((position,index)=>{ordered[position]=bySequence[index];});
  }
  return ordered;
}

export function importCallTranscript(id:string,input:TranscriptImport):CallSession {
  const parsed = transcriptImportSchema.parse(input);
  const db = migrateColdCalls();
  const current = requireSession(id);
  const sourceId = parsed.sourceId || `import:${createHash("sha256").update(parsed.text).digest("hex").slice(0,24)}`;
  if (sourceId.startsWith("meetily:") || parsed.meetingId) {
    if (!current.meetily || parsed.meetingId !== current.meetily.meetingId || sourceId !== `meetily:${current.meetily.meetingId}`) throw new ColdCallError("La réunion Meetily doit être explicitement liée à cette session avant la synchronisation.",409,"MEETING_MISMATCH");
  }
  const fingerprint = transcriptFingerprint(parsed);
  const eventId = parsed.eventId || fingerprint;
  const previous = db.prepare("SELECT fingerprint FROM cold_call_transcript_events WHERE session_id=? AND source_id=? AND event_id=?").get(id,sourceId,eventId) as {fingerprint:string}|undefined;
  if (previous) {
    if(previous.fingerprint !== fingerprint) throw new ColdCallError("L’identifiant d’événement a déjà été utilisé avec un autre contenu.",409,"EVENT_CONFLICT");
    return current;
  }
  let parsedSegments:ReturnType<typeof parseCallTranscript>;
  try {parsedSegments=parseCallTranscript(parsed);}catch(error){throw new ColdCallError(error instanceof z.ZodError?"Les segments JSON de la transcription sont invalides.":error instanceof Error?error.message:"Transcription invalide.",422,"INVALID_TRANSCRIPT");}
  if (!parsedSegments.length || parsedSegments.length > 5000 || parsedSegments.some(s=>!s.text.trim() || (s.endMs!==null && s.startMs!==null && s.endMs<s.startMs))) throw new ColdCallError("Transcription vide, trop longue ou horodatages invalides.");
  if(new Set(parsedSegments.map(s=>s.externalId)).size!==parsedSegments.length) throw new ColdCallError("Identifiants de segments dupliqués dans cet import.");
  db.exec("BEGIN IMMEDIATE");
  try {
    const next = structuredClone(current);
    const existing = new Map((parsed.reconcile ? current.segments.filter(s=>s.sourceId!==sourceId) : current.segments).map(s=>[s.id,s]));
    for(const segment of parsedSegments) {
      const segmentId = `${sourceId}:${segment.externalId}`;
      const previousSegment=current.segments.find(s=>s.id===segmentId);
      existing.set(segmentId,{...segment,id:segmentId,sourceId,speakerRole:previousSegment?.speakerRoleConfirmed ? previousSegment.speakerRole : segment.speakerRole,speakerRoleConfirmed:previousSegment?.speakerRoleConfirmed ?? false,updatedAt:timestamp()});
    }
    next.segments = orderTranscriptSegments([...existing.values()]);
    if(next.segments.length>10000) throw new ColdCallError("La session dépasse la limite de 10 000 segments.");
    next.updatedAt = timestamp(); next.revision++;
    persist(next,current.revision);
    db.prepare("INSERT INTO cold_call_transcript_events(session_id,source_id,event_id,fingerprint) VALUES(?,?,?,?)").run(id,sourceId,eventId,fingerprint);
    db.exec("COMMIT");return next;
  } catch(error) {db.exec("ROLLBACK");throw error;}
}

/** Native activity, reminder, accepted contact updates and closure are one
 * transaction. A repeated submission returns the already closed session. */
export function closeCallSession(id:string,input:{expectedRevision:number;review:CallReview},actorRole:string):CallSession {
  const db = migrateColdCalls();
  const current = requireSession(id);
  if(current.status === "closed") return current;
  db.exec("BEGIN IMMEDIATE");
  try {
    checkRevision(current,input.expectedRevision);
    const latest=requireSession(id);
    if(latest.status === "closed") {db.exec("COMMIT");return latest;}
    checkRevision(latest,input.expectedRevision);
    const review = callReviewSchema.parse(input.review);
    if(review.outcome === "do_not_contact") { review.nextAction="";review.callbackAt=null; }
    if(review.callbackAt && !review.nextAction.trim()) throw new ColdCallError("Précisez l’action à effectuer lors du rappel.");
    const accepted = review.proposals.filter(p=>p.accepted);
    const phoneOptOut = accepted.find(p=>p.field==="phonePreference");
    if(phoneOptOut && review.callbackAt) throw new ColdCallError("Cette préférence exclut les appels : retirez le rappel téléphonique et indiquez le suivi autorisé.",422,"PHONE_OPT_OUT_CALLBACK");
    const contact=getProspect(current.prospectId)?.contacts.find(c=>c.id===current.contactId);
    if(!contact) throw new ColdCallError("Le contact rattaché à cet appel est indisponible.",409,"CONTACT_MISMATCH");
    if(new Set(accepted.map(p=>p.field)).size!==accepted.length) throw new ColdCallError("Une seule valeur par champ peut être validée à la fois.",422,"DUPLICATE_PROPOSAL_FIELD");
    for(const p of accepted) {
      if(!p.sourceSegmentIds.length || p.sourceSegmentIds.some(s=>!current.segments.some(segment=>segment.id===s))) throw new ColdCallError("Chaque fait accepté doit conserver un extrait de la transcription de cet appel.",422,"MISSING_PROPOSAL_EVIDENCE");
      const prior=current.review.proposals.find(prior=>prior.id===p.id);
      if(p.sourceSegmentIds.some(s=>{const text=p.sourceTexts?.[s] ?? prior?.sourceTexts?.[s];return text!==undefined && text!==current.segments.find(segment=>segment.id===s)?.text;})) throw new ColdCallError("La transcription source de ce fait a été corrigée. Revérifiez et enregistrez le compte rendu avant validation.",409,"PROPOSAL_SOURCE_CHANGED");
      if(p.sourceSegmentIds.some(s=>current.segments.find(segment=>segment.id===s)?.speakerRole!=="prospect")) throw new ColdCallError("Confirmez le locuteur prospect des extraits avant de valider ce fait. Les propos du commercial et les locuteurs inconnus restent à confirmer.",422,"PROPOSAL_SPEAKER_UNCONFIRMED");
      if(p.field==="phonePreference" && !p.sourceSegmentIds.some(s=>isExplicitCallPhoneOptOut(current.segments.find(segment=>segment.id===s)!.text))) throw new ColdCallError("L’extrait ne confirme pas une demande durable de ne plus être appelé.",422,"PHONE_PREFERENCE_UNCONFIRMED");
      if(p.field==="email" && !z.string().email().max(320).safeParse(p.value).success) throw new ColdCallError("Adresse e-mail proposée invalide.");
      if((p.field==="phone" && p.value.length>60) || (p.field==="verifiedTitle" && p.value.length>180)) throw new ColdCallError("Coordonnée ou fonction proposée trop longue.");
      if(p.field==="email" && db.prepare("SELECT 1 FROM prospect_factory_contacts WHERE prospect_id=? AND lower(email)=lower(?) AND id<>?").get(current.prospectId,p.value,current.contactId)) throw new ColdCallError("Cet e-mail appartient déjà à un autre contact du compte.",409,"DUPLICATE_CONTACT_EMAIL");
    }
    const evidenceLines = review.proposals.filter(p=>p.accepted).map(p=>`${p.field} : ${p.value} [${p.sourceSegmentIds.join(", ")}]`);
    const outcome = review.outcome==="do_not_contact" ? "not_interested" : review.outcome;
    const result = addProspectActivity(current.prospectId,{type:"call",detailType:"call",direction:"outbound",contactId:current.contactId,outcome,subject:"Appel · "+current.playbook.name,body:[review.summary,current.notes,review.learned && `Informations apprises : ${review.learned}`,review.toConfirm && `À confirmer : ${review.toConfirm}`,...evidenceLines].filter(Boolean).join("\n\n").slice(0,20000),nextActionLabel:review.nextAction||null,nextActionAt:review.callbackAt,statusAfter:review.outcome==="do_not_contact"?"disqualified":review.outcome==="interested"||review.outcome==="meeting_booked"?"in_conversation":undefined,actorRole,idempotencyKey:`cold-call:close:${id}`,metadata:{callSessionId:id,playbookId:current.playbook.id,playbookVersion:current.playbook.version,doNotContact:review.outcome==="do_not_contact",sourceSegmentIds:review.proposals.filter(p=>p.accepted).flatMap(p=>p.sourceSegmentIds)}},{withinTransaction:true});
    if(!result) throw new ColdCallError("Le compte CRM n’est plus disponible.",404,"PROSPECT_NOT_FOUND");
    const priorRevision = current.revision;
    // Only these three explicit, source-linked fields can alter the contact.
    for(const p of review.proposals.filter(p=>p.accepted)) {
      const column = p.field==="verifiedTitle"?"verified_title":p.field==="email"?"email":p.field==="phone"?"phone":null;
      if(column) {
        if(p.field==="email" && db.prepare("SELECT 1 FROM prospect_factory_contacts WHERE prospect_id=? AND lower(email)=lower(?) AND id<>?").get(current.prospectId,p.value,current.contactId)) throw new ColdCallError("Cet e-mail appartient déjà à un autre contact du compte.",409,"DUPLICATE_CONTACT_EMAIL");
        db.prepare(`UPDATE prospect_factory_contacts SET ${column}=?,updated_at=? WHERE id=? AND prospect_id=?`).run(p.value,timestamp(),current.contactId,current.prospectId);
      }
    }
    if(review.outcome==="do_not_contact") {
      db.prepare("INSERT OR IGNORE INTO cold_call_contact_blocks(contact_id,session_id,blocked_at,reason) VALUES(?,?,?,?)").run(current.contactId,id,timestamp(),"Demande explicite de ne plus être contacté");
      db.prepare("UPDATE prospect_factory_prospects SET disqualification_reason=? WHERE id=?").run("Ne plus contacter : demande explicite lors de l’appel "+id,current.prospectId);
    } else if(phoneOptOut) {
      // A phone-only preference blocks future calls without disqualifying the
      // account or suppressing an explicitly permitted written follow-up.
      db.prepare("INSERT OR IGNORE INTO cold_call_contact_blocks(contact_id,session_id,blocked_at,reason) VALUES(?,?,?,?)").run(current.contactId,id,timestamp(),"Ne plus appeler — autre canal autorisé : "+phoneOptOut.value.slice(0,1000));
    }
    current.status="closed";current.closedAt=timestamp();current.updatedAt=timestamp();current.activityId=result.activity.id;current.review=review;current.reviewEdited=true;current.revision++;
    persist(current,priorRevision);
    db.exec("COMMIT");return current;
  } catch(error) {db.exec("ROLLBACK");throw error;}
}

export function deleteCallSession(id:string) {
  const current=requireSession(id);
  // The native activity remains in the commercial audit trail, with no transcript copy.
  migrateColdCalls().prepare("DELETE FROM cold_call_sessions WHERE id=?").run(id);
  return {deleted:true,activityId:current.activityId};
}
export function purgeExpiredCallSessions(reference=timestamp()) {
  if(!Number.isFinite(new Date(reference).getTime()) || new Date(reference).getTime()>Date.now()) throw new ColdCallError("La date de purge doit être passée ou égale à maintenant.");
  return Number(migrateColdCalls().prepare("DELETE FROM cold_call_sessions WHERE retention_until < ?").run(reference).changes);
}
export function getCallRetentionStatus() {
  const row=migrateColdCalls().prepare("SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN retention_until < ? THEN 1 ELSE 0 END),0) AS expired FROM cold_call_sessions").get(timestamp()) as {total:number;expired:number};
  return {...row,retentionDays:180,purgeMode:"explicit_admin" as const};
}
