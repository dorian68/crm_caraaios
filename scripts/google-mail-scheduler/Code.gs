/* Private CRM-to-Gmail queue. Only HMAC-authenticated CRM requests can add jobs.
 * Required Script Properties: GMAIL_SCHEDULER_SECRET (>=32 characters),
 * SCHEDULER_SENDER_EMAIL=prospection@example.com.
 * Run setupCaraaiosScheduler once as that account, then deploy as the owner.
 * Signing input: JSON.stringify([version, action, nonce, timestamp, payload]).
 * Google references:
 * https://developers.google.com/apps-script/reference/gmail/gmail-draft
 * https://developers.google.com/apps-script/guides/triggers/installable
 * https://developers.google.com/apps-script/guides/services/quotas
 */
var CARAAIOS_SCHEDULER = {
  version: 1,
  timeZone: 'Europe/Paris',
  prefix: 'CARAAIOS_JOB_',
  archivePrefix: 'CARAAIOS_SENT_',
  serviceRevision: '2026-11-24-weekdays-only',
  businessDaysOnly: true,
  worker: 'dispatchCaraaiosScheduledEmails',
  clockSkewMs: 5 * 60 * 1000,
  uncertainAfterMs: 10 * 60 * 1000,
  maxJobsPerRun: 25,
  maxRunMs: 4 * 60 * 1000,
  maxQueueJobs: 500
};

function doGet() {
  return jsonOutput_({ok: false, error: {code: 'POST_REQUIRED', message: 'Authenticated POST required.'}});
}

function doPost(event) {
  var lock = null;
  try {
    var config = schedulerConfiguration_();
    var request = authenticatedRequest_(event, config.secret);
    lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) fail_('QUEUE_BUSY', 'The queue is busy. Retry with a fresh nonce.');
    rememberNonce_(request.nonce, request.timestamp);
    var response;
    if (request.action === 'health') response = schedulerHealth_(config);
    else if (request.action === 'schedule') response = {ok: true, schedule: scheduleEmail_(request.payload, config)};
    else if (request.action === 'status') response = scheduleStatus_(request.payload);
    else if (request.action === 'cancel') response = {ok: true, schedule: cancelSchedule_(request.payload, config)};
    else if (request.action === 'export') response = exportSentReceipts_(request.payload);
    else if (request.action === 'archive') response = archiveSentReceipts_(request.payload);
    else if (request.action === 'replyprobe') response = probeReplyDraft_(request.payload, config);
    else fail_('INVALID_ACTION', 'Unknown action.');
    return jsonOutput_(response);
  } catch (error) {
    return jsonOutput_({ok: false, error: {code: error.schedulerCode || 'SCHEDULER_ERROR',
      message: error.schedulerCode ? error.message : 'The Gmail scheduler could not complete this request.'}});
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

/** Authorize this function once in the Google editor. It never sends mail. */
function setupCaraaiosScheduler() {
  var config = schedulerConfiguration_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var triggers = workerTriggers_();
    if (!triggers.length) ScriptApp.newTrigger(CARAAIOS_SCHEDULER.worker).timeBased().everyMinutes(1).create();
    for (var i = 1; i < triggers.length; i++) ScriptApp.deleteTrigger(triggers[i]);
    // Force Gmail and quota authorization now, without creating or sending mail.
    GmailApp.getAliases();
    return schedulerHealth_(config);
  } finally {
    lock.releaseLock();
  }
}

function schedulerConfiguration_() {
  var properties = PropertiesService.getScriptProperties();
  var secret = properties.getProperty('GMAIL_SCHEDULER_SECRET') || '';
  var configuredSender = (properties.getProperty('SCHEDULER_SENDER_EMAIL') || '').trim().toLowerCase();
  var actualSender = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  if (secret.length < 32) fail_('NOT_CONFIGURED', 'Configure a scheduler secret of at least 32 characters.');
  if (!configuredSender || !actualSender || actualSender !== configuredSender)
    fail_('SENDER_MISMATCH', 'The scheduler must execute as the account configured in SCHEDULER_SENDER_EMAIL.');
  return {secret: secret, senderEmail: actualSender};
}

