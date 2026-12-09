import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import { emailReviewDatabase, emailScheduleBlockers, EmailReviewError, findEmailDelivery, getEmailReviewCard } from "./prospect-email-review-db";
import { gmailConnectionStatus } from "./prospect-gmail";
import { checkCorrectionReservation, claimEmailSchedulesToReconcile, emailScheduleReconciliationProgress, findEmailSchedule, finishEmailScheduleReconciliation, markEmailSchedule, recordScheduledEmailReceipt, releaseEmailScheduleReconciliation, reserveEmailSchedule, type CorrectedAddressRetry, type EmailSchedule, type EmailReplyContext } from "./prospect-email-schedule-db";
import type { EmailScheduleReconciliation, GmailSchedulerStatus } from "./prospect-email-review-contract";

export const EMAIL_SCHEDULE_TIMEZONE="Europe/Paris" as const;
export const EMAIL_SCHEDULE_SENDER=process.env.GMAIL_SCHEDULER_SENDER_EMAIL?.trim().toLowerCase() || "prospection@example.com";
type SchedulerAction="health"|"schedule"|"status"|"cancel";
type RemoteSchedule={id:string;state:"scheduled"|"sending"|"sent"|"unknown"|"cancelled"|"failed"|"not_found";scheduledAt?:string;providerMessageId?:string;sentAt?:string;error?:string;replyToMessageId?:string;replyThreadId?:string};
type RemoteResponse={ok:boolean;email?:string;timeZone?:string;triggerInstalled?:boolean;quotaRemaining?:number;schedule?:RemoteSchedule;schedules?:RemoteSchedule[];error?:string;capabilities?:{threadReplies?:boolean;replyDraftAdoption?:boolean;archivedReceipts?:boolean};serviceRevision?:string;storedJobs?:number;archivedReceipts?:number;propertyBytes?:number};
function schedulerConfiguration() {
  const endpoint=process.env.GMAIL_SCHEDULER_WEBAPP_URL?.trim();
  const secret=process.env.GMAIL_SCHEDULER_SECRET?.trim();
  if(!endpoint || !secret || secret.length<32) return null;
  try {
    const url=new URL(endpoint);
    const allowedPath=/^\/(?:macros\/s|a\/macros\/caraaios\.com\/s)\/[A-Za-z0-9_-]+\/exec$/;
    const authority=/^https:\/\/script\.google\.com(?=\/)/i.exec(endpoint);
    if(url.protocol!=="https:" || url.hostname!=="script.google.com" || !authority || !allowedPath.test(endpoint.slice(authority[0].length)) || url.username || url.password || url.port || url.search || url.hash) return null;
    return {endpoint:url.toString(),secret};
  } catch {return null;}
}
function parisParts(date:Date) {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:EMAIL_SCHEDULE_TIMEZONE,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(date);
  return Object.fromEntries(parts.map(p=>[p.type,p.value]));
}
/** Calendar tomorrow at 08:00 in Paris, even over daylight saving transitions. */
export function nextParisMorning(now=new Date()): string {
  const today=parisParts(now);
  const tomorrow=new Date(Date.UTC(Number(today.year),Number(today.month)-1,Number(today.day)+1,8));
  let target=tomorrow.getTime();
  for(let i=0;i<3;i++) {
    const local=parisParts(new Date(target));
    const asUtc=Date.UTC(Number(local.year),Number(local.month)-1,Number(local.day),Number(local.hour),Number(local.minute),Number(local.second));
    target+=tomorrow.getTime()-asUtc;
  }
  return new Date(target).toISOString();
}
export function schedulerEnvelope(action:SchedulerAction,payload:Record<string,unknown>,secret:string,now=Date.now(),nonce:string=randomUUID()) {
  const version=1;
  const signature=createHmac("sha256",secret).update(JSON.stringify([version,action,nonce,now,payload])).digest("hex");
  return {version,action,nonce,timestamp:now,payload,signature};
}
async function schedulerRequest(action:SchedulerAction,payload:Record<string,unknown>,timeoutMs=20_000):Promise<RemoteResponse> {
  const config=schedulerConfiguration();
  if(!config) throw new EmailReviewError("La programmation Google n’est pas encore connectée. Aucun e-mail ne sera envoyé.","EMAIL_SCHEDULER_NOT_CONFIGURED",503);
  const response=await fetch(config.endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(schedulerEnvelope(action,payload,config.secret)),cache:"no-store",signal:AbortSignal.timeout(timeoutMs)});
  if(!response.ok) throw new EmailReviewError("Google n’a pas confirmé la programmation. Vérifiez son état avant de réessayer.","EMAIL_SCHEDULER_UNAVAILABLE",502);
  const result=await response.json() as RemoteResponse;
  if(!result || typeof result!=="object" || typeof result.ok!=="boolean") throw new EmailReviewError("La réponse du programmateur Google n’a pas pu être vérifiée.","EMAIL_SCHEDULER_INVALID_RESPONSE",502);
  return result;
}
const schedulerHealthChecks=new WeakMap<ReturnType<typeof emailReviewDatabase>,{
  key:string; expiresAt:number; value?:GmailSchedulerStatus; pending?:Promise<GmailSchedulerStatus>;
}>();
const SCHEDULER_HEALTH_TTL_MS=30_000;
function schedulerHealthKey(config:NonNullable<ReturnType<typeof schedulerConfiguration>>) {
  // A reconnect, changed signature or deployment must never reuse another session's health check.
  const mailbox=emailReviewDatabase().prepare("SELECT email,refresh_token_encrypted,signature_html,signature_text,signature_synced_at,granted_scopes FROM prospect_factory_gmail_connection WHERE id=1").get();
  return createHmac("sha256",config.secret).update(JSON.stringify([config.endpoint,mailbox,process.env.GMAIL_CLIENT_ID,process.env.GMAIL_CLIENT_SECRET,process.env.GMAIL_TOKEN_ENCRYPTION_KEY,process.env.ADMIN_SESSION_SECRET])).digest("hex");
}
function currentSchedulerHealthKey() {
  const config=schedulerConfiguration();
  return config ? schedulerHealthKey(config) : null;
}
async function fetchSchedulerHealth(status:GmailSchedulerStatus):Promise<GmailSchedulerStatus> {
  try {
    const result=await schedulerRequest("health",{senderEmail:EMAIL_SCHEDULE_SENDER},8_000);
    if(!result.ok || result.email?.toLowerCase()!==EMAIL_SCHEDULE_SENDER || result.timeZone!==EMAIL_SCHEDULE_TIMEZONE) return {...status,message:"Le programmateur Google ne correspond pas à votre boîte Caraaios ou au fuseau de Paris."};
    if(result.triggerInstalled!==true) return {...status,message:"Le déclencheur d’envoi Google doit être activé avant de programmer vos e-mails."};
    return {...status,connected:true,email:result.email,quotaRemaining:Number.isInteger(result.quotaRemaining) && result.quotaRemaining!>=0 ? result.quotaRemaining! : null,replySupported:result.capabilities?.threadReplies===true && result.capabilities?.replyDraftAdoption===true,maintenanceSupported:result.capabilities?.archivedReceipts===true,serviceRevision:result.serviceRevision,storedJobs:result.storedJobs,archivedReceipts:result.archivedReceipts,propertyBytes:result.propertyBytes,message:"Les validations sont conservées par Google et envoyées à la date confirmée, heure de Paris."};
  } catch {return {...status,message:"Le programmateur Google est momentanément inaccessible. Aucun envoi immédiat ne sera effectué."};}
}
export async function gmailSchedulerStatus():Promise<GmailSchedulerStatus> {
  const status:GmailSchedulerStatus={configured:Boolean(schedulerConfiguration()),connected:false,email:null,quotaRemaining:null,nextScheduledAt:nextParisMorning(),timezone:EMAIL_SCHEDULE_TIMEZONE,message:"La programmation Google doit être connectée avant de valider les cartes."};
  if(!status.configured) return status;
  const mailbox=gmailConnectionStatus();
  if(!mailbox.connected || mailbox.email?.toLowerCase()!==EMAIL_SCHEDULE_SENDER) return {...status,message:`Connectez la boîte ${EMAIL_SCHEDULE_SENDER} dans le CRM.`};
  if(mailbox.signature?.needsReconnect) return {...status,message:"Reconnectez Gmail pour récupérer votre signature avant la programmation."};
  const db=emailReviewDatabase();
  const key=currentSchedulerHealthKey()!;
  let cached=schedulerHealthChecks.get(db);
  if(!cached || cached.key!==key) {
    cached={key,expiresAt:0};
    schedulerHealthChecks.set(db,cached);
  }
  // Only successful checks are cached. Local mailbox guards above still run on every request.
  if(cached.value && cached.expiresAt>Date.now()) return {...cached.value,nextScheduledAt:status.nextScheduledAt};
  const pending=cached.pending ??= fetchSchedulerHealth(status);
  const result=await pending;
  if(cached.pending===pending) cached.pending=undefined;
  if(currentSchedulerHealthKey()!==key) return {...status,message:"La connexion Google a changé. Actualisez la file avant de continuer."};
  if(result.connected && schedulerHealthChecks.get(db)===cached) {
    cached.value=result;
    cached.expiresAt=Date.now()+SCHEDULER_HEALTH_TTL_MS;
  }
  return {...result,nextScheduledAt:nextParisMorning()};
}
function applyRemoteSchedule(local:EmailSchedule,result:RemoteResponse,action:SchedulerAction) {
  const remote=result.schedule;
  if(!result.ok || !remote || !["scheduled","sending","sent","unknown","cancelled","failed","not_found"].includes(remote.state) || remote.id!==local.id || (remote.scheduledAt && remote.scheduledAt!==local.payload.scheduledAt)) throw new EmailReviewError("La programmation doit être vérifiée dans Google. Aucun nouvel envoi n’a été lancé.","EMAIL_SCHEDULE_UNCERTAIN",502);
  if(remote.state==="sent") {
    if(typeof remote.providerMessageId!=="string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(remote.providerMessageId) || !remote.sentAt || !Number.isFinite(Date.parse(remote.sentAt))) throw new EmailReviewError("Google n’a pas fourni de confirmation d’envoi vérifiable.","EMAIL_SCHEDULE_UNCERTAIN",502);
    return recordScheduledEmailReceipt(markEmailSchedule(local.reviewKey,local.id,"sent","",{providerMessageId:remote.providerMessageId,sentAt:new Date(remote.sentAt).toISOString()}));
  }
  if(remote.state==="cancelled" || action==="cancel" && remote.state==="not_found") return markEmailSchedule(local.reviewKey,local.id,"cancelled");
  if(remote.state==="scheduled") {
    if(remote.scheduledAt!==local.payload.scheduledAt) throw new EmailReviewError("Google n’a pas confirmé la date d’envoi.","EMAIL_SCHEDULE_UNCERTAIN",502);
    if(local.payload.replyThreadId && (remote.replyThreadId!==local.payload.replyThreadId || remote.replyToMessageId!==local.payload.replyToMessageId)) throw new EmailReviewError("Google n’a pas confirmé le fil de réponse. Vérifiez la programmation.","EMAIL_SCHEDULE_UNCERTAIN",502);
    return markEmailSchedule(local.reviewKey,local.id,"scheduled");
  }
  if(remote.state==="failed") return markEmailSchedule(local.reviewKey,local.id,"schedule_failed",remote.error || "Google a rejeté cet envoi. Vérifiez la programmation avant de le remettre en validation.");
  return markEmailSchedule(local.reviewKey,local.id,"schedule_unknown",remote.error || (remote.state==="sending" ? "Google traite l’envoi. Vérifiez son état avant toute autre action." : "La programmation doit être vérifiée auprès de Google."));
}
/** Explicit campaign dates are separate from the swipe's displayed tomorrow-at-eight guard. */
export function explicitCampaignTime(deliveryAt:string,now=Date.now()):string {
  const due=Date.parse(deliveryAt);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(deliveryAt) || !Number.isFinite(due) || due<=now || due>now+60*24*60*60*1000)
    throw new EmailReviewError("Choisissez une date future dans les 60 prochains jours.","EMAIL_SCHEDULE_INVALID_TIME",422);
  return new Date(due).toISOString();
}
export async function scheduleReviewedEmail(key:string,expectedRevision:string,actorRole:EmailSchedule["actorRole"],displayedScheduledAt?:string,deliveryAt?:string,reply?:EmailReplyContext,correctedAddressRetry?:CorrectedAddressRetry) {
  if (correctedAddressRetry && (!deliveryAt || reply || displayedScheduledAt))
    throw new EmailReviewError("Choisissez un créneau ouvré explicite pour cette adresse corrigée.","EMAIL_CORRECTION_TIME_REQUIRED",422);
  if(reply && (!/^[A-Za-z0-9_-]{1,200}$/.test(reply.replyToMessageId) || !/^[A-Za-z0-9_-]{1,200}$/.test(reply.replyThreadId) || !/^[A-Za-z0-9_-]{1,200}$/.test(reply.gmailDraftId))) throw new EmailReviewError("Vérifiez les identifiants du message, du fil et du brouillon Gmail.","EMAIL_REPLY_INVALID",422);
  const existing=findEmailSchedule(key);
  if(existing && existing.state!=="cancelled") {
    checkCorrectionReservation(existing,correctedAddressRetry);
    if(reply && (existing.payload.replyToMessageId!==reply.replyToMessageId || existing.payload.replyThreadId!==reply.replyThreadId || existing.payload.gmailDraftId!==reply.gmailDraftId)) throw new EmailReviewError("Cette carte possède déjà une autre programmation. Utilisez un brouillon de relance distinct.","EMAIL_REPLY_CONFLICT",409);
    if(existing.state==="sent") recordScheduledEmailReceipt(existing);
    return {schedule:existing,alreadyScheduled:true,card:getEmailReviewCard(key)};
  }
  const card=getEmailReviewCard(key);
  if(card.revision!==expectedRevision) throw new EmailReviewError("Cet e-mail a changé. Actualisez la carte.","EMAIL_VERSION_CONFLICT");
  const blockers=emailScheduleBlockers(card,correctedAddressRetry?.originalDeliveryId);
  if(blockers.length) throw new EmailReviewError(blockers.join(". "),"EMAIL_INCOMPLETE",422);
  if(!["ready","failed"].includes(card.state)) throw new EmailReviewError("Remettez cet e-mail en validation avant de le programmer.","EMAIL_IN_REVIEW");
  if(deliveryAt && displayedScheduledAt) throw new EmailReviewError("Utilisez une seule date de programmation.","EMAIL_SCHEDULE_INVALID_TIME",422);
  if(deliveryAt) explicitCampaignTime(deliveryAt);
  if (correctedAddressRetry && deliveryAt) {
    const day=new Intl.DateTimeFormat("en",{timeZone:EMAIL_SCHEDULE_TIMEZONE,weekday:"short"}).format(new Date(deliveryAt));
    if (day==="Sat" || day==="Sun") throw new EmailReviewError("Choisissez un jour de semaine à Paris.","EMAIL_CORRECTION_TIME_REQUIRED",422);
  }
  if(displayedScheduledAt && displayedScheduledAt!==nextParisMorning()) throw new EmailReviewError("La date proposée a changé. Actualisez la file avant de programmer cet e-mail.","EMAIL_SCHEDULE_DATE_CHANGED");
  if(!schedulerConfiguration()) throw new EmailReviewError("La programmation Google n’est pas encore connectée. Aucun e-mail ne sera envoyé.","EMAIL_SCHEDULER_NOT_CONFIGURED",503);
  const healthKey=currentSchedulerHealthKey();
  // Apps Script owns the Gmail authorization used to create and dispatch drafts.
  // The CRM connection supplies the previously imported signature, not an access
  // token for this transport. Refreshing its unrelated OAuth grant here can block
  // a healthy, independently authorized scheduler.
  const mailbox=gmailConnectionStatus();
  if(!mailbox.connected || !mailbox.email) throw new EmailReviewError(`Connectez la boîte ${EMAIL_SCHEDULE_SENDER} dans le CRM.`,"GMAIL_NOT_CONNECTED",409);
  if(!mailbox.signature || mailbox.signature.needsReconnect) throw new EmailReviewError("Importez votre signature Gmail avant la programmation en reconnectant ce compte.","GMAIL_SIGNATURE_RECONNECT_REQUIRED",409);
  if(mailbox.email.toLowerCase()!==EMAIL_SCHEDULE_SENDER) throw new EmailReviewError(`La programmation doit utiliser ${EMAIL_SCHEDULE_SENDER}.`,"EMAIL_SCHEDULER_MAILBOX_MISMATCH",409);
  const health=await gmailSchedulerStatus();
  if(currentSchedulerHealthKey()!==healthKey) throw new EmailReviewError("La connexion Google a changé. Actualisez la file avant de continuer.","GMAIL_CONNECTION_CHANGED",409);
  if(!health.connected) throw new EmailReviewError(health.message,"EMAIL_SCHEDULER_NOT_CONNECTED",503);
  if(reply && !health.replySupported) throw new EmailReviewError("Le service Google doit confirmer la prise en charge des réponses avant de programmer cette relance.","EMAIL_REPLY_UNSUPPORTED",503);
  const scheduledAt=deliveryAt ? explicitCampaignTime(deliveryAt) : nextParisMorning();
  if(displayedScheduledAt && displayedScheduledAt!==scheduledAt) throw new EmailReviewError("La date proposée a changé. Actualisez la file avant de programmer cet e-mail.","EMAIL_SCHEDULE_DATE_CHANGED");
  const reserved=reserveEmailSchedule(key,expectedRevision,{email:mailbox.email,signature:mailbox.signature},scheduledAt,actorRole,reply,correctedAddressRetry);
  if(!reserved.reserved) return {schedule:reserved.schedule,alreadyScheduled:true,card:getEmailReviewCard(key)};
  let schedule:EmailSchedule;
  try {
    const payload = {...reserved.schedule.payload};
    delete payload.correctedAddressRetry;
    schedule=applyRemoteSchedule(reserved.schedule,await schedulerRequest("schedule",payload),"schedule");
  }
  catch(error) {
    schedulerHealthChecks.delete(emailReviewDatabase());
    markEmailSchedule(key,reserved.schedule.id,"schedule_unknown","Google n’a pas confirmé la prise en charge. Vérifiez la programmation avant toute nouvelle tentative.");
    throw error instanceof EmailReviewError ? error : new EmailReviewError("Google n’a pas confirmé la prise en charge. Vérifiez la programmation ; aucun nouvel envoi ne sera lancé automatiquement.","EMAIL_SCHEDULE_UNCERTAIN",502);
  }
  return {schedule,alreadyScheduled:false,card:getEmailReviewCard(key)};
}
export async function refreshEmailSchedule(key:string) {
  const local=findEmailSchedule(key);
  if(!local) throw new EmailReviewError("Cet e-mail n’a pas de programmation.","EMAIL_SCHEDULE_NOT_FOUND",404);
  if(local.state==="sent") return recordScheduledEmailReceipt(local);
  if(local.state==="cancelled") return local;
  return applyRemoteSchedule(local,await schedulerRequest("status",{id:local.id,reviewKey:local.reviewKey,senderEmail:local.payload.senderEmail}),"status");
}
export async function cancelEmailSchedule(key:string) {
  const local=findEmailSchedule(key);
  if(!local) throw new EmailReviewError("Cet e-mail n’a pas de programmation.","EMAIL_SCHEDULE_NOT_FOUND",404);
  if(local.state==="cancelled") return local;
  if(local.state==="sent") {recordScheduledEmailReceipt(local);throw new EmailReviewError("Google a déjà envoyé cet e-mail. L’annulation n’est plus possible.","EMAIL_ALREADY_SENT");}
  let schedule:EmailSchedule;
  try {schedule=applyRemoteSchedule(local,await schedulerRequest("cancel",{id:local.id,reviewKey:local.reviewKey,senderEmail:local.payload.senderEmail}),"cancel");}
  catch(error) {
    markEmailSchedule(key,local.id,"schedule_unknown","Google n’a pas confirmé l’annulation. L’envoi peut encore avoir lieu ; vérifiez son état.");
    throw error instanceof EmailReviewError ? error : new EmailReviewError("Google n’a pas confirmé l’annulation. Vérifiez l’état de cette programmation.","EMAIL_SCHEDULE_UNCERTAIN",502);
  }
  if(schedule.state!=="cancelled") throw new EmailReviewError(schedule.state==="sent" ? "Google a déjà envoyé cet e-mail. L’annulation n’est plus possible." : "Google n’a pas confirmé l’annulation. Vérifiez l’état de la programmation.",schedule.state==="sent" ? "EMAIL_ALREADY_SENT" : "EMAIL_SCHEDULE_UNCERTAIN");
  return schedule;
}
function reconciliationSnapshot(schedule:EmailSchedule) {
  const current=findEmailSchedule(schedule.reviewKey);
  const delivery=findEmailDelivery(schedule.reviewKey);
  return JSON.stringify([current?.id,current?.state,current?.error,current?.providerMessageId,current?.sentAt,delivery?.state,delivery?.activityId]);
}
const runningReconciliations=new WeakMap<ReturnType<typeof emailReviewDatabase>,Promise<EmailScheduleReconciliation>>();
async function reconcileEmailScheduleBatch():Promise<EmailScheduleReconciliation> {
  const deadline=Date.now()+10_000;
  const configured=Boolean(schedulerConfiguration());
  const candidates=claimEmailSchedulesToReconcile(200);
  const before=new Map(candidates.map(schedule=>[schedule.id,reconciliationSnapshot(schedule)]));
  const remoteCandidates=candidates.filter(schedule=>schedule.state!=="sent");
  const remoteById=new Map<string,RemoteSchedule>();
  if(configured && remoteCandidates.length) {
    try {
      const response=await schedulerRequest("status",{ids:remoteCandidates.map(schedule=>schedule.id),senderEmail:EMAIL_SCHEDULE_SENDER},8_000);
      if(!response.ok || !Array.isArray(response.schedules) || response.schedules.length>200) throw new Error("Invalid scheduler batch");
      const expected=new Set(remoteCandidates.map(schedule=>schedule.id));
      const duplicates=new Set<string>();
      for(const remote of response.schedules) {
        if(!remote || typeof remote.id!=="string" || !expected.has(remote.id)) continue;
        if(remoteById.has(remote.id)) duplicates.add(remote.id);
        remoteById.set(remote.id,remote);
      }
      for(const id of duplicates) remoteById.delete(id);
    } catch { /* Leases and backoff preserve progress without retrying a send. */ }
  }
  let changed=0;
  for(const schedule of candidates) {
    if(Date.now()>=deadline) {releaseEmailScheduleReconciliation(schedule);continue;}
    let success=false;
    try {
      if(schedule.state==="sent") recordScheduledEmailReceipt(schedule);
      else {
        const remote=remoteById.get(schedule.id);
        if(!remote) throw new Error("Missing scheduler receipt");
        applyRemoteSchedule(schedule,{ok:true,schedule:remote},"status");
      }
      const current=findEmailSchedule(schedule.reviewKey);
      success=current?.state!=="sent" || Boolean(findEmailDelivery(schedule.reviewKey)?.activityId);
    } catch { /* A stored sent receipt remains repairable; never invoke Gmail send. */ }
    finally {
      finishEmailScheduleReconciliation(schedule,success);
      if(before.get(schedule.id)!==reconciliationSnapshot(schedule)) changed++;
    }
  }
  return {changed,...emailScheduleReconciliationProgress()};
}
/** Status checks only: a refresh cannot submit, retry or send an email. */
export function reconcileEmailSchedules():Promise<EmailScheduleReconciliation> {
  const db=emailReviewDatabase();
  const running=runningReconciliations.get(db);
  if(running) return running;
  const work=reconcileEmailScheduleBatch().finally(()=>{if(runningReconciliations.get(db)===work) runningReconciliations.delete(db);});
  runningReconciliations.set(db,work);
  return work;
}
