import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./Code.gs', import.meta.url), 'utf8');
const sender = 'prospection@example.com';
const secret = 'local-unit-test-secret-that-never-sends-email';

function harness() {
  let now = Date.parse('2026-10-19T12:00:00.000Z');
  let actualSender = sender;
  let quota = 1500;
  let sendingError = false;
  const props = new Map([['GMAIL_SCHEDULER_SECRET', secret], ['SCHEDULER_SENDER_EMAIL', sender]]);
  const drafts = new Map();
  const triggers = [];
  const sent = [];
  const messages = new Map();
  let locked = false;
  let draftNumber = 0;
  const properties = {
    getProperty: key => props.get(key) ?? null,
    getProperties: () => Object.fromEntries(props),
    setProperty: (key, value) => { props.set(key, value); return properties; },
    deleteProperty: key => { props.delete(key); return properties; },
  };
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const context = vm.createContext({
    Date: FakeDate,
    PropertiesService: {getScriptProperties: () => properties},
    Session: {getEffectiveUser: () => ({getEmail: () => actualSender})},
    Utilities: {
      Charset: {UTF_8: 'UTF-8'}, DigestAlgorithm: {SHA_256: 'SHA-256'},
      computeDigest: (_algorithm, value) => [...createHash('sha256').update(typeof value === 'string' ? value : Buffer.from(value)).digest()],
      computeHmacSha256Signature: (input, key) => [...createHmac('sha256', key).update(input).digest()],
      newBlob: value => ({getBytes: () => [...Buffer.from(value)]}),
      formatDate: (date,timeZone,pattern) => {
        assert.equal(pattern,'yyyy-MM-dd HH:mm');
        const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
        return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
      },
    },
    LockService: {getScriptLock: () => ({
      tryLock: () => { if (locked) return false; locked = true; return true; },
      waitLock: () => { assert.equal(locked, false); locked = true; },
      hasLock: () => locked,
      releaseLock: () => { locked = false; },
    })},
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: trigger => triggers.splice(triggers.indexOf(trigger), 1),
      newTrigger: handler => ({timeBased: () => ({everyMinutes: minutes => ({create: () => {
        assert.equal(minutes, 1); const trigger = {getHandlerFunction: () => handler}; triggers.push(trigger); return trigger;
      }})})}),
    },
    GmailApp: {
      getAliases: () => [],
      createDraft: (to, subject, plain, options) => {
        const id = 'draft-' + (++draftNumber);
        const content = {from: sender, replyTo: options.replyTo, to, cc: '', bcc: '', subject, plain, html: options.htmlBody || plain, attachments: []};
        const message = {
          getFrom: () => content.from, getReplyTo: () => content.replyTo,
          getTo: () => content.to, getCc: () => content.cc, getBcc: () => content.bcc,
          getSubject: () => content.subject, getPlainBody: () => content.plain,
          getBody: () => content.html, getAttachments: () => content.attachments,
          getHeader: name => content.headers?.[name] || '',
          getRawContent: () => Object.entries(content.headers||{}).map(([k,v])=>k+': '+v).join('\r\n')+'\r\n\r\n'+content.plain,
          getThread: () => ({getId: () => content.threadId || 'new-thread'}),
        };
        const draft = {
          content, getId: () => id, getMessage: () => message,
          update: (to,subject,plain,options) => {Object.assign(content,{to,subject,plain,cc:options.cc||'',bcc:options.bcc||'',html:options.htmlBody||plain});return draft;},
          deleteDraft: () => drafts.delete(id),
          send: () => {
            if (sendingError) throw new Error('lost acknowledgement');
            assert(drafts.has(id)); drafts.delete(id); sent.push({...content}); quota--;
            return {getId: () => 'sent-' + sent.length, getDate: () => new FakeDate()};
          },
        };
        drafts.set(id, draft); return draft;
      },
      getDraft: id => { if (!drafts.has(id)) throw new Error('draft missing'); return drafts.get(id); },
      getMessageById: id => { if (!messages.has(id)) throw new Error('message missing'); return messages.get(id); },
    },
    MailApp: {getRemainingDailyQuota: () => quota},
    ContentService: {MimeType: {JSON: 'application/json'}, createTextOutput: value => ({
      setMimeType: () => value,
    })},
  });
  vm.runInContext(source, context);
  const envelope = (action, payload = {}, overrides = {}) => {
    const request = {version: 1, action, nonce: randomUUID(), timestamp: now, payload, ...overrides};
    request.signature = createHmac('sha256', secret).update(JSON.stringify([request.version, action, request.nonce, request.timestamp, payload])).digest('hex');
    return request;
  };
  const callEnvelope = request => JSON.parse(context.doPost({postData: {contents: JSON.stringify(request)}}));
  return {
    context, props, drafts, sent, triggers, messages, envelope, callEnvelope,
    call: (action, payload, overrides) => callEnvelope(envelope(action, payload, overrides)),
    payload: (id = 'job-1') => ({id, reviewKey: 'source:' + id, senderEmail: sender, recipientEmail: 'prospect@example.org',
      subject: 'Votre reporting', body: 'Bonjour Anne,\n\nUn exemple de texte.',
      signatureHtml: '<b>Dorian</b>', signatureText: 'Dorian',
      scheduledAt: new Date(now + 3600000).toISOString(), timezone: 'Europe/Paris'}),
    advance: ms => { now += ms; }, setNow: value => { now = Date.parse(value); }, setQuota: value => { quota = value; },
    setSender: value => { actualSender = value; }, setSendError: value => { sendingError = value; },
  };
}

