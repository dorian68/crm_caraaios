import "server-only";

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { emailReviewDatabase, EmailReviewError, validReviewEmail, type EmailDelivery } from "./prospect-email-review-db";
import type { GmailConnectionStatus } from "./prospect-email-review-contract";
import { cleanGmailSignature } from "./prospect-email-signature";
import { emailHtmlWithSignature, emailTextWithSignature } from "./prospect-email-message";

const env = process.env;
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_SETTINGS_SCOPE = "https://www.googleapis.com/auth/gmail.settings.basic";
export const GMAIL_CALLBACK_PATH = "/api/prospect-factory/crm/email-review/gmail/callback";
export const GMAIL_STATE_COOKIE = "guad_gmail_oauth_state";
function encryptionKey() {
  const secret = env.GMAIL_TOKEN_ENCRYPTION_KEY?.trim() || env.ADMIN_SESSION_SECRET?.trim();
  if (!secret) throw new EmailReviewError("La connexion Gmail doit être activée pour cet outil.", "GMAIL_NOT_CONFIGURED", 503);
  return createHash("sha256").update(secret).digest();
}
export function encryptGmailToken(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv,cipher.getAuthTag(),encrypted].map((part) => part.toString("base64url")).join(".");
}
export function decryptGmailToken(value: string) {
  const [iv,tag,encrypted] = value.split(".").map((part) => Buffer.from(part,"base64url"));
  const cipher = createDecipheriv("aes-256-gcm",encryptionKey(),iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(encrypted),cipher.final()]).toString("utf8");
}
function connection() {
  return emailReviewDatabase().prepare("SELECT email,refresh_token_encrypted,signature_html,signature_text,signature_synced_at,granted_scopes FROM prospect_factory_gmail_connection WHERE id=1").get() as {
    email:string;refresh_token_encrypted:string;signature_html:string;signature_text:string;signature_synced_at:string|null;granted_scopes:string
  } | undefined;
}
function savedSignature(saved: NonNullable<ReturnType<typeof connection>>) {
  return {html:saved.signature_html,text:saved.signature_text,syncedAt:saved.signature_synced_at,
    needsReconnect:!saved.granted_scopes.split(" ").includes(GMAIL_SETTINGS_SCOPE) || !saved.signature_synced_at};
}
export function gmailConnectionStatus(): GmailConnectionStatus {
  const configured = Boolean(env.GMAIL_CLIENT_ID?.trim() && env.GMAIL_CLIENT_SECRET?.trim() && (env.GMAIL_TOKEN_ENCRYPTION_KEY?.trim() || env.ADMIN_SESSION_SECRET?.trim()));
  const saved = connection();
  let connected = false;
  if (configured && saved) { try { connected = Boolean(decryptGmailToken(saved.refresh_token_encrypted)); } catch { /* Reconnection restores an unreadable credential. */ } }
  return {configured,connected,email:connected ? saved!.email : null,signature:connected ? savedSignature(saved!) : null};
}
function oauthConfiguration(origin: string) {
  if (!gmailConnectionStatus().configured) throw new EmailReviewError("La connexion Google Workspace doit être activée pour cet outil avant de connecter votre compte.", "GMAIL_NOT_CONFIGURED", 503);
  const redirectUri = env.GMAIL_REDIRECT_URI?.trim() || `${origin}${GMAIL_CALLBACK_PATH}`;
  const url = new URL(redirectUri);
  if (url.origin !== origin || url.pathname !== GMAIL_CALLBACK_PATH || url.search || url.hash) throw new EmailReviewError("La connexion Gmail utilise une adresse de retour différente de celle de cet outil.", "GMAIL_REDIRECT_MISMATCH", 503);
  return {clientId:env.GMAIL_CLIENT_ID!.trim(),clientSecret:env.GMAIL_CLIENT_SECRET!.trim(),redirectUri};
}
export function beginGmailConnection(origin: string, actorId: string) {
  const config = oauthConfiguration(origin);
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const payload = Buffer.from(JSON.stringify({state,verifier,actorId,exp:Date.now()+600_000})).toString("base64url");
  const signature = createHmac("sha256",encryptionKey()).update(payload).digest("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirectUri,response_type:"code",
    scope:`openid email ${GMAIL_SEND_SCOPE} ${GMAIL_SETTINGS_SCOPE}`,access_type:"offline",prompt:"consent",state,
    code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256"}).toString();
  return {url:url.toString(),cookie:`${payload}.${signature}`};
}
export function verifyGmailState(cookie: string | undefined, state: string | null, actorId: string | null) {
  if (!cookie || !state) throw new EmailReviewError("La connexion Gmail a expiré. Recommencez.", "GMAIL_INVALID_STATE", 400);
  const [payload,signature] = cookie.split(".");
  const expected = createHmac("sha256",encryptionKey()).update(payload || "").digest();
  const actual = Buffer.from(signature || "","base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual,expected)) throw new EmailReviewError("Cette connexion Gmail n’a pas pu être vérifiée.", "GMAIL_INVALID_STATE", 400);
  let decoded: {state:string;verifier:string;actorId:string;exp:number};
  try { decoded = JSON.parse(Buffer.from(payload,"base64url").toString("utf8")); } catch { throw new EmailReviewError("La connexion Gmail a expiré.","GMAIL_INVALID_STATE",400); }
  if (decoded.state !== state || !decoded.actorId || !decoded.verifier || (actorId && decoded.actorId !== actorId) || decoded.exp <= Date.now()) throw new EmailReviewError("La connexion Gmail a expiré. Recommencez.", "GMAIL_INVALID_STATE",400);
  return decoded.verifier;
}
export async function fetchGmailSignature(accessToken: string, email: string) {
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs/${encodeURIComponent(email)}`,{
    headers:{Authorization:`Bearer ${accessToken}`},cache:"no-store",signal:AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new EmailReviewError(response.status === 403
    ? "Reconnectez Gmail pour autoriser l’import de votre signature."
    : "La signature Gmail n’a pas pu être récupérée. Réessayez.",response.status === 403 ? "GMAIL_SIGNATURE_RECONNECT_REQUIRED" : "GMAIL_SIGNATURE_UNAVAILABLE",response.status === 403 ? 409 : 503);
  const alias = await response.json() as {sendAsEmail?:string;signature?:string};
  if (alias.sendAsEmail?.toLowerCase() !== email.toLowerCase() || (alias.signature && typeof alias.signature !== "string") || (alias.signature?.length ?? 0)>200_000)
    throw new EmailReviewError("La signature de ce compte Gmail n’a pas pu être vérifiée.","GMAIL_SIGNATURE_INVALID",502);
  return cleanGmailSignature(alias.signature ?? "");
}
export async function finishGmailConnection(origin: string, code: string, verifier: string) {
  const config = oauthConfiguration(origin);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},cache:"no-store",signal:AbortSignal.timeout(20_000),
    body:new URLSearchParams({code,client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:config.redirectUri,grant_type:"authorization_code",code_verifier:verifier})
  });
  const tokens = await response.json() as {access_token?:string;refresh_token?:string;scope?:string};
  if (!response.ok || !tokens.access_token || !tokens.refresh_token || ![GMAIL_SEND_SCOPE,GMAIL_SETTINGS_SCOPE].every((scope)=>tokens.scope?.split(" ").includes(scope)))
    throw new EmailReviewError("La connexion n’a pas abouti. Autorisez l’envoi d’e-mails et l’accès à la signature Gmail puis réessayez.","GMAIL_CONNECTION_FAILED",400);
  const userResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {headers:{Authorization:`Bearer ${tokens.access_token}`},cache:"no-store",signal:AbortSignal.timeout(15_000)});
  const user = await userResponse.json() as {email?:string;email_verified?:boolean};
  if (!userResponse.ok || !user.email_verified || !user.email || !validReviewEmail(user.email)) throw new EmailReviewError("L’adresse du compte Google n’a pas pu être vérifiée.","GMAIL_ACCOUNT_INVALID",400);
  const signature = await fetchGmailSignature(tokens.access_token,user.email);
  const timestamp = new Date().toISOString();
  emailReviewDatabase().prepare(`INSERT INTO prospect_factory_gmail_connection(id,email,refresh_token_encrypted,connected_at,signature_html,signature_text,signature_synced_at,granted_scopes)
    VALUES(1,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email,refresh_token_encrypted=excluded.refresh_token_encrypted,connected_at=excluded.connected_at,
    signature_html=excluded.signature_html,signature_text=excluded.signature_text,signature_synced_at=excluded.signature_synced_at,granted_scopes=excluded.granted_scopes`)
    .run(user.email,encryptGmailToken(tokens.refresh_token),timestamp,signature.html,signature.text,timestamp,tokens.scope!);
  return user.email;
}
export async function gmailAccessToken() {
  const status = gmailConnectionStatus();
  const saved = connection();
  if (!status.connected || !saved) throw new EmailReviewError("Connectez votre compte Gmail pour envoyer cet e-mail.","GMAIL_NOT_CONNECTED",503);
  if (savedSignature(saved).needsReconnect) throw new EmailReviewError("Importez votre signature Gmail avant l’envoi en reconnectant ce compte.","GMAIL_SIGNATURE_RECONNECT_REQUIRED",409);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},cache:"no-store",signal:AbortSignal.timeout(15_000),
    body:new URLSearchParams({client_id:env.GMAIL_CLIENT_ID!.trim(),client_secret:env.GMAIL_CLIENT_SECRET!.trim(),refresh_token:decryptGmailToken(saved.refresh_token_encrypted),grant_type:"refresh_token"})
  });
  const result = await response.json() as {access_token?:string};
  if (!response.ok || !result.access_token) throw new EmailReviewError("La connexion Gmail doit être renouvelée. Reconnectez votre compte.","GMAIL_RECONNECT_REQUIRED",503);
  if (connection()?.refresh_token_encrypted !== saved.refresh_token_encrypted) throw new EmailReviewError("Le compte Gmail a changé. Actualisez la file avant de continuer.","GMAIL_CONNECTION_CHANGED",409);
  return {accessToken:result.access_token,email:saved.email,signature:savedSignature(saved)};
}
export async function syncGmailSignature() {
  const mailbox = await gmailAccessToken();
  const signature = await fetchGmailSignature(mailbox.accessToken,mailbox.email);
  const updated = emailReviewDatabase().prepare("UPDATE prospect_factory_gmail_connection SET signature_html=?,signature_text=?,signature_synced_at=? WHERE id=1 AND email=?")
    .run(signature.html,signature.text,new Date().toISOString(),mailbox.email);
  if (!updated.changes) throw new EmailReviewError("Le compte Gmail a changé. Actualisez la file.","GMAIL_CONNECTION_CHANGED",409);
  return gmailConnectionStatus();
}
export async function disconnectGmail() {
  const saved = connection();
  if (saved) {
    try { await fetch("https://oauth2.googleapis.com/revoke", {method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({token:decryptGmailToken(saved.refresh_token_encrypted)}),signal:AbortSignal.timeout(10_000)}); } catch { /* A local disconnect also works when Google is unreachable. */ }
  }
  emailReviewDatabase().prepare("DELETE FROM prospect_factory_gmail_connection WHERE id=1").run();
}
function encodedHeader(value: string) {
  const words: string[] = [];
  let part = "";
  for (const character of value) {
    if (Buffer.byteLength(part + character,"utf8") > 36) {words.push(`=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`);part="";}
    part += character;
  }
  if (part) words.push(`=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`);
  return words.join("\r\n ");
}
/** Gmail sends the supplied MIME as-is, including our text and HTML signature alternatives. */
export function gmailRawMessage(delivery: EmailDelivery) {
  if (!validReviewEmail(delivery.recipientEmail) || !validReviewEmail(delivery.senderEmail) || /[\r\n]/.test(delivery.subject)) throw new EmailReviewError("Vérifiez l’objet et l’adresse du destinataire.","INVALID_EMAIL",422);
  const encodeBody = (value:string) => Buffer.from(value.replace(/\r\n?|\n/g,"\r\n"),"utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "";
  const body = encodeBody(emailTextWithSignature(delivery.body,delivery.signatureText));
  const headers = [`From: ${delivery.senderEmail}`,`To: ${delivery.recipientEmail}`,`Subject: ${encodedHeader(delivery.subject)}`,
    `Date: ${new Date(delivery.createdAt).toUTCString()}`,`Message-ID: <${delivery.id}@${delivery.senderEmail.split("@")[1]}>`,"MIME-Version: 1.0"];
  const boundary = `guad-alt-${randomBytes(16).toString("hex")}`;
  const mime = [...headers,...(delivery.signatureHtml ? [
    `Content-Type: multipart/alternative; boundary="${boundary}"`,"",
    `--${boundary}`,'Content-Type: text/plain; charset="UTF-8"',"Content-Transfer-Encoding: base64","",body,
    `--${boundary}`,'Content-Type: text/html; charset="UTF-8"',"Content-Transfer-Encoding: base64","",
    encodeBody(emailHtmlWithSignature(delivery.body,delivery.signatureHtml,delivery.signatureText)),`--${boundary}--`,""
  ] : ['Content-Type: text/plain; charset="UTF-8"',"Content-Transfer-Encoding: base64","",body])].join("\r\n");
  return Buffer.from(mime,"utf8").toString("base64url");
}
export class GmailSendError extends Error {
  constructor(public uncertain: boolean) {super(uncertain ? "Gmail n’a pas confirmé l’envoi. Vérifiez les messages envoyés avant toute nouvelle tentative." : "Gmail a refusé l’envoi. Vérifiez votre connexion et les coordonnées puis réessayez.");}
}
export async function submitGmailMessage(delivery: EmailDelivery, accessToken: string) {
  // Never automatically retry: a lost response can follow an accepted send.
  let response: Response;
  try {
    response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method:"POST",headers:{Authorization:`Bearer ${accessToken}`,"Content-Type":"application/json"},
      body:JSON.stringify({raw:gmailRawMessage(delivery)}),cache:"no-store",signal:AbortSignal.timeout(25_000)
    });
  } catch {throw new GmailSendError(true);}
  if (!response.ok) throw new GmailSendError(response.status >= 500 || response.status === 408);
  let result: {id?:string};
  try {result=await response.json();} catch {throw new GmailSendError(true);}
  if (!result.id) throw new GmailSendError(true);
  return result.id;
}
