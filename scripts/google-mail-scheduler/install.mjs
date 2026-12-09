import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBootstrapSource, buildGoogleManifest } from './installer-templates.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const EXPECTED_EMAIL = process.env.GMAIL_SCHEDULER_SENDER_EMAIL?.trim().toLowerCase() || 'prospection@example.com';
const SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/script.projects', 'https://www.googleapis.com/auth/script.deployments'];
const REDIRECT = 'http://localhost:34873/oauth2callback';
const ORIGIN = new URL(REDIRECT).origin;
const PRIVATE_DIR = resolve(ROOT, 'data/private/gmail-scheduler-installer');
const DEFAULT_CLIENT = resolve(PRIVATE_DIR, 'google-oauth-client.caraaios.json');
const ENV_PATH = resolve(ROOT, 'apps/web/.env.local');
const SESSION_PATH = resolve(PRIVATE_DIR, 'session.encrypted.json');

class InstallerConfigurationError extends Error {}

export function validateInstallerClient(config) {
  const client = config?.web;
  if (!client || ['project_id', 'client_id', 'client_secret'].some((key) => typeof client[key] !== 'string' || !client[key].trim()))
    throw new InstallerConfigurationError('Le fichier OAuth Caraaios doit contenir un client Web avec project_id, client_id et client_secret. Aucun client existant ne sera utilisé en remplacement.');
  if (client.project_id.trim().toLowerCase() === 'libertyrider' || client.client_id.trim().startsWith('24229703652-'))
    throw new InstallerConfigurationError('Le client OAuth Liberty Rider est interdit pour cette installation. Crée un client Web dans le nouveau projet Google Cloud Caraaios.');
  if (!Array.isArray(client.redirect_uris) || !client.redirect_uris.includes(REDIRECT))
    throw new InstallerConfigurationError(`Le client OAuth Web Caraaios doit autoriser exactement cette adresse de retour : ${REDIRECT}.`);
  return client;
}

export function bindInstallerClient(state, client) {
  if (Object.hasOwn(state, 'oauthClientId')) {
    if (state.oauthClientId !== client.client_id)
      throw new InstallerConfigurationError('La session locale appartient à un autre client OAuth. Elle a été conservée sans modification. Une vérification explicite de ses autorisations et ressources Google est nécessaire avant de changer de client.');
    return state;
  }
  const googleStateFields = ['oauth', 'email', 'scriptId', 'deploymentId', 'pendingMutation', 'uncertainAction',
    'bootstrapVersion', 'bootstrapUrl', 'finalVersion', 'finalUrl', 'ownerAuthorized', 'complete', 'health', 'completedAt'];
  if (googleStateFields.some((key) => Object.hasOwn(state, key)))
    throw new InstallerConfigurationError('La session locale existante contient une autorisation ou une opération Google sans client OAuth identifié. Elle a été conservée sans modification. Vérifie ses ressources Google avant de la rattacher au nouveau projet Caraaios.');
  return {...state, oauthClientId: client.client_id};
}

export function constantEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}

export function envValue(source, key) {
  const line = source.split(/\r?\n/).find((value) => value.trimStart().startsWith(`${key}=`));
  if (!line) return '';
  let value = line.trimStart().slice(key.length + 1).trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value.replace(/\s+#.*$/, '').trim();
}

export function replaceEnvValues(source, values) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const rows = source.split(/\r?\n/);
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key) || /[\r\n]/.test(value)) throw new Error('Invalid environment setting.');
    const matching = rows.map((line, index) => line.trimStart().startsWith(`${key}=`) ? index : -1).filter((index) => index >= 0);
    const replacement = `${key}=${JSON.stringify(value)}`;
    if (matching.length) {
      rows[matching[0]] = replacement;
      for (const index of matching.slice(1).reverse()) rows.splice(index, 1);
    } else {
      if (rows.at(-1) === '') rows.pop();
      rows.push(replacement, '');
    }
  }
  return rows.join(newline);
}