test('signed health verifies the exact executing account and setup does not send', () => {
  const h = harness();
  assert.equal(h.call('health').triggerInstalled, false);
  assert.equal(h.context.setupCaraaiosScheduler().triggerInstalled, true);
  h.context.setupCaraaiosScheduler();
  assert.equal(h.triggers.length, 1); assert.equal(h.sent.length, 0); assert.equal(h.drafts.size, 0);
  h.setSender('other@example.org');
  assert.equal(h.call('health').error.code, 'SENDER_MISMATCH');
});

test('archiving needs a verified sent receipt and backup digest, retaining status and anti-duplicates', () => {
  const h=harness();h.context.setupCaraaiosScheduler();const payload=h.payload();
  h.call('schedule',payload);
  assert.equal(h.call('export',{ids:[payload.id]}).error.code,'RECEIPT_NOT_ARCHIVABLE');
  assert.equal(h.call('archive',{receipts:[{id:payload.id,sourceHash:'x'}]}).error.code,'BACKUP_REQUIRED');
  h.advance(3600000);h.context.dispatchCaraaiosScheduledEmails();
  const exported=h.call('export',{ids:[payload.id]}).receipts[0];
  const backupHash=createHash('sha256').update(JSON.stringify(exported)).digest('hex');
  assert.equal(h.call('archive',{backupHash,receipts:[{id:payload.id,sourceHash:'0'.repeat(64)}]}).error.code,'RECEIPT_CHANGED');
  const archivePayload={backupHash,receipts:[{id:payload.id,sourceHash:exported.sourceHash}]};
  assert.equal(h.call('archive',archivePayload).ok,true);
  assert.equal(h.props.has('CARAAIOS_JOB_'+payload.id),false);
  assert.equal(h.call('status',{id:payload.id}).schedule.providerMessageId,'sent-1');
  assert.equal(h.call('archive',archivePayload).ok,true);
  assert.equal(h.call('schedule',payload).schedule.state,'sent');
  assert.equal(h.call('schedule',{...h.payload('new-job'),reviewKey:payload.reviewKey}).error.code,'CARD_ALREADY_SCHEDULED');
  assert.equal(h.sent.length,1);assert.equal(h.drafts.size,0);
  assert.equal(h.call('health').archivedReceipts,1);
});

test('archive rejects an entire mixed batch before removing any receipt', () => {
  const h=harness();h.context.setupCaraaiosScheduler();h.call('schedule',h.payload());h.advance(3600000);h.context.dispatchCaraaiosScheduledEmails();
  h.call('schedule',h.payload('pending'));
  const e=h.call('export',{ids:['job-1']}).receipts[0];
  const r=h.call('archive',{backupHash:'a'.repeat(64),receipts:[{id:'job-1',sourceHash:e.sourceHash},{id:'pending',sourceHash:'a'.repeat(64)}]});
  assert.equal(r.error.code,'RECEIPT_NOT_ARCHIVABLE');assert(h.props.has('CARAAIOS_JOB_job-1'));assert(h.props.has('CARAAIOS_JOB_pending'));
});

