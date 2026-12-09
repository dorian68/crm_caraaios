import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  Installer, constantEqual, decryptState, encryptState, envValue,
  replaceEnvValues, schedulerWebUrl, validateGoogleIdentity, installerResponseHeaders, canonicalInstallerRedirect,
  validateInstallerClient, bindInstallerClient, recoverBootstrapDeploymentState,
} from './install.mjs';

const source = await readFile(new URL('./Code.gs', import.meta.url), 'utf8');
const manifest = JSON.parse(await readFile(new URL('./appsscript.json', import.meta.url), 'utf8'));
const email = 'prospection@example.com';
const scopes = 'openid email https://www.googleapis.com/auth/script.projects https://www.googleapis.com/auth/script.deployments';
const api = 'https://script.googleapis.com/v1/';
const webUrl = 'https://script.google.com/macros/s/test-deployment/exec';
const secret = 'test-only-scheduler-secret-of-at-least-32-characters';
const proof = 'test-only-finish-proof';
const validHealth = { ok: true, email, timeZone: 'Europe/Paris', triggerInstalled: true, quotaRemaining: 1499 };
const deployment = { deploymentId: 'deployment-1', entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url: webUrl } }] };

const caraaiosClient = {project_id: 'caraaios-crm-scheduler', client_id: '1234567890-test.apps.googleusercontent.com',
  client_secret: 'test-only-client-secret', redirect_uris: ['http://localhost:34873/oauth2callback']};

test('installer requires a dedicated Web OAuth client with the exact local callback', () => {
  assert.equal(validateInstallerClient({web: caraaiosClient}), caraaiosClient);
  for (const config of [null, {}, {installed: caraaiosClient}]) assert.throws(() => validateInstallerClient(config), /client Web/);
  for (const key of ['project_id', 'client_id', 'client_secret']) {
    for (const value of [undefined, null, '', '   ', 123]) {
      assert.throws(() => validateInstallerClient({web: {...caraaiosClient, [key]: value}}), /client Web/);
    }
  }
  for (const redirect_uris of [undefined, 'http://localhost:34873/oauth2callback', [],
    ['http://127.0.0.1:34873/oauth2callback'], ['http://localhost:34873/oauth2callback/'], ['https://localhost:34873/oauth2callback']]) {
    assert.throws(() => validateInstallerClient({web: {...caraaiosClient, redirect_uris}}), /adresse de retour/);
  }
});

test('installer refuses Liberty Rider by project or client prefix without exposing credentials', () => {
  for (const changes of [{project_id: 'libertyrider'}, {project_id: 'LiBeRtYrIdEr'}, {project_id: ' libertyrider '},
    {client_id: '24229703652-old.apps.googleusercontent.com'}, {client_id: ' 24229703652-old.apps.googleusercontent.com'}]) {
    assert.throws(() => validateInstallerClient({web: {...caraaiosClient, ...changes}}), (error) => {
      assert.match(error.message, /Liberty Rider est interdit/);
      assert.ok(!error.message.includes(caraaiosClient.client_secret));
      return true;
    });
  }
});

test('a new or untouched setup is bound to its OAuth client without changing the original state', () => {
  const untouched = {version: 1, launchToken: 'same-launch-token', secret, finishProof: proof};
  const saved = structuredClone(untouched);
  const bound = bindInstallerClient(untouched, caraaiosClient);
  assert.deepEqual(untouched, saved);
  assert.deepEqual(bound, {...untouched, oauthClientId: caraaiosClient.client_id});
  assert.equal(bindInstallerClient(bound, caraaiosClient), bound);
  assert.equal(bound.launchToken, untouched.launchToken);
});

