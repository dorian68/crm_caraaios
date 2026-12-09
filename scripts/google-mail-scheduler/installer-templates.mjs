/** Build the temporary, owner-only authorization page used by the local installer. */
export function buildBootstrapSource({ baseSource, secret, senderEmail, finishUrl, finishProof }) {
  if (typeof baseSource !== "string" || !baseSource.trim()) throw new Error("Scheduler source is required.");
  if (typeof secret !== "string" || secret.length < 32) throw new Error("A scheduler secret of at least 32 characters is required.");
  if (typeof senderEmail !== "string" || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(senderEmail)) {
    throw new Error("A valid sender email is required.");
  }
  if (typeof finishProof !== "string" || !finishProof.length) throw new Error("A completion proof is required.");
  const callback = new URL(finishUrl);
  if (callback.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(callback.hostname) ||
      callback.username || callback.password || callback.hash) {
    throw new Error("The completion URL must be a local HTTP callback.");
  }
  callback.searchParams.set("proof", finishProof);

  const getDeclaration = /^[ \t]*function[ \t]+doGet[ \t]*\([ \t]*\)[ \t]*\{/gm;
  if ([...baseSource.matchAll(getDeclaration)].length !== 1 || /\bschedulerDefaultGet_\b/.test(baseSource)) {
    throw new Error("Expected exactly one original scheduler doGet function.");
  }
  const preservedSource = baseSource.replace(getDeclaration, (declaration) => declaration.replace("doGet", "schedulerDefaultGet_"));
  const successHtml = '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connexion du CRM</title></head>' +
    '<body><main><h1>Compte Google connecté</h1><p>La programmation des envois est autorisée. Termine la connexion au CRM.</p>' +
    '<p><a target="_top" rel="noreferrer" href="' + escapeHtml(callback.href) + '">Terminer la connexion au CRM</a></p></main></body></html>';
  const failureHtml = '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connexion du CRM</title></head>' +
    '<body><main><h1>Connexion non terminée</h1><p>Impossible de terminer la configuration avec ce compte Google. ' +
    'Reviens à la procédure de connexion du CRM.</p></main></body></html>';
  const authorizationHtml = '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Autorisation Google</title></head>' +
    '<body><main><h1>Autorisation Google incomplète</h1><p>Les autorisations nécessaires à la programmation ' +
    'des envois n’ont pas toutes été accordées. Reprends la procédure de connexion du CRM.</p></main></body></html>';

  return preservedSource + `

/** Temporary owner-only bootstrap. Removed before the final public HMAC deployment. */
function doGet() {
  try {
    var expectedSender = ${jsLiteral(senderEmail)};
    var actualSender = String(Session.getEffectiveUser().getEmail() || '');
    if (actualSender !== expectedSender) throw new Error('BOOTSTRAP_ACCOUNT_MISMATCH');
    if (typeof Session.getActiveUser === 'function') {
      var activeUser = Session.getActiveUser();
      var activeEmail = activeUser && typeof activeUser.getEmail === 'function' ? String(activeUser.getEmail() || '') : '';
      if (activeEmail && activeEmail !== expectedSender) throw new Error('BOOTSTRAP_ACCOUNT_MISMATCH');
    }
    var authorization = ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL);
    if (authorization.getAuthorizationStatus() !== ScriptApp.AuthorizationStatus.NOT_REQUIRED) {
      var authorizationPage = ${jsLiteral(authorizationHtml)};
      var authorizationUrl = String(authorization.getAuthorizationUrl() || '');
      if (/^https:\\/\\/(?:accounts|script)\\.google\\.com\\/[^\\s]*$/.test(authorizationUrl)) {
        var safeAuthorizationUrl = authorizationUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
          .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;');
        authorizationPage = authorizationPage.replace('</main>', '<p><a target="_top" rel="noreferrer" href="' +
          safeAuthorizationUrl + '">Accorder les autorisations Google</a></p></main>');
      }
      return HtmlService.createHtmlOutput(authorizationPage);
    }
    var bootstrapSecret = ${jsLiteral(secret)};
    var properties = PropertiesService.getScriptProperties();
    var bootstrapLock = LockService.getScriptLock();
    bootstrapLock.waitLock(20000);
    try {
      var existingSecret = properties.getProperty('GMAIL_SCHEDULER_SECRET');
      var existingSender = properties.getProperty('SCHEDULER_SENDER_EMAIL');
      if (existingSecret !== null && existingSecret !== bootstrapSecret) throw new Error('BOOTSTRAP_CONFIGURATION_CONFLICT');
      if (existingSender !== null && existingSender !== expectedSender) throw new Error('BOOTSTRAP_CONFIGURATION_CONFLICT');
      properties.setProperties({GMAIL_SCHEDULER_SECRET: bootstrapSecret, SCHEDULER_SENDER_EMAIL: expectedSender}, false);
    } finally {
      bootstrapLock.releaseLock();
    }
    var result = setupCaraaiosScheduler();
    if (!result || result.ok !== true || result.email !== expectedSender || result.triggerInstalled !== true) {
      throw new Error('BOOTSTRAP_SETUP_INCOMPLETE');
    }
    return HtmlService.createHtmlOutput(${jsLiteral(successHtml)});
  } catch (error) {
    return HtmlService.createHtmlOutput(${jsLiteral(failureHtml)});
  }
}
`;
}

/** Preserve scheduler metadata/scopes while changing only web app execution policy. */
export function buildGoogleManifest(baseManifest, bootstrap) {
  if (!baseManifest || typeof baseManifest !== "object" || Array.isArray(baseManifest) || typeof bootstrap !== "boolean") {
    throw new Error("A manifest object and bootstrap boolean are required.");
  }
  const manifest = JSON.parse(JSON.stringify(baseManifest));
  manifest.webapp = {
    ...manifest.webapp,
    executeAs: bootstrap ? "USER_ACCESSING" : "USER_DEPLOYING",
    access: bootstrap ? "MYSELF" : "ANYONE_ANONYMOUS",
  };
  return manifest;
}

function jsLiteral(value) {
  return JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&#39;");
}