function existingReply(h) {
  h.messages.set('reference',{getRawContent:()=> 'Message-ID: <original@example.org>\r\n\r\nFirst email',getThread:()=>({getId:()=> 'original-thread'}),getFrom:()=>sender,getTo:()=> 'prospect@example.org',getCc:()=>''});
  const p={...h.payload(),replyToMessageId:'reference',replyThreadId:'original-thread'};
  const d=h.context.GmailApp.createDraft(p.recipientEmail,p.subject,h.context.emailTextWithSignature_(p.body,p.signatureText),{replyTo:sender,htmlBody:h.context.emailHtmlWithSignature_(p.body,p.signatureHtml,p.signatureText)});
  d.content.threadId=p.replyThreadId;d.content.headers={'In-Reply-To':'<original@example.org>'};p.gmailDraftId=d.getId();
  return {p,d};
}

test('adopts a verified reply in the requested thread and cannot send early', () => {
  const h=harness();h.context.setupCaraaiosScheduler();
  let {p}=existingReply(h);
  const probe=h.call('replyprobe',p);assert.equal(probe.temporaryDraftDeleted,true);assert.equal(probe.scheduled,false);assert.equal(probe.sent,false);assert.equal(h.drafts.size,0);assert.equal(h.call('status',{id:p.id}).schedule.state,'not_found');
  ({p}=existingReply(h));
  assert.equal(h.call('schedule',p).schedule.state,'scheduled');assert.equal(h.sent.length,0);
  h.advance(3600000);h.context.dispatchCaraaiosScheduledEmails();assert.equal(h.sent.length,1);assert.equal(h.sent[0].threadId,'original-thread');
});

test('reply adoption fails closed for mismatched participants, thread, content or signature and preserves the draft', () => {
  for(const mode of ['recipient','thread','plain','html']){
    const h=harness();h.context.setupCaraaiosScheduler();
    const {p,d}=existingReply(h);
    if(mode==='recipient')d.content.to='another@example.org';
    if(mode==='thread')d.content.threadId='other-thread';
    if(mode==='plain'||mode==='html')d.content[mode]='Altered content';
    assert.equal(h.call('schedule',p).error.code,mode==='plain'||mode==='html'?'REPLY_CONTENT_MISMATCH':'REPLY_CONTEXT_MISMATCH');
    assert.equal(h.drafts.size,1);assert.equal(h.sent.length,0);assert.equal(h.call('status',{id:p.id}).schedule.state,'not_found');
  }
});

test('requires all reference and draft IDs and never creates a reply-all draft',()=>{
  const h=harness();h.context.setupCaraaiosScheduler();
  const p={...h.payload(),replyToMessageId:'reference',replyThreadId:'original-thread'};
  assert.equal(h.call('schedule',p).error.code,'REPLY_DRAFT_REQUIRED');
  assert.equal(h.call('schedule',{...h.payload(),gmailDraftId:'orphan'}).error.code,'INVALID_REPLY_CONTEXT');
  assert.equal(h.sent.length,0);assert.equal(h.drafts.size,0);
});

test('missing RFC reply headers cannot be presented as a valid reply',()=>{
  const h=harness();h.context.setupCaraaiosScheduler();
  const {p,d}=existingReply(h);d.content.headers={};
  const result=h.call('replyprobe',p);assert.equal(result.ok,false);assert.equal(result.error.code,'REPLY_HEADERS_MISSING');assert.equal(h.drafts.size,0);assert.equal(h.sent.length,0);
});

test('rejects tampering, expired requests and persisted replayed nonces', () => {
  const h = harness();
  const request = h.envelope('health');
  assert.equal(h.callEnvelope(request).ok, true);
  assert.equal(h.callEnvelope(request).error.code, 'REPLAYED_REQUEST');
  const altered = h.envelope('schedule', h.payload()); altered.payload.subject = 'tampered';
  assert.equal(h.callEnvelope(altered).error.code, 'INVALID_SIGNATURE');
  assert.equal(h.call('health', {}, {timestamp: Date.now() - 365 * 86400000}).ok, false);
  assert.equal(h.drafts.size, 0);
});

