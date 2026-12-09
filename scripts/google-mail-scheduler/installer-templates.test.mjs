import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { buildBootstrapSource, buildGoogleManifest } from "./installer-templates.mjs";

const baseSource = await readFile(new URL("./Code.gs", import.meta.url), "utf8");
const baseManifest = JSON.parse(await readFile(new URL("./appsscript.json", import.meta.url), "utf8"));
const senderEmail = "prospection@example.com";
const secret = "private-bootstrap-secret-".repeat(3);
const finishProof = 'proof&value=with+special"characters';
const finishUrl = "http://127.0.0.1:48115/finish?state=original";
const options = { baseSource, secret, senderEmail, finishUrl, finishProof };

function boot({ effectiveEmail = senderEmail, activeEmail = senderEmail, properties = {}, authorization = "NOT_REQUIRED", authorizationUrl = 'https://accounts.google.com/o/oauth2/auth?scope=gmail&prompt=consent', setupResult, setupError } = {}) {
  const values = { ...properties };
  const calls = { writes: 0, setup: 0, locks: 0, releases: 0, authorization: 0 };
  const context = vm.createContext({
    Session: {
      getEffectiveUser: () => ({ getEmail: () => effectiveEmail }),
      getActiveUser: () => ({ getEmail: () => activeEmail }),
    },
    ScriptApp: {
      AuthMode: { FULL: "FULL" },
      AuthorizationStatus: { NOT_REQUIRED: "NOT_REQUIRED" },
      getAuthorizationInfo: (mode) => {
        assert.equal(mode, "FULL");
        calls.authorization++;
        return { getAuthorizationStatus: () => authorization, getAuthorizationUrl: () => authorizationUrl };
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => Object.hasOwn(values, key) ? values[key] : null,
        setProperties: (newValues, deleteAll) => {
          assert.equal(deleteAll, false);
          calls.writes++;
          Object.assign(values, newValues);
        },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock: () => calls.locks++, releaseLock: () => calls.releases++ }) },
    HtmlService: { createHtmlOutput: (html) => html },
  });
  vm.runInContext(buildBootstrapSource(options), context);
  // Replace only setup after parsing the entire production source. Any incidental Gmail
  // draft/send operation remains unstubbed and fails the test.
  context.setupCaraaiosScheduler = () => {
    calls.setup++;
    if (setupError) throw setupError;
    return setupResult ?? { ok: true, email: senderEmail, triggerInstalled: true };
  };
  const html = context.doGet();
  return { html, calls, values, context };
}

function assertNoProof(html, { allowAuthorization = false } = {}) {
  assert.ok(!html.includes("proof="));
  assert.ok(!html.includes(finishProof));
  assert.ok(!html.includes(secret));
  if (!allowAuthorization) assert.ok(!html.includes("href="));
}

test("only the exact effective account can configure the scheduler", () => {
  for (const effectiveEmail of ["other@example.com", "", "Dorian.Labry@caraaios.com", senderEmail + " "]) {
    const result = boot({ effectiveEmail });
    assertNoProof(result.html);
    assert.equal(result.calls.writes, 0);
    assert.equal(result.calls.setup, 0);
  }
});

test("a mismatched active account cannot configure the scheduler", () => {
  const result = boot({ activeEmail: "other@example.com" });
  assertNoProof(result.html);
  assert.equal(result.calls.writes, 0);
  assert.equal(result.calls.setup, 0);
});

test("missing permissions offer only a validated Google authorization link with escaped parameters", () => {
  for (const domain of ['accounts.google.com', 'script.google.com']) {
    const authorizationUrl = `https://${domain}/authorization?scope=gmail&state=\"quoted\"`;
    const result = boot({ authorization: 'REQUIRED', authorizationUrl });
    assertNoProof(result.html, { allowAuthorization: true });
    assert.match(result.html, /target="_top"/);
    assert.ok(result.html.includes('&amp;state=&quot;quoted&quot;'));
    assert.match(result.html, /Accorder les autorisations Google/);
    assert.equal(result.calls.writes, 0);
    assert.equal(result.calls.setup, 0);
  }
  for (const authorizationUrl of ['https://evil.example/authorize', 'javascript:alert(1)', 'https://accounts.google.com.evil.example/auth',
    'https://accounts.google.com@evil.example/auth', 'http://accounts.google.com/auth', 'https://accounts.google.com/auth\ninvalid', '']) {
    const result = boot({ authorization: 'REQUIRED', authorizationUrl });
    assertNoProof(result.html);
    assert.match(result.html, /Autorisation Google incomplète/);
  }
});

test("blank active account is accepted only with the verified effective account", () => {
  const result = boot({ activeEmail: "" });
  assert.equal(result.calls.setup, 1);
  assert.match(result.html, /Terminer la connexion au CRM/);
});