function schedulerHealth_(config) {
  var values = PropertiesService.getScriptProperties().getProperties();
  return {ok: true, email: config.senderEmail, timeZone: CARAAIOS_SCHEDULER.timeZone,
    triggerInstalled: workerTriggers_().length === 1,
    quotaRemaining: MailApp.getRemainingDailyQuota(), version: CARAAIOS_SCHEDULER.version,
    serviceRevision: CARAAIOS_SCHEDULER.serviceRevision,
    weekendSendingDisabled: CARAAIOS_SCHEDULER.businessDaysOnly === true,
    capabilities: {archivedReceipts: true, threadReplies: true, replyDraftAdoption: true},
    storedJobs: Object.keys(values).filter(function(k) { return k.indexOf(CARAAIOS_SCHEDULER.prefix) === 0; }).length,
    archivedReceipts: Object.keys(values).filter(function(k) { return k.indexOf(CARAAIOS_SCHEDULER.archivePrefix) === 0; }).length,
    propertyBytes: Utilities.newBlob(Object.keys(values).map(function(k) { return k + values[k]; }).join('')).getBytes().length};
}

function workerTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function(trigger) {
    return trigger.getHandlerFunction() === CARAAIOS_SCHEDULER.worker;
  });
}

function authenticatedRequest_(event, secret) {
  var contents = event && event.postData && event.postData.contents;
  if (typeof contents !== 'string' || contents.length > 600000) fail_('INVALID_REQUEST', 'Invalid request size.');
  var request;
  try { request = JSON.parse(contents); } catch (error) { fail_('INVALID_REQUEST', 'Invalid JSON.'); }
  if (!request || request.version !== CARAAIOS_SCHEDULER.version ||
      typeof request.action !== 'string' || !/^[a-z]{1,16}$/.test(request.action) ||
      typeof request.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(request.nonce) ||
      typeof request.timestamp !== 'number' || !Number.isSafeInteger(request.timestamp) ||
      Math.abs(Date.now() - request.timestamp) > CARAAIOS_SCHEDULER.clockSkewMs ||
      !request.payload || typeof request.payload !== 'object' || Array.isArray(request.payload) ||
      typeof request.signature !== 'string' || !/^[a-f0-9]{64}$/.test(request.signature))
    fail_('INVALID_REQUEST', 'Invalid or expired signed request.');
  var input = JSON.stringify([request.version, request.action, request.nonce, request.timestamp, request.payload]);
  var expected = hex_(Utilities.computeHmacSha256Signature(input, secret, Utilities.Charset.UTF_8));
  if (!constantTimeEqual_(expected, request.signature)) fail_('INVALID_SIGNATURE', 'Invalid request signature.');
  return request;
}

// Persist nonce buckets for the complete accepted timestamp window. Unlike CacheService,
// Script Properties do not evict live nonces under cache pressure.
function rememberNonce_(nonce, timestamp) {
  var properties = PropertiesService.getScriptProperties();
  var bucket = Math.floor(Date.now() / 60000);
  var key = 'CARAAIOS_NONCES_' + bucket;
  var all = properties.getProperties();
  Object.keys(all).filter(function(k) { return k.indexOf('CARAAIOS_NONCES_') === 0; }).forEach(function(k) {
    var age = bucket - Number(k.substring('CARAAIOS_NONCES_'.length));
    if (age > 11) properties.deleteProperty(k);
    else {
      var entries = JSON.parse(all[k]);
      if (entries.indexOf(nonce) !== -1) fail_('REPLAYED_REQUEST', 'Use a fresh nonce for each request.');
    }
  });
  var current = JSON.parse(properties.getProperty(key) || '[]');
  // Each bucket remains below the 9 KB property limit. More than 80 calls/minute is
  // unnecessary for this private workflow; reject excess requests before side effects.
  if (current.length >= 80) fail_('RATE_LIMITED', 'Retry in the next minute.');
  current.push(nonce);
  var serialized = JSON.stringify(current);
  if (serialized.length > 8000) fail_('RATE_LIMITED', 'Retry in the next minute.');
  properties.setProperty(key, serialized);
}

