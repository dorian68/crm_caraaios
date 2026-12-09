type Signature = {html:string;text:string};

/** Use the rich version of a deliberately stored, matching plain-text signature. */
export function emailBodyBeforeGmailSignature(body: string, signature?: Signature | null) {
  if (!signature?.html.trim() || !signature.text.trim()) return body;
  const normalizeLineEndings = (value: string) => value.replace(/\r\n?/g,"\n").trimEnd();
  const expected = normalizeLineEndings(signature.text);
  const separator = /(?:\r\n|\n|\r){2}-- (?:\r\n|\n|\r)/g;
  for (const match of body.matchAll(separator)) {
    const tail = body.slice(match.index + match[0].length);
    if (normalizeLineEndings(tail) === expected) return body.slice(0,match.index);
  }
  return body;
}

/** Clean only new messages, before their immutable send/schedule snapshot is stored.
 * Keep the source copy and historical snapshots intact. A name inside the message,
 * a different sender, or a message without its replacement HTML signature is left alone. */
export function emailBodyWithoutRedundantSignoff(body: string, signature?: Signature | null) {
  const unsignedBody = emailBodyBeforeGmailSignature(body,signature);
  if (unsignedBody !== body) return unsignedBody;
  const configuredName = (process.env.NEXT_PUBLIC_GMAIL_SIGNATURE_SENDER_NAME || "Dorian Exemple").trim();
  const [first, ...last] = configuredName.split(/\s+/).map((token) => token.replace(/[.*+?^\$\{\}()|[\]\\]/g, "\\$&"));
  const gap = "[^\\S\\r\\n]+";
  const rest = last.join(gap);
  const signer = new RegExp("^" + first + gap + rest + "(?![\\p{L}\\p{M}])", "iu");
  if (!signature?.html.trim() || !rest || !signer.test(signature.text.trimStart())
    || emailHasSignature(body,signature.text)) return body;
  const line = "(?:\\r\\n|\\n|\\r)";
  const spaces = "[^\\S\\r\\n]*";
  const suffix = new RegExp(line + spaces + first + "(?:" + gap + rest + ")?[.,]?" + spaces + "(?:" + line + spaces + ")*$", "iu");
  const match = suffix.exec(body);
  if (!match) return body;
  const preceding = body.slice(0,match.index);
  // A separate closing paragraph is unambiguous; e.g. "Le contact est :\nDorian" is not.
  if (!/(?:\r\n|\n|\r)[^\S\r\n]*$/.test(preceding)) return body;
  const message = preceding.trimEnd();
  return message ? message : body;
}

/** Shared by the card preview and MIME composer so a pasted signature is not doubled. */
export function emailHasSignature(body: string, signatureText: string) {
  const normalize = (value: string) => value.replace(/\s+/g," ").trim();
  const signature = normalize(signatureText);
  return Boolean(signature && normalize(body).endsWith(signature));
}

export function emailTextWithSignature(body: string, signatureText: string) {
  return signatureText && !emailHasSignature(body,signatureText)
    ? `${body.trimEnd()}\n\n-- \n${signatureText}` : body;
}

export function emailHtmlWithSignature(body: string, signatureHtml: string, signatureText: string) {
  const unsignedBody = emailBodyBeforeGmailSignature(body,{html:signatureHtml,text:signatureText});
  const escaped = unsignedBody.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;").replace(/'/g,"&#39;").replace(/\r\n?|\n/g,"<br>");
  return `<div>${escaped}</div>${signatureHtml && !emailHasSignature(unsignedBody,signatureText)
    ? `<br><div class="gmail_signature" data-smartmail="gmail_signature" style="margin-left:0;padding-left:0;text-align:left">${signatureHtml}</div>` : ""}`;
}