test('requires installed worker, future time, exact sender and single recipient', () => {
  const h = harness(); const payload = h.payload();
  assert.equal(h.call('schedule', payload).error.code, 'WORKER_NOT_INSTALLED');
  h.context.setupCaraaiosScheduler();
  assert.equal(h.call('schedule', {...payload, scheduledAt: '2026-10-18T11:00:00.000Z'}).error.code, 'INVALID_SCHEDULE_TIME');
  assert.equal(h.call('schedule', {...payload, senderEmail: 'other@example.org'}).error.code, 'SENDER_MISMATCH');
  assert.equal(h.call('schedule', {...payload, recipientEmail: 'a@example.org,b@example.org'}).error.code, 'INVALID_RECIPIENT');
  assert.equal(h.drafts.size, 0);
});

test('idempotent receipt, immutable content and no duplicate card scheduling', () => {
  const h = harness(); h.context.setupCaraaiosScheduler(); const payload = h.payload();
  assert.equal(h.call('schedule', payload).schedule.state, 'scheduled');
  assert.equal(h.call('schedule', payload).schedule.state, 'scheduled'); assert.equal(h.drafts.size, 1);
  assert.equal(h.call('schedule', {...payload, subject: 'different'}).error.code, 'ID_CONFLICT');
  assert.equal(h.call('schedule', {...payload, id: 'different'}).error.code, 'CARD_ALREADY_SCHEDULED');
  h.advance(7200000);
  assert.equal(h.call('schedule', payload).schedule.state, 'scheduled'); assert.equal(h.drafts.size, 1);
});

test('never sends before due time, retains signature, sends once and returns receipt', () => {
  const h = harness(); h.context.setupCaraaiosScheduler(); const payload = h.payload();
  h.call('schedule', payload); h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 0);
  h.advance(3600000); h.context.dispatchCaraaiosScheduledEmails(); h.context.dispatchCaraaiosScheduledEmails();
  assert.equal(h.sent.length, 1); assert(h.sent[0].plain.endsWith('-- \nDorian'));
  assert(h.sent[0].html.includes('<b>Dorian</b>'));
  const job = h.call('status', {id: payload.id}).schedule;
  assert.equal(job.state, 'sent'); assert.equal(job.providerMessageId, 'sent-1');
  assert.equal(job.sentAt, '2026-10-19T13:00:00.000Z');
});

test('manual draft changes invalidate authorization and cancel cannot send', () => {
  const h = harness(); h.context.setupCaraaiosScheduler(); h.call('schedule', h.payload());
  h.drafts.values().next().value.content.to = 'another@example.org';
  h.advance(3600000); h.context.dispatchCaraaiosScheduledEmails();
  assert.equal(h.call('status', {id: 'job-1'}).schedule.error, 'DRAFT_CHANGED'); assert.equal(h.sent.length, 0);
  h.call('schedule', h.payload('job-2'));
  assert.equal(h.call('cancel', {id: 'job-2'}).schedule.state, 'cancelled');
  h.advance(3600000); h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 0);
});

test('quota backlog is preserved throughout a Paris weekend and resumes once on Monday across DST', () => {
  const h=harness();h.context.setupCaraaiosScheduler();const p=h.payload();h.call('schedule',p);
  const original=h.props.get('CARAAIOS_JOB_'+p.id);
  assert.equal(h.call('health').weekendSendingDisabled,true);
  // Include the Friday buffer at 23:50 Paris, then the weekend across the autumn clock change.
  for(const instant of ['2026-10-23T21:50:00Z','2026-10-23T22:30:00Z','2026-10-24T12:00:00Z','2026-10-25T22:30:00Z']) {
    h.setNow(instant);
    assert.equal(h.context.dispatchCaraaiosScheduledEmails().paused,'WEEKEND_PARIS');
    assert.equal(h.sent.length,0);assert.equal(h.drafts.size,1);
    assert.equal(h.props.get('CARAAIOS_JOB_'+p.id),original);
  }
  h.setNow('2026-10-26T00:00:00Z');h.context.dispatchCaraaiosScheduledEmails();h.context.dispatchCaraaiosScheduledEmails();
  assert.equal(h.sent.length,1);assert.equal(h.call('status',{id:p.id}).schedule.state,'sent');
});