function scheduleEmail_(payload, config) {
  var jobId = validatedId_(payload.id);
  var existing = readJob_(jobId);
  // A cancellation can arrive while a schedule request is still in transit. Its
  // durable tombstone wins permanently for this ID, even before a draft existed.
  if (existing && existing.state === 'cancelled') return publicJob_(existing);
  var normalized = validatedSchedule_(payload, config);
  var payloadHash = sha256_(JSON.stringify(normalized));
  if (existing) {
    if (existing.payloadHash !== payloadHash) fail_('ID_CONFLICT', 'This schedule ID already refers to a different email.');
    return publicJob_(markStaleSending_(existing));
  }
  var due = Date.parse(normalized.scheduledAt);
  if (due <= Date.now() || due > Date.now() + 60 * 24 * 60 * 60 * 1000)
    fail_('INVALID_SCHEDULE_TIME', 'Choose a future delivery time within 60 days.');
  if (workerTriggers_().length !== 1) fail_('WORKER_NOT_INSTALLED', 'Run setupCaraaiosScheduler before scheduling emails.');
  var jobs = allJobs_();
  if (jobs.length >= CARAAIOS_SCHEDULER.maxQueueJobs) fail_('QUEUE_FULL', 'Archive completed scheduler receipts before adding more emails.');
  // Prevent two jobs from authorizing the same CRM card, even if the caller loses its ID.
  if (jobs.concat(archivedJobs_()).some(function(job) { return job.reviewKey === normalized.reviewKey && job.state !== 'cancelled' && job.state !== 'failed'; }))
    fail_('CARD_ALREADY_SCHEDULED', 'This CRM card already has a scheduled or sent email.');
  var text = emailTextWithSignature_(normalized.body, normalized.signatureText);
  var options = {replyTo: config.senderEmail};
  if (normalized.signatureHtml) options.htmlBody = emailHtmlWithSignature_(normalized.body, normalized.signatureHtml, normalized.signatureText);
  var draft = null;
  try {
    if (normalized.replyToMessageId) {
      draft = createReplyDraft_(normalized, text, options);
      assertReplyDraft_(draft, normalized);
    } else draft = GmailApp.createDraft(normalized.recipientEmail, normalized.subject, text, options);
    var draftFrom = String(draft.getMessage().getFrom() || '').trim().toLowerCase();
    var draftAddress = /<([^<>]+)>$/.exec(draftFrom);
    if ((draftAddress ? draftAddress[1] : draftFrom) !== config.senderEmail)
      fail_('DRAFT_SENDER_MISMATCH', 'Gmail created this draft with an unexpected sender.');
    var draftFingerprint = draftFingerprint_(draft);
    var now = new Date().toISOString();
    var job = {id: jobId, reviewKey: normalized.reviewKey, payloadHash: payloadHash, state: 'scheduled',
      senderEmail: config.senderEmail, recipientEmail: normalized.recipientEmail, scheduledAt: normalized.scheduledAt,
      timezone: normalized.timezone, draftId: draft.getId(), draftFingerprint: draftFingerprint,
      createdAt: now, updatedAt: now, providerMessageId: null, sentAt: null, error: null};
    if (normalized.replyToMessageId) { job.replyToMessageId = normalized.replyToMessageId; job.replyThreadId = normalized.replyThreadId; }
    writeJob_(job);
    return publicJob_(job);
  } catch (error) {
    // A failed queue write must not leave a draft that can be picked up by the worker.
    if (draft && !normalized.gmailDraftId) { try { draft.deleteDraft(); } catch (ignored) {} }
    throw error;
  }
}