export function encryptState(state, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(state), 'utf8'), cipher.final()]);
  return JSON.stringify({version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64')});
}

export function decryptState(serialized, key) {
  const value = JSON.parse(serialized);
  if (value.version !== 1) throw new Error('Unknown setup session version.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value.body, 'base64')), decipher.final()]).toString('utf8'));
}

export function validateGoogleIdentity(user, scopes) {
  if (user.email_verified !== true || user.email?.toLowerCase() !== EXPECTED_EMAIL) throw new Error(`Choisis le compte ${EXPECTED_EMAIL} pour cette installation.`);
  const granted = new Set((scopes || '').split(' '));
  if (!SCOPES.filter((scope) => scope.startsWith('https:')).every((scope) => granted.has(scope)))
    throw new Error('Google doit autoriser la création et le déploiement du script pour poursuivre.');
}

export function schedulerWebUrl(deployment) {
  const entry = deployment.entryPoints?.find((item) => item.entryPointType === 'WEB_APP');
  const url = entry?.webApp?.url;
  if (typeof url !== 'string' || !/^https:\/\/script\.google\.com\/(?:macros\/s|a\/macros\/caraaios\.com\/s)\/[A-Za-z0-9_-]+\/exec$/.test(url))
    throw new Error('Google n’a pas renvoyé une adresse de déploiement valide.');
  return url;
}

/** Resolve only an already-created bootstrap deployment after an authenticated Google GET. */
export function recoverBootstrapDeploymentState(state, project, deployment) {
  const pending = state.pendingMutation;
  const entry = deployment.entryPoints?.find((item) => item.entryPointType === 'WEB_APP');
  if (state.uncertainAction !== 'bootstrap_deployment_response' ||
      !state.scriptId || !state.deploymentId || state.bootstrapUrl || state.finalVersion || state.finalUrl ||
      state.complete || state.ownerAuthorized || state.health || state.email?.toLowerCase() !== EXPECTED_EMAIL ||
      !Number.isSafeInteger(state.bootstrapVersion) || state.bootstrapVersion < 1 ||
      pending?.method !== 'POST' || pending.path !== `projects/${state.scriptId}/deployments` ||
      project.scriptId !== state.scriptId || project.creator?.email?.toLowerCase() !== EXPECTED_EMAIL ||
      deployment.deploymentId !== state.deploymentId ||
      deployment.deploymentConfig?.scriptId !== state.scriptId ||
      deployment.deploymentConfig?.versionNumber !== state.bootstrapVersion ||
      deployment.deploymentConfig?.manifestFileName !== 'appsscript' ||
      deployment.deploymentConfig?.description !== 'Connexion initiale propriétaire' ||
      deployment.entryPoints?.filter((item) => item.entryPointType === 'WEB_APP').length !== 1 ||
      entry?.webApp?.entryPointConfig?.access !== 'MYSELF' ||
      entry.webApp.entryPointConfig.executeAs !== 'USER_ACCESSING')
    throw new Error('Le déploiement existant ne correspond pas à la reprise privée attendue. La session est conservée.');
  const url = schedulerWebUrl(deployment);
  if (new URL(url).pathname.split('/').at(-2) !== state.deploymentId)
    throw new Error('L’adresse Google ne correspond pas au déploiement vérifié. La session est conservée.');
  const recovered = {...state, bootstrapUrl: url};
  delete recovered.pendingMutation;
  delete recovered.uncertainAction;
  return recovered;
}

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));

export function page(title, content) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} · Caraaios</title><style>body{margin:0;background:#f5f7fa;color:#162235;font:16px/1.6 system-ui,sans-serif}main{max-width:620px;margin:8vh auto;padding:32px;background:white;border:1px solid #dce3ec;border-radius:20px;box-shadow:0 16px 50px #12233a0a}h1{font-size:29px;line-height:1.2;margin:16px 0}p{color:#4d5b70}a,button{color:#fff;background:#184cde;border:0;border-radius:10px;padding:13px 19px;display:inline-block;font:600 16px system-ui;cursor:pointer;text-decoration:none}.muted{font-size:13px;color:#65748c}.label{font-weight:700;font-size:12px;letter-spacing:.09em;color:#184cde;text-transform:uppercase}a.secondary{color:#184cde;background:#edf2ff;margin-top:12px}code{overflow-wrap:anywhere}@media(max-width:700px){main{margin:20px 12px;padding:24px}}</style></head><body><main><div class="label">Caraaios · Programmation des e-mails</div><h1>${escapeHtml(title)}</h1>${content}</main></body></html>`;
}