test('OAuth client changes and unidentified Google state require explicit review without mutation', () => {
  const fields = {oauth: {accessToken: 'test-only'}, email, scriptId: 'old-project', deploymentId: 'old-deployment',
    pendingMutation: {method: 'POST', path: 'projects'}, uncertainAction: 'POST projects', bootstrapVersion: 1,
    bootstrapUrl: webUrl, finalVersion: 2, finalUrl: webUrl, ownerAuthorized: true, complete: true,
    health: validHealth, completedAt: '2026-10-19T12:00:00Z'};
  for (const [key, value] of Object.entries(fields)) {
    const state = {version: 1, [key]: value};
    const original = structuredClone(state);
    assert.throws(() => bindInstallerClient(state, caraaiosClient), /conservée sans modification/);
    assert.deepEqual(state, original);
  }
  for (const oauthClientId of ['different-client', '', null, undefined]) {
    const state = {oauthClientId, oauth: {accessToken: 'test-only'}, scriptId: 'old-project'};
    const original = structuredClone(state);
    assert.throws(() => bindInstallerClient(state, caraaiosClient), /autre client OAuth/);
    assert.deepEqual(state, original);
  }
  const matching = {oauthClientId: caraaiosClient.client_id, oauth: {accessToken: 'same-client-token'}, scriptId: 'same-project'};
  assert.equal(bindInstallerClient(matching, caraaiosClient), matching);
});

test('installer headers preserve same-origin POSTs without leaking setup paths externally', () => {
  const headers = installerResponseHeaders();
  assert.equal(headers['Referrer-Policy'], 'same-origin');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.ok(headers['Content-Security-Policy'].includes("form-action 'self' https://accounts.google.com;"));
  assert.ok(headers['Content-Security-Policy'].includes("frame-ancestors 'none'"));
  assert.ok(!headers['Content-Security-Policy'].includes('*'));
});

test('the loopback alias canonicalizes safely before rendering any form', () => {
  assert.equal(canonicalInstallerRedirect('127.0.0.1:34873', '/setup/test-session?view=setup'), 'http://localhost:34873/setup/test-session?view=setup');
  assert.equal(canonicalInstallerRedirect('localhost:34873', '/setup/test-session'), null);
  assert.equal(canonicalInstallerRedirect('evil.example', '/setup/test-session'), null);
  assert.equal(canonicalInstallerRedirect('127.0.0.1:34873', '//evil.example/setup/test-session'), 'http://localhost:34873/setup/test-session');
  assert.equal(canonicalInstallerRedirect('127.0.0.1:34873', 'https://evil.example/connect?view=setup'), 'http://localhost:34873/connect?view=setup');
});

function harness(entries = [], { authenticated = true, state = {}, writeError } = {}) {
  const calls = [];
  const saved = [];
  const environmentWrites = [];
  const pending = [...entries];
  const events = [];
  const value = { secret, finishProof: proof, ...(authenticated ? {
    email, oauth: { accessToken: 'test-access-token', refreshToken: 'test-refresh-token', expiresAt: Date.now() + 3_600_000 },
  } : {}), ...state };
  const installer = new Installer({
    client: { client_id: 'test-client-id', client_secret: 'test-client-secret' },
    key: Buffer.alloc(32, 7), state: value, source, manifest,
    save: async (next) => { saved.push(structuredClone(next)); events.push('save'); },
    writeEnvironment: async (url, key) => {
      events.push('environment');
      if (writeError) throw writeError;
      environmentWrites.push({ url, secret: key });
    },
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      events.push('fetch');
      const next = pending.shift();
      assert.ok(next, `Unexpected network call: ${options.method || 'GET'} ${url}`);
      assert.equal(url, next.url);
      assert.equal(options.method || 'GET', next.method || 'GET');
      if (next.inspect) next.inspect(options);
      if (next.error) throw next.error;
      return {
        ok: (next.status ?? 200) >= 200 && (next.status ?? 200) < 300,
        status: next.status ?? 200,
        json: async () => {
          if (next.jsonError) throw next.jsonError;
          return structuredClone(next.result);
        },
      };
    },
  });
  return { installer, calls, saved, state: value, environmentWrites, events, pending };
}

