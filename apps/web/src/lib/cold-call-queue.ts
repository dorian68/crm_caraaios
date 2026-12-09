import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ColdCallError, createCallSession, getCallSession, migrateColdCalls } from "./cold-call-db";
import { getProspect } from "./prospect-factory-crm-db";
import type { CallQueueEntry, CallQueuePhone, CallQueueResult, CallQueueState, CallQueueStatus } from "./cold-call-queue-contract";

const queuePhoneSchema=z.object({number:z.string().regex(/^\+[1-9]\d{6,14}$/),extension:z.string().regex(/^\d{1,8}$/).optional(),label:z.string().trim().min(1).max(80)}).strict();
export const callQueueAddSchema = z.object({ prospectId: z.string().uuid(), contactId: z.string().uuid(), requestId: z.string().min(1).max(200), priority: z.enum(["high", "normal", "low"]).optional(), phoneNumbers:z.array(queuePhoneSchema).max(10).optional() }).strict();
export const callQueueActionSchema = z.object({ expectedRevision: z.number().int().positive(), action: z.enum(["move_up", "move_down", "skip", "restore", "launch", "prioritize"]), playbookId: z.string().min(1).max(100).optional() }).strict();
type QueueAdd = z.infer<typeof callQueueAddSchema>;
type QueueAction = z.infer<typeof callQueueActionSchema>;
type QueueRow = { id:string;prospect_id:string;contact_id:string;priority:"high"|"normal"|"low";position:number;status:CallQueueStatus;session_id:string|null;revision:number;created_at:string;updated_at:string;company_name:string;contact_name:string;verified_title:string|null;input_title:string|null;phone:string|null;phone_numbers_json?:string;email:string|null;blocked:number };

/** Additive migration in the same private CRM database; no mirrored contacts. */
export function migrateCallQueue() {
  const db=migrateColdCalls();
  db.exec(`
    CREATE TABLE IF NOT EXISTS cold_call_queue (
      id TEXT PRIMARY KEY,
      prospect_id TEXT NOT NULL REFERENCES prospect_factory_prospects(id) ON DELETE CASCADE,
      contact_id TEXT NOT NULL REFERENCES prospect_factory_contacts(id) ON DELETE CASCADE,
      priority TEXT NOT NULL CHECK(priority IN ('high','normal','low')),
      position INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('waiting','in_progress','done','skipped')),
      session_id TEXT REFERENCES cold_call_sessions(id) ON DELETE SET NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS cold_call_queue_active_contact ON cold_call_queue(prospect_id,contact_id) WHERE status IN ('waiting','in_progress');
    CREATE UNIQUE INDEX IF NOT EXISTS cold_call_queue_single_in_progress ON cold_call_queue((1)) WHERE status='in_progress';
    CREATE INDEX IF NOT EXISTS cold_call_queue_order ON cold_call_queue(status,position);
    CREATE TABLE IF NOT EXISTS cold_call_queue_requests (
      request_id TEXT PRIMARY KEY,
      entry_id TEXT NOT NULL REFERENCES cold_call_queue(id) ON DELETE CASCADE,
      fingerprint TEXT NOT NULL
    );
  `);
  if(!(db.prepare("PRAGMA table_info(cold_call_queue)").all() as {name:string}[]).some(column=>column.name==="phone_numbers_json")){
    db.exec("ALTER TABLE cold_call_queue ADD COLUMN phone_numbers_json TEXT NOT NULL DEFAULT '[]'");
  }
  return db;
}

function queuePhones(serialized?:string):CallQueuePhone[]{
  try{return z.array(queuePhoneSchema).max(10).parse(JSON.parse(serialized||"[]"));}catch{return [];}
}
function mergedPhones(current:CallQueuePhone[],incoming:CallQueuePhone[]):CallQueuePhone[]{
  const unique=new Map(current.map(phone=>[`${phone.number}:${phone.extension||""}`,phone]));
  for(const phone of incoming){const key=`${phone.number}:${phone.extension||""}`;if(!unique.has(key))unique.set(key,phone);}
  return z.array(queuePhoneSchema).max(10).parse([...unique.values()]);
}

function now(){return new Date().toISOString();}
/** Completion follows the linked session; a deleted unfinished session can be
 * prepared again. No transcript or notes are copied into the queue. */