function validatedSchedule_(payload, config) {
  var reviewKey = requiredString_(payload.reviewKey, 500, 'reviewKey');
  var sender = requiredString_(payload.senderEmail, 254, 'senderEmail').trim().toLowerCase();
  var recipient = requiredString_(payload.recipientEmail, 254, 'recipientEmail').trim().toLowerCase();
  if (sender !== config.senderEmail) fail_('SENDER_MISMATCH', 'Unexpected sender.');
  if (!/^[^\s@<>,;\r\n]+@[^\s@<>,;\r\n]+\.[^\s@<>,;\r\n]+$/.test(recipient)) fail_('INVALID_RECIPIENT', 'Provide exactly one valid recipient address.');
  var subject = requiredString_(payload.subject, 250, 'subject');
  if (/[\r\n]/.test(subject)) fail_('INVALID_SUBJECT', 'The subject cannot contain line breaks.');
  var body = requiredString_(payload.body, 200000, 'body');
  var signatureHtml = optionalString_(payload.signatureHtml, 200000, 'signatureHtml');
  var signatureText = optionalString_(payload.signatureText, 200000, 'signatureText');
  if (body.length + signatureHtml.length + signatureText.length > 250000) fail_('MESSAGE_TOO_LARGE', 'The message and signature are too large.');
  var scheduledAt = requiredString_(payload.scheduledAt, 40, 'scheduledAt');
  var due = Date.parse(scheduledAt);
  if (!Number.isFinite(due) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(scheduledAt))
    fail_('INVALID_SCHEDULE_TIME', 'Use a UTC ISO scheduledAt timestamp.');
  if (payload.timezone !== CARAAIOS_SCHEDULER.timeZone) fail_('INVALID_TIMEZONE', 'Use Europe/Paris.');
  var normalized = {reviewKey: reviewKey, senderEmail: sender, recipientEmail: recipient, subject: subject,
    body: body, signatureHtml: signatureHtml, signatureText: signatureText,
    scheduledAt: new Date(due).toISOString(), timezone: payload.timezone};
  if (payload.replyToMessageId || payload.replyThreadId) {
    if (typeof payload.replyToMessageId !== 'string' || typeof payload.replyThreadId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,200}$/.test(payload.replyToMessageId) || !/^[A-Za-z0-9_-]{1,200}$/.test(payload.replyThreadId))
      fail_('INVALID_REPLY_CONTEXT', 'Provide both Gmail message and thread identifiers.');
    normalized.replyToMessageId = payload.replyToMessageId; normalized.replyThreadId = payload.replyThreadId;
    if (typeof payload.gmailDraftId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(payload.gmailDraftId))
      fail_('REPLY_DRAFT_REQUIRED', 'Create the single-recipient reply through Gmail first, then provide its draft ID.');
    normalized.gmailDraftId = payload.gmailDraftId;
  }
  else if (payload.gmailDraftId) fail_('INVALID_REPLY_CONTEXT', 'Draft adoption requires the message and thread reference.');
  return normalized;
}