function finishEntries(health = validHealth, extra = {}) {
  return [
    { url: api + 'projects/project-1/content', method: 'PUT', result: {}, inspect: (options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.files.length, 2);
      const code = body.files.find((file) => file.name === 'Code');
      assert.equal(code.source, source);
      assert.ok(!code.source.includes(secret));
      assert.ok(!code.source.includes(proof));
      assert.ok(!code.source.includes('BOOTSTRAP_ACCOUNT_MISMATCH'));
      const finalManifest = JSON.parse(body.files.find((file) => file.name === 'appsscript').source);
      assert.deepEqual(finalManifest, manifest);
      assert.equal(finalManifest.webapp.executeAs, 'USER_DEPLOYING');
      assert.equal(finalManifest.webapp.access, 'ANYONE_ANONYMOUS');
    } },
    { url: api + 'projects/project-1/versions', method: 'POST', result: { versionNumber: 2 } },
    { url: api + 'projects/project-1/deployments/deployment-1', method: 'PUT', result: deployment, inspect: (options) => {
      const body = JSON.parse(options.body);
      assert.equal(body.deploymentConfig.scriptId, 'project-1');
      assert.equal(body.deploymentConfig.versionNumber, 2);
      assert.equal(body.deploymentConfig.manifestFileName, 'appsscript');
    } },
    { url: webUrl, method: 'POST', result: health, inspect: (options) => {
      const request = JSON.parse(options.body);
      assert.equal(request.action, 'health');
      assert.equal(request.payload.senderEmail, email);
      assert.equal(request.version, 1);
      assert.ok(Math.abs(request.timestamp - Date.now()) < 10_000);
      assert.match(request.nonce, /^[0-9a-f-]{36}$/);
      const signature = createHmac('sha256', secret).update(JSON.stringify([
        request.version, request.action, request.nonce, request.timestamp, request.payload,
      ])).digest('hex');
      assert.equal(request.signature, signature);
    }, ...extra },
  ];
}

const preparedState = { scriptId: 'project-1', deploymentId: 'deployment-1', bootstrapVersion: 1, bootstrapUrl: webUrl };

test('identity validation requires the expected verified account and both management scopes', () => {
  assert.doesNotThrow(() => validateGoogleIdentity({ email, email_verified: true }, scopes));
  assert.throws(() => validateGoogleIdentity({ email: 'other@example.com', email_verified: true }, scopes));
  for (const email_verified of [false, undefined, null, 'false', 'true', 1]) {
    assert.throws(() => validateGoogleIdentity({ email, email_verified }, scopes));
  }
  for (const granted of ['', undefined, 'openid email', scopes.replace('https://www.googleapis.com/auth/script.projects', ''),
    scopes.replace('https://www.googleapis.com/auth/script.deployments', '')]) {
    assert.throws(() => validateGoogleIdentity({ email, email_verified: true }, granted));
  }
});

test('authorization uses PKCE S256 and consumes state once after a valid callback', async () => {
  const run = harness([
    { url: 'https://oauth2.googleapis.com/token', method: 'POST', result: {
      access_token: 'issued-token', refresh_token: 'issued-refresh', scope: scopes, expires_in: 3600,
    } },
    { url: 'https://openidconnect.googleapis.com/v1/userinfo', result: { email, email_verified: true } },
  ], { authenticated: false });
  const auth = new URL(run.installer.authorizationUrl());
  assert.equal(auth.origin, 'https://accounts.google.com');
  assert.equal(auth.searchParams.get('login_hint'), email);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(auth.searchParams.get('code_challenge'), createHash('sha256').update(run.installer.oauth.verifier).digest('base64url'));
  const expectedVerifier = run.installer.oauth.verifier;
  await assert.rejects(run.installer.acceptAuthorization(new URLSearchParams({ state: 'wrong', code: 'code' })));
  assert.equal(run.calls.length, 0);
  const callback = new URLSearchParams({ state: auth.searchParams.get('state'), code: 'one-time-code' });
  await run.installer.acceptAuthorization(callback);
  const posted = run.calls[0].options.body;
  assert.equal(posted.get('code_verifier'), expectedVerifier);
  assert.equal(posted.get('redirect_uri'), auth.searchParams.get('redirect_uri'));
  assert.equal(posted.get('grant_type'), 'authorization_code');
  assert.equal(run.calls[1].options.headers.Authorization, 'Bearer issued-token');
  assert.equal(run.state.oauth.accessToken, 'issued-token');
  assert.equal(run.state.email, email);
  assert.equal(run.installer.oauth, null);
  assert.equal(run.saved.length, 1);
  await assert.rejects(run.installer.acceptAuthorization(callback));
  assert.equal(run.calls.length, 2);
});