export function installerResponseHeaders() {
  return {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com; base-uri 'none'; frame-ancestors 'none'"};
}

export function canonicalInstallerRedirect(host, requestUrl) {
  if (host !== '127.0.0.1:34873') return null;
  const url = new URL(requestUrl, ORIGIN);
  return `${ORIGIN}${url.pathname}${url.search}`;
}

class GoogleApiError extends Error {
  constructor(status, description) {
    super(description);
    this.status = status;
  }
}

export class Installer {
  constructor({client, key, state, save, source, manifest, fetchImpl = fetch, writeEnvironment}) {
    Object.assign(this, {client, key, state, save, source, manifest, fetchImpl, writeEnvironment});
    this.oauth = null;
    this.busy = false;
  }

  async persist() { await this.save(this.state); }

  authorizationUrl() {
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    this.oauth = {state, verifier, expiresAt: Date.now() + 20 * 60_000};
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({client_id: this.client.client_id, redirect_uri: REDIRECT, response_type: 'code',
      scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', login_hint: EXPECTED_EMAIL,
      state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256'}).toString();
    return url.toString();
  }

  async acceptAuthorization(params) {
    if (!this.oauth || this.oauth.expiresAt < Date.now() || !constantEqual(params.get('state'), this.oauth.state))
      throw new Error('Cette autorisation a expiré. Reviens à la page de connexion.');
    const verifier = this.oauth.verifier;
    this.oauth = null;
    if (params.get('error') || !params.get('code')) throw new Error('L’autorisation Google n’a pas été accordée.');
    const response = await this.fetchImpl('https://oauth2.googleapis.com/token', {method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'}, signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({grant_type: 'authorization_code', code: params.get('code'), code_verifier: verifier,
        client_id: this.client.client_id, client_secret: this.client.client_secret, redirect_uri: REDIRECT})});
    const tokens = await response.json();
    if (!response.ok || !tokens.access_token) throw new Error('Google n’a pas confirmé la connexion. Relance l’autorisation.');
    const profileResponse = await this.fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: {Authorization: `Bearer ${tokens.access_token}`}, signal: AbortSignal.timeout(15_000)});
    if (!profileResponse.ok) throw new Error('Le compte Google n’a pas pu être vérifié.');
    validateGoogleIdentity(await profileResponse.json(), tokens.scope);
    this.state.oauth = {accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + Math.max(60, Number(tokens.expires_in) || 3600) * 1000};
    this.state.email = EXPECTED_EMAIL;
    await this.persist();
  }

  async accessToken() {
    const saved = this.state.oauth;
    if (!saved) throw new Error('Connecte Google pour poursuivre l’installation.');
    if (saved.expiresAt > Date.now() + 30_000) return saved.accessToken;
    if (!saved.refreshToken) throw new Error('La connexion a expiré. Relance l’autorisation Google.');
    const response = await this.fetchImpl('https://oauth2.googleapis.com/token', {method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'}, signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({grant_type: 'refresh_token', refresh_token: saved.refreshToken,
        client_id: this.client.client_id, client_secret: this.client.client_secret})});
    const tokens = await response.json();
    if (!response.ok || !tokens.access_token) throw new Error('La connexion a expiré. Relance l’autorisation Google.');
    saved.accessToken = tokens.access_token;
    saved.expiresAt = Date.now() + (Number(tokens.expires_in) || 3600) * 1000;
    await this.persist();
    return saved.accessToken;
  }

  async api(path, {method = 'GET', body, ambiguousMutation = false} = {}) {
    const accessToken = await this.accessToken();
    if (ambiguousMutation) {
      if (this.state.pendingMutation) throw new Error('Une création Google reste à vérifier avant de poursuivre.');
      this.state.pendingMutation = {method, path, startedAt: new Date().toISOString()};
      await this.persist();
    }
    let response;
    try {
      response = await this.fetchImpl(`https://script.googleapis.com/v1/${path}`, {method,
        headers: {Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json'},
        ...(body ? {body: JSON.stringify(body)} : {}), signal: AbortSignal.timeout(30_000)});
    } catch {
      if (ambiguousMutation) {
        this.state.uncertainAction = `${method} ${path}`;
        await this.persist();
      }
      throw new Error('Google n’a pas confirmé cette opération. L’installation est arrêtée pour éviter de créer un doublon.');
    }
    let result;
    try { result = await response.json(); }
    catch {
      if (ambiguousMutation) {this.state.uncertainAction = `${method} ${path}`; await this.persist();}
      throw new Error('La réponse Google est illisible. Vérification nécessaire avant de poursuivre.');
    }
    if (!response.ok) {
      if (ambiguousMutation) {
        if (response.status >= 500 || response.status === 408) this.state.uncertainAction = `${method} ${path}`;
        else delete this.state.pendingMutation;
        await this.persist();
      }
      // Google error descriptions are intentionally not logged: an API error can echo uploaded source.
      throw new GoogleApiError(response.status, response.status === 403
        ? 'Google refuse l’accès à Apps Script. Vérifie que l’API Apps Script est activée pour ce compte et que les autorisations demandées sont cochées.'
        : `Google a refusé l’opération (code ${response.status}).`);
    }
    return result;
  }

  files(bootstrap) {
    return [{name: 'Code', type: 'SERVER_JS', source: bootstrap ? buildBootstrapSource({baseSource: this.source,
      secret: this.state.secret, senderEmail: EXPECTED_EMAIL, finishUrl: `${ORIGIN}/finish`, finishProof: this.state.finishProof}) : this.source},
    {name: 'appsscript', type: 'JSON', source: JSON.stringify(buildGoogleManifest(this.manifest, bootstrap))}];
  }

  async prepare() {
    if (this.state.uncertainAction || this.state.pendingMutation) throw new Error('Une opération Google reste à vérifier. Aucun nouveau projet ne sera créé automatiquement.');
    if (this.state.complete) return;
    if (!this.state.scriptId) {
      const project = await this.api('projects', {method: 'POST', body: {title: 'Caraaios — Envois CRM J+1 08h'}, ambiguousMutation: true});
      if (typeof project.scriptId === 'string' && project.scriptId) this.state.scriptId = project.scriptId;
      if (!project.scriptId || project.creator?.email?.toLowerCase() !== EXPECTED_EMAIL) {
        this.state.uncertainAction = 'project_identity';
        await this.persist();
        throw new Error('Le propriétaire du nouveau projet n’a pas pu être vérifié.');
      }
      this.state.scriptId = project.scriptId;
      delete this.state.pendingMutation;
      await this.persist();
    }
    if (this.state.bootstrapUrl) return;
    await this.api(`projects/${this.state.scriptId}/content`, {method: 'PUT', body: {files: this.files(true)}});
    if (!this.state.bootstrapVersion) {
      const version = await this.api(`projects/${this.state.scriptId}/versions`, {method: 'POST',
        body: {description: 'Autorisation initiale privée Caraaios'}, ambiguousMutation: true});
      if (!Number.isSafeInteger(version.versionNumber) || version.versionNumber < 1) {
        this.state.uncertainAction = 'bootstrap_version_response';
        await this.persist();
        throw new Error('La version Google créée doit être vérifiée avant de poursuivre.');
      }
      this.state.bootstrapVersion = version.versionNumber;
      delete this.state.pendingMutation;
      await this.persist();
    }
    const deployment = await this.api(`projects/${this.state.scriptId}/deployments`, {method: 'POST',
      body: {versionNumber: this.state.bootstrapVersion, manifestFileName: 'appsscript', description: 'Connexion initiale propriétaire'}, ambiguousMutation: true});
    try {
      if (typeof deployment.deploymentId !== 'string' || !deployment.deploymentId) throw new Error('Missing deployment ID.');
      this.state.deploymentId = deployment.deploymentId;
      this.state.bootstrapUrl = schedulerWebUrl(deployment);
    } catch {
      this.state.uncertainAction = 'bootstrap_deployment_response';
      await this.persist();
      throw new Error('Le déploiement Google créé doit être vérifié avant de poursuivre.');
    }
    delete this.state.pendingMutation;
    await this.persist();
  }

  async health() {
    const request = {version: 1, action: 'health', nonce: randomUUID(), timestamp: Date.now(), payload: {senderEmail: EXPECTED_EMAIL}};
    request.signature = createHmac('sha256', this.state.secret).update(JSON.stringify([
      request.version, request.action, request.nonce, request.timestamp, request.payload])).digest('hex');
    const response = await this.fetchImpl(this.state.finalUrl, {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(request), signal: AbortSignal.timeout(25_000)});
    let result;
    try {result = await response.json();} catch {throw new Error('L’autorisation du script Google doit encore être vérifiée. La connexion CRM reste désactivée.');}
    if (!response.ok || result.ok !== true || result.email?.toLowerCase() !== EXPECTED_EMAIL || result.timeZone !== 'Europe/Paris' || result.triggerInstalled !== true)
      throw new Error('Le service Google n’a pas confirmé le compte, le fuseau horaire et le déclencheur. La connexion CRM reste désactivée.');
    return {email: result.email, timeZone: result.timeZone, triggerInstalled: result.triggerInstalled, quotaRemaining: result.quotaRemaining};
  }

  async finish(proof) {
    if (this.state.complete) return;
    if (!constantEqual(proof, this.state.finishProof) || !this.state.deploymentId || !this.state.scriptId)
      throw new Error('Le retour Google n’a pas pu être vérifié. Termine d’abord l’autorisation du script.');
    if (this.state.uncertainAction || this.state.pendingMutation) throw new Error('Une opération Google reste à vérifier avant de poursuivre.');
    this.state.ownerAuthorized = true;
    await this.persist();
    await this.api(`projects/${this.state.scriptId}/content`, {method: 'PUT', body: {files: this.files(false)}});
    if (!this.state.finalVersion) {
      const version = await this.api(`projects/${this.state.scriptId}/versions`, {method: 'POST',
        body: {description: 'Programmation CRM activée après autorisation propriétaire'}, ambiguousMutation: true});
      if (!Number.isSafeInteger(version.versionNumber) || version.versionNumber < 1) {
        this.state.uncertainAction = 'final_version_response';
        await this.persist();
        throw new Error('La version finale Google doit être vérifiée avant de poursuivre.');
      }
      this.state.finalVersion = version.versionNumber;
      delete this.state.pendingMutation;
      await this.persist();
    }
    const deployment = await this.api(`projects/${this.state.scriptId}/deployments/${this.state.deploymentId}`, {method: 'PUT',
      body: {deploymentConfig: {scriptId: this.state.scriptId, versionNumber: this.state.finalVersion,
        manifestFileName: 'appsscript', description: 'Caraaios — Programmation des e-mails validés'}}});
    this.state.finalUrl = schedulerWebUrl(deployment);
    await this.persist();
    this.state.health = await this.health();
    await this.writeEnvironment(this.state.finalUrl, this.state.secret);
    this.state.complete = true;
    this.state.completedAt = new Date().toISOString();
    delete this.state.oauth;
    delete this.state.finishProof;
    await this.persist();
  }
}