function emailAddresses_(value) {
  return (String(value || '').toLowerCase().match(/[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || []).map(function(x) { return x.trim(); });
}

function createReplyDraft_(normalized, text, options) {
  var reference = GmailApp.getMessageById(normalized.replyToMessageId);
  if (reference.getThread().getId() !== normalized.replyThreadId ||
      emailAddresses_(reference.getFrom() + ',' + reference.getTo() + ',' + reference.getCc()).indexOf(normalized.recipientEmail) < 0)
    fail_('REPLY_CONTEXT_MISMATCH', 'The reply reference does not match the approved contact and thread.');
  return GmailApp.getDraft(normalized.gmailDraftId);
}

function assertReplyDraft_(draft, normalized) {
  var reply = draft.getMessage();
  if (reply.getThread().getId() !== normalized.replyThreadId ||
      emailAddresses_(reply.getTo()).join(',') !== normalized.recipientEmail || reply.getCc() || reply.getBcc())
    fail_('REPLY_CONTEXT_MISMATCH', 'Google did not create a single-recipient reply in the requested thread.');
  var expectedText = emailTextWithSignature_(normalized.body, normalized.signatureText);
  if (reply.getSubject() !== normalized.subject || normalizeReplyText_(reply.getPlainBody()) !== normalizeReplyText_(expectedText))
    fail_('REPLY_CONTENT_MISMATCH', 'The Gmail draft differs from the approved subject, body or signature.');
  if (normalized.signatureHtml && normalizeReplyText_(reply.getBody()) !== normalizeReplyText_(emailHtmlWithSignature_(normalized.body, normalized.signatureHtml, normalized.signatureText)))
    fail_('REPLY_CONTENT_MISMATCH', 'The Gmail HTML draft differs from the approved body and signature.');
  var reference = GmailApp.getMessageById(normalized.replyToMessageId);
  if (typeof reference.getRawContent === 'function' && typeof reply.getRawContent === 'function') {
    var originalId = replyHeader_(reference, 'Message-ID');
    var references = replyHeader_(reply, 'In-Reply-To') + ' ' + replyHeader_(reply, 'References');
    if (!originalId || references.indexOf(originalId) < 0) fail_('REPLY_HEADERS_MISSING', 'Google did not preserve the reply headers.');
  }
}

function normalizeReplyText_(value) { return String(value || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim(); }

function replyHeader_(message, name) {
  var headers = message.getRawContent().split(/\r?\n\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  var prefix = name.toLowerCase() + ':';
  for (var i = 0; i < headers.length; i++) if (headers[i].toLowerCase().indexOf(prefix) === 0) return headers[i].substring(prefix.length).trim();
  return '';
}

/** Temporary unscheduled draft, removed immediately; this never creates a job or sends mail. */
function probeReplyDraft_(payload, config) {
  var normalized = validatedSchedule_(payload, config), draft = null;
  if (!normalized.replyToMessageId) fail_('INVALID_REPLY_CONTEXT', 'A reply reference is required.');
  var result = {ok: false, scheduled: false, sent: false};
  try {
    draft = createReplyDraft_(normalized, normalized.body, {replyTo: config.senderEmail});
    var message = draft.getMessage();
    result.checks = {sameThread: message.getThread().getId() === normalized.replyThreadId,
      expectedRecipient: emailAddresses_(message.getTo()).join(',') === normalized.recipientEmail,
      noCcOrBcc: !message.getCc() && !message.getBcc()};
    assertReplyDraft_(draft, normalized);
    result.ok = true; result.replyThreadId = message.getThread().getId(); result.recipientEmail = normalized.recipientEmail; result.checks.replyHeaders = true;
  } catch (error) { result.error = {code: error.schedulerCode || 'PROBE_FAILED', message: error.schedulerCode ? error.message : 'Temporary draft verification failed.'}; }
  finally { if (draft) { draft.deleteDraft(); result.temporaryDraftDeleted = true; } }
  return result;
}

/** Export only verified sent receipts. Caller must encrypt and verify this backup before archive. */
function exportSentReceipts_(payload) {
  if (!Array.isArray(payload.ids) || !payload.ids.length || payload.ids.length > 200) fail_('INVALID_IDS', 'Provide 1 to 200 IDs.');
  return {ok: true, receipts: payload.ids.map(function(id) {
    var job = readJob_(validatedId_(id));
    if (!job || job.state !== 'sent' || !job.providerMessageId || !job.sentAt) fail_('RECEIPT_NOT_ARCHIVABLE', 'Only confirmed sent receipts can be archived.');
    return {job: job, sourceHash: job.archiveSourceHash || sha256_(JSON.stringify(job))};
  })};
}

/** Preserve a durable, queryable anti-duplicate tombstone; never archive an active job. */
function archiveSentReceipts_(payload) {
  if (!Array.isArray(payload.receipts) || !payload.receipts.length || payload.receipts.length > 200 ||
      typeof payload.backupHash !== 'string' || !/^[a-f0-9]{64}$/.test(payload.backupHash))
    fail_('BACKUP_REQUIRED', 'A verified backup digest and 1 to 200 receipt hashes are required.');
  var properties = PropertiesService.getScriptProperties();
  // Validate the complete batch before changing any property.
  var validated = payload.receipts.map(function(item) {
    var id = validatedId_(item.id), job = readJob_(id);
    if (!job || job.state !== 'sent' || !job.providerMessageId || !job.sentAt) fail_('RECEIPT_NOT_ARCHIVABLE', 'An active or unconfirmed job cannot be archived.');
    var actual = job.archiveSourceHash || sha256_(JSON.stringify(job));
    if (actual !== item.sourceHash) fail_('RECEIPT_CHANGED', 'The receipt changed since its backup.');
    return {job: job, sourceHash: actual};
  });
  var backupRef = payload.backupHash.substring(0, 16);
  var backupKey = 'CARAAIOS_BACKUP_' + backupRef;
  var previousBackup = properties.getProperty(backupKey);
  if (previousBackup && previousBackup !== payload.backupHash) fail_('BACKUP_CONFLICT', 'Use an unambiguous verified backup.');
  properties.setProperty(backupKey, payload.backupHash);
  validated.forEach(function(item) {
    var job = item.job;
    var compact = [job.reviewKey, job.payloadHash, job.scheduledAt, job.providerMessageId, job.sentAt, item.sourceHash, backupRef];
    var key = CARAAIOS_SCHEDULER.archivePrefix + job.id;
    properties.setProperty(key, JSON.stringify(compact));
    var saved = decodeArchive_(job.id, properties.getProperty(key), properties.getProperties());
    if (saved.archiveSourceHash !== item.sourceHash || saved.providerMessageId !== job.providerMessageId)
      fail_('ARCHIVE_UNCONFIRMED', 'The original receipt was preserved because the archive could not be verified.');
    properties.deleteProperty(CARAAIOS_SCHEDULER.prefix + job.id);
  });
  return {ok: true, archivedIds: validated.map(function(item) { return item.job.id; })};
}

function scheduleStatus_(payload) {
  if (Array.isArray(payload.ids)) {
    if (!payload.ids.length || payload.ids.length > 200) fail_('INVALID_IDS', 'Provide between 1 and 200 IDs.');
    return {ok: true, schedules: payload.ids.map(function(id) { return statusForId_(validatedId_(id)); })};
  }
  return {ok: true, schedule: statusForId_(validatedId_(payload.id))};
}

function statusForId_(id) {
  var job = readJob_(id);
  return job ? publicJob_(markStaleSending_(job)) : {id: id, state: 'not_found', scheduledAt: null};
}

function cancelSchedule_(payload, config) {
  var id = validatedId_(payload.id);
  var job = readJob_(id);
  if (!job) {
    job = {id: id, state: 'cancelled', scheduledAt: null, payloadHash: null,
      reviewKey: payload.reviewKey == null ? null : requiredString_(payload.reviewKey, 500, 'reviewKey'),
      senderEmail: config.senderEmail, recipientEmail: null, draftId: null,
      createdAt: new Date().toISOString(), providerMessageId: null, sentAt: null, error: null};
    writeJob_(job);
    return publicJob_(job);
  }
  job = markStaleSending_(job);
  if (job.state === 'cancelled') return publicJob_(job);
  // 'failed' is reserved for definite pre-send draft checks. No Gmail send has
  // started in this state, so it can safely become a permanent cancellation too.
  if (job.state !== 'scheduled' && job.state !== 'failed') fail_('NOT_CANCELLABLE', 'Only unsent emails can be cancelled.');
  // Persist cancellation first. A Gmail deletion failure can only leave an unsent draft.
  job.state = 'cancelled';
  job.error = null;
  writeJob_(job);
  try { GmailApp.getDraft(job.draftId).deleteDraft(); }
  catch (error) { job.error = 'DRAFT_CLEANUP_REQUIRED'; writeJob_(job); }
  return publicJob_(job);
}

function isParisDispatchPaused_() {
  var local = Utilities.formatDate(new Date(), CARAAIOS_SCHEDULER.timeZone, 'yyyy-MM-dd HH:mm');
  var weekday = new Date(local.slice(0, 10) + 'T12:00:00Z').getUTCDay();
  // Leave more than one execution's time budget before the start of Saturday.
  return weekday === 0 || weekday === 6 || (weekday === 5 && local.slice(11) >= '23:50');
}

/** The only function that can send. Google invokes it every minute. */
function dispatchCaraaiosScheduledEmails() {
  schedulerConfiguration_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  var start = Date.now();
  var sent = 0;
  try {
    var remaining = MailApp.getRemainingDailyQuota();
    // Check the actual execution day: a Friday quota delay must never send during the weekend.
    if (CARAAIOS_SCHEDULER.businessDaysOnly && isParisDispatchPaused_())
      return {processed: 0, remainingQuota: remaining, paused: 'WEEKEND_PARIS'};
    var jobs = allJobs_().map(markStaleSending_).filter(function(job) {
      return job.state === 'scheduled' && Date.parse(job.scheduledAt) <= Date.now();
    }).sort(function(a, b) { return Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt); });
    for (var i = 0; i < jobs.length && sent < CARAAIOS_SCHEDULER.maxJobsPerRun && Date.now() - start < CARAAIOS_SCHEDULER.maxRunMs; i++) {
      var job = jobs[i];
      if (remaining <= 0) {
        job.error = 'DAILY_QUOTA_EXHAUSTED';
        writeJob_(job);
        break;
      }
      var draft;
      try {
        draft = GmailApp.getDraft(job.draftId);
        if (job.replyThreadId && draft.getMessage().getThread().getId() !== job.replyThreadId) {
          job.state = 'failed'; job.error = 'REPLY_THREAD_CHANGED'; writeJob_(job); continue;
        }
        if (draftFingerprint_(draft) !== job.draftFingerprint) {
          job.state = 'failed'; job.error = 'DRAFT_CHANGED'; writeJob_(job); continue;
        }
      } catch (error) {
        job.state = 'failed'; job.error = 'DRAFT_MISSING_OR_UNAVAILABLE'; writeJob_(job); continue;
      }
      if (CARAAIOS_SCHEDULER.businessDaysOnly && isParisDispatchPaused_()) break;
      // Persist BEFORE calling Gmail. An interrupted/ambiguous send is never retried.
      job.state = 'sending'; job.sendingAt = new Date().toISOString(); job.error = null;
      writeJob_(job);
      try {
        var message = draft.send();
        job.state = 'sent';
        job.providerMessageId = message.getId();
        job.sentAt = message.getDate().toISOString();
        job.error = null;
        writeJob_(job);
      } catch (error) {
        job.state = 'unknown';
        job.error = 'SEND_RESULT_UNKNOWN';
        // If receipt persistence itself fails, the durable 'sending' state still prevents retry.
        writeJob_(job);
      }
      remaining--; sent++;
    }
    return {processed: sent, remainingQuota: remaining};
  } finally {
    lock.releaseLock();
  }
}

function markStaleSending_(job) {
  if (job.state === 'sending' && Date.now() - Date.parse(job.sendingAt || job.updatedAt) > CARAAIOS_SCHEDULER.uncertainAfterMs) {
    job.state = 'unknown'; job.error = 'SEND_RESULT_UNKNOWN'; writeJob_(job);
  }
  return job;
}

function draftFingerprint_(draft) {
  var message = draft.getMessage();
  // Attachments or extra recipients added in Gmail also invalidate the authorized draft.
  var attachments = message.getAttachments({includeInlineImages: true, includeAttachments: true});
  return sha256_(JSON.stringify([message.getFrom(), message.getReplyTo(), message.getTo(), message.getCc(), message.getBcc(), message.getSubject(),
    message.getPlainBody(), message.getBody(), attachments.map(function(blob) {
      return [blob.getName(), blob.getContentType(), sha256Bytes_(blob.getBytes())];
    })]));
}

function allJobs_() {
  var values = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(values).filter(function(key) { return key.indexOf(CARAAIOS_SCHEDULER.prefix) === 0; })
    .map(function(key) { return JSON.parse(values[key]); });
}

function readJob_(id) {
  var properties = PropertiesService.getScriptProperties();
  var value = properties.getProperty(CARAAIOS_SCHEDULER.prefix + id);
  if (value) return JSON.parse(value);
  return decodeArchive_(id, properties.getProperty(CARAAIOS_SCHEDULER.archivePrefix + id), properties.getProperties());
}

function decodeArchive_(id, raw, values) {
  if (!raw) return null;
  var item = JSON.parse(raw);
  if (!Array.isArray(item)) return item;
  return {id: id, reviewKey: item[0], payloadHash: item[1], state: 'sent', scheduledAt: item[2],
    providerMessageId: item[3], sentAt: item[4], archiveSourceHash: item[5],
    backupHash: values['CARAAIOS_BACKUP_' + item[6]]};
}

function archivedJobs_() {
  var values = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(values).filter(function(k) { return k.indexOf(CARAAIOS_SCHEDULER.archivePrefix) === 0; })
    .map(function(k) { return decodeArchive_(k.substring(CARAAIOS_SCHEDULER.archivePrefix.length), values[k], values); });
}

function writeJob_(job) {
  job.updatedAt = new Date().toISOString();
  var value = JSON.stringify(job);
  if (value.length > 8000) fail_('METADATA_TOO_LARGE', 'Queue metadata exceeds its storage limit.');
  var properties = PropertiesService.getScriptProperties();
  var key = CARAAIOS_SCHEDULER.prefix + job.id;
  var values = properties.getProperties();
  var exists = Object.prototype.hasOwnProperty.call(values, key);
  values[key] = value;
  var bytes = Object.keys(values).reduce(function(total, propertyKey) {
    return total + Utilities.newBlob(propertyKey + values[propertyKey]).getBytes().length;
  }, 0);
  // New jobs leave room for future send receipts and live nonce buckets within Google's
  // 500 KB total store. A full store cannot turn an unpersisted draft into a queued job.
  if (bytes > (exists ? 450000 : 350000)) fail_('QUEUE_FULL', 'The private scheduler receipt store is full.');
  properties.setProperty(key, value);
}

function publicJob_(job) {
  var result = {id: job.id, state: job.state, scheduledAt: job.scheduledAt,
    providerMessageId: job.providerMessageId || null, sentAt: job.sentAt || null, error: job.error || null};
  if (job.replyThreadId) { result.replyThreadId = job.replyThreadId; result.replyToMessageId = job.replyToMessageId; }
  return result;
}

function requiredString_(value, maxLength, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) fail_('INVALID_PAYLOAD', 'Invalid ' + name + '.');
  return value;
}

function optionalString_(value, maxLength, name) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > maxLength) fail_('INVALID_PAYLOAD', 'Invalid ' + name + '.');
  return value;
}