test('expired, denied and unsuccessful OAuth callbacks cannot be replayed or create projects', async () => {
  const expired = harness([], { authenticated: false });
  expired.installer.authorizationUrl();
  expired.installer.oauth.expiresAt = Date.now() - 1;
  await assert.rejects(expired.installer.acceptAuthorization(new URLSearchParams({ state: expired.installer.oauth.state, code: 'unused' })));
  assert.equal(expired.calls.length, 0);
  const denied = harness([], { authenticated: false });
  denied.installer.authorizationUrl();
  const rejected = new URLSearchParams({ state: denied.installer.oauth.state, error: 'access_denied' });
  await assert.rejects(denied.installer.acceptAuthorization(rejected));
  assert.equal(denied.installer.oauth, null);
  assert.equal(denied.calls.length, 0);
  const failed = harness([{ url: 'https://oauth2.googleapis.com/token', method: 'POST', error: new Error('network failure') }], { authenticated: false });
  failed.installer.authorizationUrl();
  const callback = new URLSearchParams({ state: failed.installer.oauth.state, code: 'one-time-code' });
  await assert.rejects(failed.installer.acceptAuthorization(callback));
  await assert.rejects(failed.installer.acceptAuthorization(callback));
  assert.equal(failed.calls.length, 1);
  assert.equal(failed.state.oauth, undefined);
});

test('wrong Google profile is rejected before saving OAuth credentials', async () => {
  const run = harness([
    { url: 'https://oauth2.googleapis.com/token', method: 'POST', result: { access_token: 'wrong-account-token', scope: scopes } },
    { url: 'https://openidconnect.googleapis.com/v1/userinfo', result: { email: 'other@example.com', email_verified: true } },
  ], { authenticated: false });
  run.installer.authorizationUrl();
  await assert.rejects(run.installer.acceptAuthorization(new URLSearchParams({ state: run.installer.oauth.state, code: 'code' })));
  assert.equal(run.saved.length, 0);
  assert.equal(run.state.oauth, undefined);
});

test('prepare creates one private project, bootstrap version and owner-only deployment', async () => {
  const run = harness([
    { url: api + 'projects', method: 'POST', result: { scriptId: 'project-1', creator: { email } }, inspect: (options) => {
      assert.match(JSON.parse(options.body).title, /Caraaios/);
      assert.equal(options.headers.Authorization, 'Bearer test-access-token');
      assert.equal(run.saved.at(-1).pendingMutation.path, 'projects');
      assert.equal(run.saved.at(-1).pendingMutation.method, 'POST');
    } },
    { url: api + 'projects/project-1/content', method: 'PUT', result: {}, inspect: (options) => {
      const files = JSON.parse(options.body).files;
      assert.equal(files.find((file) => file.name === 'Code').type, 'SERVER_JS');
      const code = files.find((file) => file.name === 'Code').source;
      assert.ok(code.includes(secret));
      assert.ok(code.includes(proof));
      assert.ok(code.includes('getEffectiveUser'));
      const bootstrapManifest = JSON.parse(files.find((file) => file.name === 'appsscript').source);
      assert.deepEqual(bootstrapManifest.oauthScopes, manifest.oauthScopes);
      assert.deepEqual(bootstrapManifest.webapp, { executeAs: 'USER_ACCESSING', access: 'MYSELF' });
    } },
    { url: api + 'projects/project-1/versions', method: 'POST', result: { versionNumber: 1 } },
    { url: api + 'projects/project-1/deployments', method: 'POST', result: deployment, inspect: (options) => {
      assert.equal(JSON.parse(options.body).versionNumber, 1);
      assert.equal(JSON.parse(options.body).manifestFileName, 'appsscript');
    } },
  ]);
  await run.installer.prepare();
  assert.equal(run.state.scriptId, 'project-1');
  assert.equal(run.state.deploymentId, 'deployment-1');
  assert.equal(run.state.bootstrapVersion, 1);
  assert.equal(run.state.bootstrapUrl, webUrl);
  assert.equal(run.saved.at(-1).pendingMutation, undefined);
  assert.equal(run.environmentWrites.length, 0);
  assert.equal(run.pending.length, 0);
  await run.installer.prepare();
  assert.equal(run.calls.length, 4);
});