async function main() {
  const envText = await readFile(ENV_PATH, 'utf8');
  const encryptionSecret = envValue(envText, 'GMAIL_TOKEN_ENCRYPTION_KEY') || envValue(envText, 'ADMIN_SESSION_SECRET');
  if (!encryptionSecret) throw new Error('La clé locale de chiffrement Gmail est absente.');
  const key = createHash('sha256').update(encryptionSecret).digest();
  let config;
  try {
    config = JSON.parse(await readFile(process.env.GMAIL_SCHEDULER_OAUTH_CLIENT_FILE || process.env.GOOGLE_OAUTH_CLIENT_FILE || DEFAULT_CLIENT, 'utf8'));
  } catch (error) {
    throw new InstallerConfigurationError(error.code === 'ENOENT'
      ? `Le fichier OAuth Caraaios est absent. Place le client Web du nouveau projet Google Cloud dans ${DEFAULT_CLIENT}, ou définis GMAIL_SCHEDULER_OAUTH_CLIENT_FILE. Aucun ancien client ne sera réutilisé.`
      : 'Le fichier OAuth Caraaios ne peut pas être lu comme JSON. Vérifie le fichier privé configuré sans afficher son contenu.');
  }
  const client = validateInstallerClient(config);
  await mkdir(PRIVATE_DIR, {recursive: true});
  let state;
  try {state = decryptState(await readFile(SESSION_PATH, 'utf8'), key);}
  catch (error) {if (error.code !== 'ENOENT') throw new Error('La session locale existante ne peut pas être lue. Elle a été conservée.');}
  state ||= {version: 1, createdAt: new Date().toISOString(), launchToken: randomBytes(32).toString('base64url'),
    secret: randomBytes(48).toString('base64url'), finishProof: randomBytes(32).toString('base64url')};
  state = bindInstallerClient(state, client);
  const save = async (value) => {
    const temporary = `${SESSION_PATH}.tmp`;
    await writeFile(temporary, encryptState(value, key), {mode: 0o600});
    await rename(temporary, SESSION_PATH);
  };
  const installer = new Installer({client, key, state, save,
    source: await readFile(resolve(HERE, 'Code.gs'), 'utf8'), manifest: JSON.parse(await readFile(resolve(HERE, 'appsscript.json'), 'utf8')),
    writeEnvironment: async (url, secret) => {
      const current = await readFile(ENV_PATH, 'utf8');
      await writeFile(resolve(PRIVATE_DIR, 'environment.before.encrypted.json'), encryptState({source: current}, key), {mode: 0o600});
      const updated = replaceEnvValues(current, {GMAIL_SCHEDULER_WEBAPP_URL: url, GMAIL_SCHEDULER_SECRET: secret});
      const temporary = resolve(dirname(ENV_PATH), `.codex-scheduler-env-${randomUUID()}.tmp`);
      await writeFile(temporary, updated, {mode: 0o600});
      await rename(temporary, ENV_PATH);
    }});
  await installer.persist();
  const setupPath = `/setup/${state.launchToken}`;
  const form = (path, label) => `<form method="post" action="${path}"><input type="hidden" name="token" value="${escapeHtml(state.launchToken)}"><button>${escapeHtml(label)}</button></form>`;
  const finished = () => page('La programmation Google est connectée', `<p>Les prochains swipes programmeront les e-mails pour <strong>le lendemain à 8 h, heure de Paris</strong>, depuis <strong>${EXPECTED_EMAIL}</strong>.</p><p>Le service Google et son déclencheur ont été vérifiés. Aucun e-mail n’a été envoyé pendant cette installation.</p><a href="http://127.0.0.1:3000/prospects?workspace=tracking&amp;crmView=emails&amp;crmLimit=25">Revenir au suivi commercial</a>`);
  const ready = () => state.complete ? finished() : state.ownerAuthorized
    ? page('Vérifier la connexion Google', `<p>Le compte a autorisé le script. Il reste à vérifier le service Google puis à activer le CRM.</p>${form('/finalize', 'Finaliser la connexion')}<p class="muted">Si Google indique que la connexion a expiré :</p>${form('/connect', 'Renouveler la connexion Google')}`)
    : state.bootstrapUrl
    ? page('Autoriser la programmation dans Google', `<p>Le script est créé dans ton compte. Ouvre-le pour autoriser Gmail et installer le déclencheur, puis utilise son bouton <strong>Terminer la connexion au CRM</strong>.</p><a href="${escapeHtml(state.bootstrapUrl)}">Autoriser le script Google</a><p class="muted">Compte attendu : ${EXPECTED_EMAIL}. Aucun e-mail n’est envoyé lors de cette étape.</p><p class="muted">Si Google indique que la connexion a expiré :</p>${form('/connect', 'Renouveler la connexion Google')}`)
    : page('Connecter la programmation Google', `<p>Chaque swipe validera un envoi pour <strong>J+1 à 8 h, heure de Paris</strong>.</p><p>Connecte <strong>${EXPECTED_EMAIL}</strong>. Cet assistant créera le script et configurera le CRM automatiquement.</p>${form('/connect', 'Continuer avec Google')}<p class="muted">Google demandera d’abord l’autorisation de créer et déployer le script, puis l’autorisation Gmail propre à ce script.</p>`);
  const server = createServer(async (request, response) => {
    const headers = installerResponseHeaders();
    const send = (status, body) => {response.writeHead(status, headers); response.end(body);};
    if (!['localhost:34873', '127.0.0.1:34873'].includes(request.headers.host || '')) return send(400, 'Adresse locale invalide.');
    const canonicalUrl = request.method === 'GET' ? canonicalInstallerRedirect(request.headers.host, request.url) : null;
    if (canonicalUrl) {response.writeHead(303, {...headers, Location: canonicalUrl}); return response.end();}
    const url = new URL(request.url, ORIGIN);
    const post = request.method === 'POST';
    try {
      if (request.method === 'GET' && url.pathname === setupPath) return send(200, ready());
      if (request.method === 'GET' && url.pathname === '/favicon.ico') {response.writeHead(204); return response.end();}
      if (post && ['/connect', '/continue', '/finalize'].includes(url.pathname)) {
        if (request.headers.origin !== ORIGIN) return send(403, 'Origine refusée.');
        let body = '';
        for await (const chunk of request) {body += chunk; if (body.length > 4096) return send(413, 'Requête trop longue.');}
        if (!constantEqual(new URLSearchParams(body).get('token'), state.launchToken)) return send(403, 'Session invalide.');
        if (installer.busy) return send(409, page('Connexion en cours', '<p>Une opération Google est déjà en cours.</p>'));
        if (state.complete) return send(200, finished());
        if (url.pathname === '/connect') {response.writeHead(303, {...headers, Location: installer.authorizationUrl()}); return response.end();}
        installer.busy = true;
        try {
          if (url.pathname === '/finalize') {
            if (!state.ownerAuthorized) return send(403, 'L’autorisation du script reste nécessaire.');
            await installer.finish(state.finishProof);
            console.log(JSON.stringify({event: 'scheduler_connected', email: EXPECTED_EMAIL, health: state.health, completedAt: state.completedAt}));
          } else await installer.prepare();
          return send(200, ready());
        } finally {installer.busy = false;}
      }
      if (request.method === 'GET' && url.pathname === '/oauth2callback') {
        if (installer.busy) return send(409, 'Une autorisation est déjà en cours.');
        installer.busy = true;
        try {await installer.acceptAuthorization(url.searchParams); await installer.prepare(); return send(200, ready());}
        finally {installer.busy = false;}
      }
      if (request.method === 'GET' && url.pathname === '/finish') {
        if (state.complete) return send(200, finished());
        if (!constantEqual(url.searchParams.get('proof'), state.finishProof)) return send(403, 'Retour Google invalide.');
        if (installer.busy) return send(409, 'Finalisation déjà en cours.');
        installer.busy = true;
        try {
          await installer.finish(url.searchParams.get('proof'));
          console.log(JSON.stringify({event: 'scheduler_connected', email: EXPECTED_EMAIL, health: state.health, completedAt: state.completedAt}));
          return send(200, finished());
        } finally {installer.busy = false;}
      }
      return send(404, page('Session privée', '<p>Utilise le lien de connexion fourni dans la conversation.</p>'));
    } catch (error) {
      console.error(JSON.stringify({event: 'setup_waiting', status: error.status || null, stage: state.finalUrl ? 'health' : state.bootstrapUrl ? 'bootstrap' : state.scriptId ? 'deployment' : 'authorization'}));
      const knownError = error instanceof GoogleApiError || error.constructor === Error;
      const message = knownError && !/access_token|refresh_token|client_secret/i.test(error.message) ? error.message : 'L’installation doit être reprise après vérification de la connexion Google.';
      const apiHelp = error.status === 403 ? '<p><a class="secondary" href="https://script.google.com/home/usersettings" target="_blank" rel="noreferrer">Vérifier l’accès à l’API Apps Script</a></p>' : '';
      return send(400, page('Une étape Google reste à terminer', `<p>${escapeHtml(message)}</p>${apiHelp}${state.oauth && !state.bootstrapUrl && !state.uncertainAction ? form('/continue', 'Reprendre l’installation') : ''}<p><a class="secondary" href="${setupPath}">Revenir à la connexion</a></p>`));
    }
  });
  await new Promise((resolve, reject) => {server.once('error', reject); server.listen(34873, '127.0.0.1', resolve);});
  console.log(JSON.stringify({event: 'installer_ready', url: `${ORIGIN}${setupPath}`, connected: Boolean(state.complete)}));
  server.on('error', () => {console.error('Le serveur local de connexion doit être redémarré.');});
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {console.error(error instanceof InstallerConfigurationError ? error.message : error.code === 'EADDRINUSE' ? 'Le port local 34873 est déjà utilisé.' : 'L’assistant local n’a pas démarré. Vérifier sa configuration sans afficher de secrets.'); process.exitCode = 1;});
}