test("incomplete Google authorization reveals no completion proof and creates no settings", () => {
  const result = boot({ authorization: "REQUIRED" });
  assert.match(result.html, /Autorisation Google incomplète/);
  assertNoProof(result.html, { allowAuthorization: true });
  assert.equal(result.calls.writes, 0);
  assert.equal(result.calls.setup, 0);
});

test("existing different secrets, including an empty existing value, are never overwritten", () => {
  for (const existingSecret of ["old-unrelated-secret", ""]) {
    const result = boot({ properties: { GMAIL_SCHEDULER_SECRET: existingSecret, keep: "preserved" } });
    assertNoProof(result.html);
    assert.equal(result.values.GMAIL_SCHEDULER_SECRET, existingSecret);
    assert.equal(result.values.keep, "preserved");
    assert.equal(result.calls.writes, 0);
    assert.equal(result.calls.setup, 0);
    assert.equal(result.calls.locks, result.calls.releases);
  }
});

test("existing different configured sender is not overwritten", () => {
  const result = boot({ properties: { SCHEDULER_SENDER_EMAIL: "other@example.com" } });
  assertNoProof(result.html);
  assert.equal(result.calls.writes, 0);
  assert.equal(result.calls.setup, 0);
});

test("only successful setup with expected sender and installed trigger reveals the completion link", () => {
  for (const setupResult of [
    { ok: false, email: senderEmail, triggerInstalled: true },
    { ok: true, email: "other@example.com", triggerInstalled: true },
    { ok: true, email: senderEmail, triggerInstalled: false },
    {},
  ]) {
    const result = boot({ setupResult });
    assertNoProof(result.html);
    assert.equal(result.calls.setup, 1);
  }
  const failed = boot({ setupError: new Error(secret + finishProof) });
  assertNoProof(failed.html);
});

test("correct account configures the private properties and receives an encoded loopback link", () => {
  const result = boot({ properties: { keep: "preserved" } });
  assert.equal(result.values.GMAIL_SCHEDULER_SECRET, secret);
  assert.equal(result.values.SCHEDULER_SENDER_EMAIL, senderEmail);
  assert.equal(result.values.keep, "preserved");
  assert.equal(result.calls.setup, 1);
  assert.equal(result.calls.authorization, 1);
  assert.equal(result.calls.locks, result.calls.releases);
  assert.match(result.html, /target="_top"/);
  assert.match(result.html, /rel="noreferrer"/);
  assert.ok(!result.html.includes(secret));
  const href = /href="([^"]+)"/.exec(result.html)[1].replaceAll("&amp;", "&");
  const callback = new URL(href);
  assert.equal(callback.origin, new URL(finishUrl).origin);
  assert.equal(callback.searchParams.get("state"), "original");
  assert.equal(callback.searchParams.get("proof"), finishProof);
});

test("reopening bootstrap with the same secret is idempotent", () => {
  const result = boot({ properties: { GMAIL_SCHEDULER_SECRET: secret, SCHEDULER_SENDER_EMAIL: senderEmail } });
  assert.equal(result.calls.setup, 1);
  assert.match(result.html, /Terminer la connexion au CRM/);
});

test("bootstrap preserves original POST implementation and renames exactly one GET", () => {
  const source = buildBootstrapSource(options);
  assert.equal((source.match(/^function doGet\(/gm) || []).length, 1);
  assert.equal((source.match(/^function schedulerDefaultGet_\(/gm) || []).length, 1);
  assert.ok(source.startsWith(baseSource.replace("function doGet()", "function schedulerDefaultGet_()")));
  assert.throws(() => buildBootstrapSource({ ...options, baseSource: "function missing() {}" }));
  assert.throws(() => buildBootstrapSource({ ...options, baseSource: baseSource + "\nfunction doGet() {}" }));
});

test("bootstrap refuses nonlocal or active-content callbacks", () => {
  for (const url of ["https://example.com/finish", "javascript:alert(1)", "http://localhost.evil.com/finish", "http://user:pass@127.0.0.1/finish", "http://127.0.0.1/finish#fragment"]) {
    assert.throws(() => buildBootstrapSource({ ...options, finishUrl: url }));
  }
});

test("manifests keep all scopes and metadata, without mutating their source", () => {
  const original = structuredClone(baseManifest);
  const bootstrap = buildGoogleManifest(baseManifest, true);
  assert.deepEqual(bootstrap.webapp, { executeAs: "USER_ACCESSING", access: "MYSELF" });
  assert.deepEqual(bootstrap.oauthScopes, baseManifest.oauthScopes);
  const final = buildGoogleManifest(bootstrap, false);
  assert.deepEqual(final, original);
  assert.deepEqual(baseManifest, original);
  assert.deepEqual(bootstrap.webapp, { executeAs: "USER_ACCESSING", access: "MYSELF" });
  final.oauthScopes.push("not-persisted");
  assert.deepEqual(baseManifest, original);
});