test('prepare freezes when the created project owner is incorrect or unconfirmed', async () => {
  for (const project of [{ scriptId: 'project-1', creator: { email: 'other@example.com' } }, { scriptId: 'project-1' }, { creator: { email } }]) {
    const run = harness([{ url: api + 'projects', method: 'POST', result: project }]);
    await assert.rejects(run.installer.prepare());
    assert.equal(run.state.uncertainAction, 'project_identity');
    assert.equal(run.state.scriptId, project.scriptId);
    await assert.rejects(run.installer.prepare());
    assert.equal(run.calls.length, 1);
    assert.equal(run.environmentWrites.length, 0);
  }
});

test('incomplete successful version or deployment replies freeze further creation', async () => {
  for (const version of [{}, { versionNumber: 0 }, { versionNumber: '1' }]) {
    const run = harness([
      { url: api + 'projects/project-1/content', method: 'PUT', result: {} },
      { url: api + 'projects/project-1/versions', method: 'POST', result: version },
    ], { state: { scriptId: 'project-1' } });
    await assert.rejects(run.installer.prepare());
    assert.equal(run.saved.at(-1).uncertainAction, 'bootstrap_version_response');
    assert.equal(run.saved.at(-1).pendingMutation.path, 'projects/project-1/versions');
    await assert.rejects(run.installer.prepare());
    assert.equal(run.calls.length, 2);
  }
  for (const result of [{}, { deploymentId: 'deployment-1' }, { ...deployment, deploymentId: '' }]) {
    const run = harness([
      { url: api + 'projects/project-1/content', method: 'PUT', result: {} },
      { url: api + 'projects/project-1/deployments', method: 'POST', result },
    ], { state: { scriptId: 'project-1', bootstrapVersion: 1 } });
    await assert.rejects(run.installer.prepare());
    assert.equal(run.saved.at(-1).uncertainAction, 'bootstrap_deployment_response');
    assert.equal(run.saved.at(-1).pendingMutation.path, 'projects/project-1/deployments');
    if (result.deploymentId) assert.equal(run.saved.at(-1).deploymentId, result.deploymentId);
    await assert.rejects(run.installer.prepare());
    assert.equal(run.calls.length, 2);
  }
  const final = harness([
    { url: api + 'projects/project-1/content', method: 'PUT', result: {} },
    { url: api + 'projects/project-1/versions', method: 'POST', result: {} },
  ], { state: preparedState });
  await assert.rejects(final.installer.finish(proof));
  assert.equal(final.saved.at(-1).uncertainAction, 'final_version_response');
  await assert.rejects(final.installer.finish(proof));
  assert.equal(final.calls.length, 2);
  assert.equal(final.environmentWrites.length, 0);
});

test('a persisted pending mutation freezes restart even without an uncertainty marker', async () => {
  const pendingMutation = { method: 'POST', path: 'projects/project-1/versions', startedAt: new Date().toISOString() };
  const run = harness([], { state: { ...preparedState, pendingMutation } });
  await assert.rejects(run.installer.prepare());
  await assert.rejects(run.installer.finish(proof));
  assert.equal(run.calls.length, 0);
  assert.equal(run.environmentWrites.length, 0);
  assert.deepEqual(run.state.pendingMutation, pendingMutation);
});