test('quota defers unsent jobs and worker caps each batch at 25', () => {
  const h = harness(); h.context.setupCaraaiosScheduler();
  for (let i = 0; i < 27; i++) assert(h.call('schedule', h.payload('batch-' + i)).ok);
  h.advance(3600000); h.setQuota(0); h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 0);
  assert.equal(h.call('status', {id: 'batch-0'}).schedule.state, 'scheduled');
  h.setQuota(100); h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 25);
  h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 27);
});

test('ambiguous send is never retried and stale in-flight state becomes unknown', () => {
  const h = harness(); h.context.setupCaraaiosScheduler(); h.call('schedule', h.payload());
  h.advance(3600000); h.setSendError(true); h.context.dispatchCaraaiosScheduledEmails();
  assert.equal(h.call('status', {id: 'job-1'}).schedule.state, 'unknown');
  h.setSendError(false); h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 0);
  const key = 'CARAAIOS_JOB_job-1'; const job = JSON.parse(h.props.get(key));
  job.state = 'sending'; job.sendingAt = '2026-10-18T12:00:00.000Z'; h.props.set(key, JSON.stringify(job));
  assert.equal(h.call('status', {id: 'job-1'}).schedule.state, 'unknown');
  h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 0);
});

test('missing receipt and batch status have explicit states', () => {
  const h = harness();
  assert.equal(h.call('status', {id: 'absent'}).schedule.state, 'not_found');
  const result = h.call('status', {ids: ['a', 'b']});
  assert.equal(result.schedules.length, 2); assert(result.schedules.every(job => job.state === 'not_found'));
});

test('capacity failure leaves no queued email or orphaned draft', () => {
  const h = harness(); h.context.setupCaraaiosScheduler();
  h.props.set('unrelated-property', 'x'.repeat(350000));
  assert.equal(h.call('schedule', h.payload()).error.code, 'QUEUE_FULL');
  assert.equal(h.drafts.size, 0);
  assert.equal(h.call('status', {id: 'job-1'}).schedule.state, 'not_found');
});

test('cancellation before a delayed schedule request creates a durable tombstone', () => {
  const h = harness(); h.context.setupCaraaiosScheduler(); const payload = h.payload();
  assert.equal(h.call('cancel', {id: payload.id, reviewKey: payload.reviewKey}).schedule.state, 'cancelled');
  assert.equal(h.call('status', {id: payload.id}).schedule.state, 'cancelled');
  assert.equal(h.call('schedule', payload).schedule.state, 'cancelled');
  assert.equal(h.drafts.size, 0);
  h.advance(3600000); h.context.dispatchCaraaiosScheduledEmails(); assert.equal(h.sent.length, 0);
});

test('definite pre-send failure can be cancelled permanently but uncertain and sent jobs cannot', () => {
  const h = harness(); h.context.setupCaraaiosScheduler(); const payload = h.payload();
  h.call('schedule', payload);
  h.drafts.values().next().value.content.subject = 'Edited in Gmail';
  h.advance(3600000); h.context.dispatchCaraaiosScheduledEmails();
  assert.equal(h.call('status', {id: payload.id}).schedule.state, 'failed');
  assert.equal(h.call('cancel', {id: payload.id}).schedule.state, 'cancelled');
  assert.equal(h.call('schedule', payload).schedule.state, 'cancelled');
  assert.equal(h.drafts.size, 0);
  assert.equal(h.sent.length, 0);
  const key = 'CARAAIOS_JOB_' + payload.id;
  for (const state of ['sending', 'unknown', 'sent']) {
    const job = JSON.parse(h.props.get(key));
    job.state = state; job.sendingAt = new Date(Date.parse(payload.scheduledAt)).toISOString();
    h.props.set(key, JSON.stringify(job));
    assert.equal(h.call('cancel', {id: payload.id}).error.code, 'NOT_CANCELLABLE');
  }
});