function reconcileQueue() {
  const db=migrateCallQueue();
  db.prepare(`UPDATE cold_call_queue SET status='done',revision=revision+1,updated_at=?
    WHERE status IN ('waiting','in_progress') AND session_id IN
    (SELECT id FROM cold_call_sessions WHERE json_extract(payload,'$.status')='closed')`).run(now());
  db.prepare("UPDATE cold_call_queue SET status='waiting',revision=revision+1,updated_at=? WHERE status='in_progress' AND session_id IS NULL").run(now());
  return db;
}
const entrySelect=`SELECT q.*,p.company_name,c.name AS contact_name,c.verified_title,c.input_title,c.phone,c.email,
  CASE WHEN b.contact_id IS NULL THEN 0 ELSE 1 END AS blocked
  FROM cold_call_queue q JOIN prospect_factory_prospects p ON p.id=q.prospect_id
  JOIN prospect_factory_contacts c ON c.id=q.contact_id AND c.prospect_id=q.prospect_id
  LEFT JOIN cold_call_contact_blocks b ON b.contact_id=q.contact_id`;
function entry(row:QueueRow):CallQueueEntry {
  return {id:row.id,prospectId:row.prospect_id,contactId:row.contact_id,companyName:row.company_name,contactName:row.contact_name,title:row.verified_title||row.input_title,phone:row.phone,phoneNumbers:queuePhones(row.phone_numbers_json),email:row.email,priority:row.priority,position:row.position,status:row.status,sessionId:row.session_id,revision:row.revision,blocked:Boolean(row.blocked),createdAt:row.created_at,updatedAt:row.updated_at};
}
function getEntry(id:string):CallQueueEntry {
  const row=migrateCallQueue().prepare(entrySelect+" WHERE q.id=?").get(id) as QueueRow|undefined;
  if(!row)throw new ColdCallError("Élément de la file d’appels introuvable.",404,"QUEUE_ENTRY_NOT_FOUND");
  return entry(row);
}
export function listCallQueue():CallQueueState {
  const db=reconcileQueue();
  const rows=db.prepare(entrySelect+` WHERE q.status IN ('waiting','in_progress') OR q.id IN
    (SELECT id FROM cold_call_queue WHERE status IN ('done','skipped') ORDER BY updated_at DESC LIMIT 300)
    ORDER BY CASE q.status WHEN 'in_progress' THEN 0 WHEN 'waiting' THEN 1 ELSE 2 END,q.position,q.created_at,q.id`).all() as QueueRow[];
  const counts:CallQueueState["counts"]={waiting:0,in_progress:0,done:0,skipped:0};
  for(const row of db.prepare("SELECT status,COUNT(*) AS count FROM cold_call_queue GROUP BY status").all() as {status:CallQueueStatus;count:number}[])counts[row.status]=row.count;
  return {entries:rows.map(entry),counts};
}
function assertEligible(prospectId:string,contactId:string) {
  const prospect=getProspect(prospectId);
  if(!prospect)throw new ColdCallError("Compte CRM introuvable.",404,"PROSPECT_NOT_FOUND");
  if(!prospect.contacts.some(c=>c.id===contactId))throw new ColdCallError("Ce contact n’appartient pas au compte sélectionné.",422,"CONTACT_MISMATCH");
  if(migrateCallQueue().prepare("SELECT 1 FROM cold_call_contact_blocks WHERE contact_id=?").get(contactId))throw new ColdCallError("Ce contact a demandé à ne plus être appelé. Il ne peut pas être ajouté ou lancé dans la file.",409,"DO_NOT_CONTACT");
  return prospect;
}
function rank(priority:"high"|"normal"|"low"){return priority==="high"?0:priority==="normal"?1:2;}
export function enqueueCall(raw:QueueAdd):CallQueueResult {
  const input=callQueueAddSchema.parse(raw);
  const db=reconcileQueue();
  const identity:unknown[]=[input.prospectId,input.contactId,input.priority??null];
  if(input.phoneNumbers!==undefined)identity.push(input.phoneNumbers);
  const fingerprint=createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  db.exec("BEGIN IMMEDIATE");
  let id:string;
  try {
    const receipt=db.prepare("SELECT entry_id,fingerprint FROM cold_call_queue_requests WHERE request_id=?").get(input.requestId) as {entry_id:string;fingerprint:string}|undefined;
    if(receipt){
      if(receipt.fingerprint!==fingerprint)throw new ColdCallError("Cette clé d’ajout à la file a déjà été utilisée pour un autre contact.",409,"QUEUE_IDEMPOTENCY_CONFLICT");
      id=receipt.entry_id;
    }else{
      const prospect=assertEligible(input.prospectId,input.contactId);
      const existing=db.prepare("SELECT id FROM cold_call_queue WHERE prospect_id=? AND contact_id=? AND status IN ('waiting','in_progress')").get(input.prospectId,input.contactId) as {id:string}|undefined;
      if(existing){
        id=existing.id;
        if(input.phoneNumbers?.length){
          const previous=db.prepare("SELECT phone_numbers_json FROM cold_call_queue WHERE id=?").get(id) as {phone_numbers_json:string};
          const combined=JSON.stringify(mergedPhones(queuePhones(previous.phone_numbers_json),input.phoneNumbers));
          if(combined!==previous.phone_numbers_json)db.prepare("UPDATE cold_call_queue SET phone_numbers_json=?,revision=revision+1,updated_at=? WHERE id=?").run(combined,now(),id);
        }
      }
      else{
        const activeCount=db.prepare("SELECT COUNT(*) AS count FROM cold_call_queue WHERE status IN ('waiting','in_progress')").get() as {count:number};
        if(activeCount.count>=1000)throw new ColdCallError("La file contient déjà 1 000 contacts actifs. Terminez ou passez des appels avant d’en ajouter.",422,"QUEUE_CAPACITY");
        const priority=input.priority??prospect.qualification.priority;
        const waiting=db.prepare("SELECT position,priority FROM cold_call_queue WHERE status='waiting' ORDER BY position,id").all() as {position:number;priority:QueueAdd["priority"]}[];
        const lower=waiting.find(row=>rank(row.priority!)>rank(priority));
        const maximum=db.prepare("SELECT COALESCE(MAX(position),0) AS position FROM cold_call_queue").get() as {position:number};
        const position=lower?.position??maximum.position+1;
        if(lower)db.prepare("UPDATE cold_call_queue SET position=position+1,revision=revision+1,updated_at=? WHERE position>=?").run(now(),position);
        id=randomUUID();const createdAt=now();
        db.prepare("INSERT INTO cold_call_queue(id,prospect_id,contact_id,priority,position,status,revision,created_at,updated_at,phone_numbers_json) VALUES(?,?,?,?,?,'waiting',1,?,?,?)").run(id,input.prospectId,input.contactId,priority,position,createdAt,createdAt,JSON.stringify(mergedPhones([],input.phoneNumbers??[])));
      }
      db.prepare("INSERT INTO cold_call_queue_requests(request_id,entry_id,fingerprint) VALUES(?,?,?)").run(input.requestId,id,fingerprint);
    }
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
  return {entry:getEntry(id),...listCallQueue()};
}

function launchEntry(id:string,playbookId?:string) {
  const db=migrateCallQueue();
  const current=getEntry(id);
  assertEligible(current.prospectId,current.contactId);
  if(current.status==="done"||current.status==="skipped")throw new ColdCallError("Remettez ce contact dans la file avant de préparer son appel.",409,"QUEUE_NOT_WAITING");
  const other=db.prepare("SELECT id FROM cold_call_queue WHERE status='in_progress' AND id<>?").get(id);
  if(other)throw new ColdCallError("Un appel de la file est déjà ouvert. Reprenez-le, clôturez-le ou passez-le avant de préparer le suivant.",409,"QUEUE_ALREADY_IN_PROGRESS");
  const existing=current.sessionId?getCallSession(current.sessionId):null;
  const session=existing??createCallSession({prospectId:current.prospectId,contactId:current.contactId,requestId:`queue:${current.id}`,...(playbookId?{playbookId}:{})});
  if(session.prospectId!==current.prospectId||session.contactId!==current.contactId)throw new ColdCallError("La session ne correspond pas au contact de la file.",409,"QUEUE_SESSION_MISMATCH");
  if(current.status!=="in_progress"||current.sessionId!==session.id)db.prepare("UPDATE cold_call_queue SET status='in_progress',session_id=?,revision=revision+1,updated_at=? WHERE id=?").run(session.id,now(),id);
  return session;
}

export function updateCallQueue(id:string,raw:QueueAction):CallQueueResult {
  z.string().uuid().parse(id);
  const input=callQueueActionSchema.parse(raw);
  const db=reconcileQueue();
  db.exec("BEGIN IMMEDIATE");
  let session:CallQueueResult["session"];
  try{
    const current=getEntry(id);
    // A retried open is harmless even if the first request already claimed it.
    if(!(input.action==="launch"&&current.status==="in_progress")&&current.revision!==input.expectedRevision)throw new ColdCallError("La file a changé. Rechargez-la avant de réessayer.",409,"QUEUE_REVISION_CONFLICT");
    if(input.action==="launch")session=launchEntry(id,input.playbookId);
    else if(input.action==="skip"){
      if(current.status==="done")throw new ColdCallError("Un appel terminé reste dans l’historique.",409,"QUEUE_ALREADY_DONE");
      if(current.status!=="skipped")db.prepare("UPDATE cold_call_queue SET status='skipped',revision=revision+1,updated_at=? WHERE id=?").run(now(),id);
    }else if(input.action==="restore"){
      assertEligible(current.prospectId,current.contactId);
      if(current.status!=="skipped")throw new ColdCallError("Seul un contact passé peut être remis dans cette file. Ajoutez à nouveau un appel terminé.",409,"QUEUE_NOT_SKIPPED");
      if(current.sessionId&&getCallSession(current.sessionId)?.status==="closed")throw new ColdCallError("La session de cet appel est déjà clôturée. Ajoutez ce contact à nouveau pour préparer un nouvel appel.",409,"QUEUE_ALREADY_DONE");
      if(db.prepare("SELECT 1 FROM cold_call_queue WHERE prospect_id=? AND contact_id=? AND status IN ('waiting','in_progress') AND id<>?").get(current.prospectId,current.contactId,id))throw new ColdCallError("Ce contact est déjà présent dans la file active.",409,"QUEUE_DUPLICATE_CONTACT");
      db.prepare("UPDATE cold_call_queue SET status='waiting',revision=revision+1,updated_at=? WHERE id=?").run(now(),id);
    }else{
      if(current.status!=="waiting")throw new ColdCallError("Seuls les contacts en attente peuvent être réordonnés.",409,"QUEUE_NOT_WAITING");
      if(input.action==="prioritize"){
        const first=db.prepare("SELECT MIN(position) AS position FROM cold_call_queue WHERE status='waiting'").get() as {position:number};
        db.prepare("UPDATE cold_call_queue SET priority='high',position=?,revision=revision+1,updated_at=? WHERE id=?").run(first.position-1,now(),id);
      }else{
        const direction=input.action==="move_up"?"<":">";
        const sort=input.action==="move_up"?"DESC":"ASC";
        const neighbor=db.prepare(`SELECT id,position FROM cold_call_queue WHERE status='waiting' AND position ${direction} ? ORDER BY position ${sort},id LIMIT 1`).get(current.position) as {id:string;position:number}|undefined;
        if(neighbor){
          db.prepare("UPDATE cold_call_queue SET position=?,revision=revision+1,updated_at=? WHERE id=?").run(neighbor.position,now(),id);
          db.prepare("UPDATE cold_call_queue SET position=?,revision=revision+1,updated_at=? WHERE id=?").run(current.position,now(),neighbor.id);
        }
      }
    }
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
  return {entry:getEntry(id),...(session?{session}:{}),...listCallQueue()};
}

export function launchNextCall(playbookId?:string):CallQueueResult {
  if(playbookId!==undefined)z.string().min(1).max(100).parse(playbookId);
  const db=reconcileQueue();
  db.exec("BEGIN IMMEDIATE");
  let id:string;let session:NonNullable<CallQueueResult["session"]>;
  try{
    const active=db.prepare("SELECT id FROM cold_call_queue WHERE status='in_progress'").get() as {id:string}|undefined;
    const next=active??db.prepare(`SELECT q.id FROM cold_call_queue q LEFT JOIN cold_call_contact_blocks b ON b.contact_id=q.contact_id
      WHERE q.status='waiting' AND b.contact_id IS NULL ORDER BY q.position,q.created_at,q.id LIMIT 1`).get() as {id:string}|undefined;
    if(!next)throw new ColdCallError("Aucun contact appelable n’est en attente dans la file.",404,"QUEUE_EMPTY");
    id=next.id;session=launchEntry(id,playbookId);
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
  return {entry:getEntry(id),session,...listCallQueue()};
}