test('unknown create outcomes are durably frozen and never repeated automatically', async () => {
  for (const failure of [{ error: new Error('connection reset') }, { status: 503, result: {} }, { jsonError: new Error('truncated response') }]) {
    const run = harness([{ url: api + 'projects', method: 'POST', ...failure }]);
    await assert.rejects(run.installer.prepare());
    assert.equal(run.state.uncertainAction, 'POST projects');
    assert.equal(run.saved.at(-1).uncertainAction, 'POST projects');
    await assert.rejects(run.installer.prepare());
    assert.equal(run.calls.length, 1);
    assert.equal(run.environmentWrites.length, 0);
  }
});

test('a wrong completion proof makes no network call or environment change', async () => {
  const run = harness([], { state: preparedState });
  for (const supplied of ['wrong', '', null, undefined]) await assert.rejects(run.installer.finish(supplied));
  assert.equal(run.calls.length, 0);
  assert.equal(run.saved.length, 0);
  assert.equal(run.environmentWrites.length, 0);
});

test('finish replaces bootstrap with production source then enables CRM only after signed health succeeds', async () => {
  const run = harness(finishEntries(), { state: preparedState });
  await run.installer.finish(proof);
  assert.deepEqual(run.environmentWrites, [{ url: webUrl, secret }]);
  assert.equal(run.state.complete, true);
  assert.equal(run.state.finalVersion, 2);
  assert.equal(run.state.finalUrl, webUrl);
  assert.equal(run.state.oauth, undefined);
  assert.equal(run.state.finishProof, undefined);
  assert.equal(run.saved.at(-1).oauth, undefined);
  assert.equal(run.saved.at(-1).finishProof, undefined);
  assert.equal(run.saved.at(-1).complete, true);
  assert.ok(Number.isFinite(Date.parse(run.state.completedAt)));
  assert.ok(run.events.lastIndexOf('fetch') < run.events.indexOf('environment'));
  assert.equal(run.pending.length, 0);
  await run.installer.finish(proof);
  assert.equal(run.calls.length, 4);
  assert.equal(run.environmentWrites.length, 1);
});

test('failed or incorrect health never writes CRM settings or discards recovery credentials', async () => {
  const cases = [
    [{ ...validHealth, email: 'other@example.com' }],
    [{ ...validHealth, timeZone: 'UTC' }],
    [{ ...validHealth, triggerInstalled: false }],
    [{ ...validHealth, triggerInstalled: 'true' }],
    [{ ...validHealth, ok: false }],
    [{ ...validHealth, ok: 'true' }],
    [validHealth, { status: 503 }],
    [undefined, { jsonError: new Error('not JSON') }],
  ];
  for (const [health, extra] of cases) {
    const run = harness(finishEntries(health, extra), { state: preparedState });
    await assert.rejects(run.installer.finish(proof));
    assert.equal(run.environmentWrites.length, 0);
    assert.equal(run.state.complete, undefined);
    assert.ok(run.state.oauth);
    assert.equal(run.state.finishProof, proof);
    assert.equal(run.calls.length, 4);
  }
});

test('environment persistence failure keeps the installation recoverable and incomplete', async () => {
  const run = harness(finishEntries(), { state: preparedState, writeError: new Error('disk failure') });
  await assert.rejects(run.installer.finish(proof));
  assert.equal(run.state.complete, undefined);
  assert.ok(run.state.oauth);
  assert.equal(run.state.finishProof, proof);
});

test('a transient health failure can resume with the same version after owner authorization', async () => {
  const run = harness([
    ...finishEntries({ ...validHealth, triggerInstalled: false }),
    ...finishEntries().filter((entry) => !entry.url.endsWith('/versions')),
  ], { state: preparedState });
  await assert.rejects(run.installer.finish(proof));
  assert.equal(run.state.ownerAuthorized, true);
  assert.equal(run.state.finalVersion, 2);
  assert.equal(run.environmentWrites.length, 0);
  await run.installer.finish(proof);
  assert.equal(run.state.complete, true);
  assert.equal(run.calls.filter((call) => call.options.method === 'POST' && call.url.endsWith('/versions')).length, 1);
  assert.equal(run.environmentWrites.length, 1);
});