function validatedId_(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(value)) fail_('INVALID_ID', 'Invalid schedule ID.');
  return value;
}

function emailHasSignature_(body, signatureText) {
  var normalized = function(value) { return value.replace(/\s+/g, ' ').trim(); };
  var signature = normalized(signatureText);
  return Boolean(signature && normalized(body).endsWith(signature));
}

function emailTextWithSignature_(body, signatureText) {
  return signatureText && !emailHasSignature_(body, signatureText) ? body.replace(/\s+$/, '') + '\n\n-- \n' + signatureText : body;
}

function emailHtmlWithSignature_(body, signatureHtml, signatureText) {
  var escaped = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\r\n?|\n/g, '<br>');
  return '<div>' + escaped + '</div>' + (signatureHtml && !emailHasSignature_(body, signatureText)
    ? '<br><div class="gmail_signature" data-smartmail="gmail_signature">' + signatureHtml + '</div>' : '');
}

function sha256_(value) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8));
}

function sha256Bytes_(value) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value));
}

function hex_(bytes) {
  return bytes.map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function constantTimeEqual_(expected, actual) {
  if (expected.length !== actual.length) return false;
  var difference = 0;
  for (var i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return difference === 0;
}

function fail_(code, message) {
  var error = new Error(message);
  error.schedulerCode = code;
  throw error;
}

function jsonOutput_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