test('environment changes preserve unrelated values, comments and CRLF while replacing duplicate scheduler keys', () => {
  const before = '# CRM settings\r\nOTHER_SECRET="untouched # value"\r\nGMAIL_SCHEDULER_WEBAPP_URL=old\r\n' +
    'GMAIL_SCHEDULER_SECRET=old\r\n  GMAIL_SCHEDULER_SECRET=duplicate\r\nOTHER=literal\r\n';
  const after = replaceEnvValues(before, { GMAIL_SCHEDULER_WEBAPP_URL: webUrl, GMAIL_SCHEDULER_SECRET: secret });
  assert.ok(after.includes('# CRM settings\r\nOTHER_SECRET="untouched # value"\r\n'));
  assert.ok(after.includes('OTHER=literal\r\n'));
  assert.ok(!/(?<!\r)\n/.test(after));
  assert.equal((after.match(/^GMAIL_SCHEDULER_SECRET=/gm) || []).length, 1);
  assert.equal(envValue(after, 'GMAIL_SCHEDULER_SECRET'), secret);
  assert.equal(envValue(after, 'GMAIL_SCHEDULER_WEBAPP_URL'), webUrl);
  assert.equal(envValue(after, 'OTHER_SECRET'), 'untouched # value');
  assert.equal(envValue("VALUE='quoted'\n", 'VALUE'), 'quoted');
  assert.equal(envValue('VALUE=literal # comment\n', 'VALUE'), 'literal');
  assert.throws(() => replaceEnvValues(before, { BAD_KEY: 'value\nINJECTED=true' }));
  assert.throws(() => replaceEnvValues(before, { 'BAD=KEY': 'value' }));
});

test('encrypted state round trips and rejects ciphertext, tag, IV or key tampering', () => {
  const key = randomBytes(32);
  const state = { secret, oauth: { accessToken: 'private-access-token' }, finishProof: proof };
  const encrypted = encryptState(state, key);
  assert.deepEqual(decryptState(encrypted, key), state);
  assert.ok(!encrypted.includes(secret));
  assert.ok(!encrypted.includes(proof));
  for (const field of ['body', 'tag', 'iv']) {
    const modified = JSON.parse(encrypted);
    const bytes = Buffer.from(modified[field], 'base64');
    bytes[0] ^= 1;
    modified[field] = bytes.toString('base64');
    assert.throws(() => decryptState(JSON.stringify(modified), key));
  }
  assert.throws(() => decryptState(encrypted, randomBytes(32)));
  assert.throws(() => decryptState(JSON.stringify({ ...JSON.parse(encrypted), version: 2 }), key));
});

test('deployment URLs and constant comparisons reject empty or substituted values', () => {
  assert.equal(schedulerWebUrl(deployment), webUrl);
  assert.equal(schedulerWebUrl({entryPoints: [{entryPointType: 'WEB_APP', webApp: {
    url: 'https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec'}}]}),
    'https://script.google.com/a/macros/caraaios.com/s/test-deployment/exec');
  for (const url of ['http://script.google.com/macros/s/id/exec', 'https://evil.example/macros/s/id/exec',
    'https://script.google.com.evil.example/macros/s/id/exec', 'https://script.google.com/macros/s/id/exec?secret=1',
    'https://script.google.com/a/macros/other.example/s/id/exec',
    'https://script.google.com/a/macros/caraaios.com.evil.example/s/id/exec',
    'https://script.google.com/a/macros/caraaios.com/s/id/exec?secret=1',
    'https://script.google.com/a/macros/caraaios.com/s/id/exec#fragment',
    'https://user@script.google.com/a/macros/caraaios.com/s/id/exec',
    'https://script.google.com:444/a/macros/caraaios.com/s/id/exec']) {
    assert.throws(() => schedulerWebUrl({ entryPoints: [{ entryPointType: 'WEB_APP', webApp: { url } }] }));
  }
  assert.equal(constantEqual(proof, proof), true);
  assert.equal(constantEqual(proof, proof + 'x'), false);
  assert.equal(constantEqual('', ''), false);
  assert.equal(constantEqual(undefined, undefined), false);
});

test('bootstrap recovery reuses only the verified private deployment and preserves the original session', () => {
  const state = {email, scriptId: 'project-1', deploymentId: 'deployment-1', bootstrapVersion: 1,
    uncertainAction: 'bootstrap_deployment_response',
    pendingMutation: {method: 'POST', path: 'projects/project-1/deployments'},
    secret, launchToken: 'test-only-launch-token', oauth: {accessToken: 'test-only-token'}};
  const project = {scriptId: 'project-1', creator: {email}};
  const verified = {deploymentId: 'deployment-1', deploymentConfig: {scriptId: 'project-1', versionNumber: 1,
    manifestFileName: 'appsscript', description: 'Connexion initiale propriétaire'}, entryPoints: [{entryPointType: 'WEB_APP', webApp: {
      url: 'https://script.google.com/a/macros/caraaios.com/s/deployment-1/exec',
      entryPointConfig: {access: 'MYSELF', executeAs: 'USER_ACCESSING'}}}]};
  const original = structuredClone(state);
  const recovered = recoverBootstrapDeploymentState(state, project, verified);
  assert.deepEqual(state, original);
  const expected = {...original, bootstrapUrl: verified.entryPoints[0].webApp.url};
  delete expected.pendingMutation;
  delete expected.uncertainAction;
  assert.deepEqual(recovered, expected);
});

test('bootstrap recovery keeps the uncertainty lock for mismatched owners, resources, versions or exposure', () => {
  const initial = {state: {email, scriptId: 'project-1', deploymentId: 'deployment-1', bootstrapVersion: 1,
    uncertainAction: 'bootstrap_deployment_response',
    pendingMutation: {method: 'POST', path: 'projects/project-1/deployments'}},
    project: {scriptId: 'project-1', creator: {email}},
    deployment: {deploymentId: 'deployment-1', deploymentConfig: {scriptId: 'project-1', versionNumber: 1,
      manifestFileName: 'appsscript', description: 'Connexion initiale propriétaire'}, entryPoints: [{entryPointType: 'WEB_APP', webApp: {
        url: 'https://script.google.com/macros/s/deployment-1/exec',
        entryPointConfig: {access: 'MYSELF', executeAs: 'USER_ACCESSING'}}}]}};
  const changes = [
    (v) => {v.state.uncertainAction = 'POST projects';},
    (v) => {v.state.pendingMutation.path = 'projects/project-1/versions';},
    (v) => {v.state.email = 'other@example.com';},
    (v) => {v.state.ownerAuthorized = true;},
    (v) => {v.state.complete = true;},
    (v) => {v.project.creator.email = 'other@example.com';},
    (v) => {v.project.scriptId = 'project-2';},
    (v) => {v.deployment.deploymentId = 'deployment-2';},
    (v) => {v.deployment.deploymentConfig.scriptId = 'project-2';},
    (v) => {v.deployment.deploymentConfig.versionNumber = 2;},
    (v) => {v.deployment.deploymentConfig.description = 'unexpected deployment';},
    (v) => {v.deployment.entryPoints[0].webApp.entryPointConfig.access = 'ANYONE_ANONYMOUS';},
    (v) => {v.deployment.entryPoints[0].webApp.entryPointConfig.executeAs = 'USER_DEPLOYING';},
    (v) => {v.deployment.entryPoints[0].webApp.url = webUrl;},
  ];
  for (const change of changes) {
    const value = structuredClone(initial); change(value);
    const before = structuredClone(value.state);
    assert.throws(() => recoverBootstrapDeploymentState(value.state, value.project, value.deployment));
    assert.deepEqual(value.state, before);
  }
});
