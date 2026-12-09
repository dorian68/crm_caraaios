import { describe, expect, it } from "vitest";
import { emailBodyBeforeGmailSignature, emailBodyWithoutRedundantSignoff, emailHtmlWithSignature, emailTextWithSignature } from "./prospect-email-message";

const signature = {
  html:'<div><strong>Dorian Exemple</strong><br><a href="https://caraaios.com">caraaios.com</a><img src="https://caraaios.com/logo.png" alt="Caraaios"></div>',
  text:"Dorian Exemple\ncaraaios.com",
};
const message = "Bonjour Robert,\n\nJe suis Dorian, fondateur de Caraaios.\n\nComment préparez-vous vos revues ?";

describe("redundant sign-off before the Gmail HTML signature", () => {
  it.each(["Dorian","DORIAN","Dorian Exemple","Dorian Exemple,","  Dorian.  ","Dorian\n\n","Dorian\r\n  "])("removes only the final sender line: %j", (name) => {
    const result=emailBodyWithoutRedundantSignoff(`${message}\n\n${name}`,signature);
    expect(result).toBe(message);
    expect(emailBodyWithoutRedundantSignoff(result,signature)).toBe(result);
    expect(emailHtmlWithSignature(result,signature.html,signature.text)).toContain(signature.html);
    expect(emailTextWithSignature(result,signature.text)).toBe(`${message}\n\n-- \n${signature.text}`);
  });

  it("preserves the original line endings, wording and courtesy before the name", () => {
    const content="Bonjour,\r\n\r\nQuestion ?\r\n\r\nBien cordialement,";
    expect(emailBodyWithoutRedundantSignoff(`${content}\r\n\r\nDorian`,signature)).toBe(content);
  });

  it.each([
    message,
    `${message}\n\nMerci Dorian`,
    `${message}\n\nÀ bientôt, Dorian`,
    `${message}\n\n> Dorian`,
    `${message}\n\n« Dorian »`,
    `${message}\n\nDorian Dupont`,
    `${message}\n\nAlice`,
    "Le contact concerné est :\nDorian",
    "Le contact concerné est :\r\nDorian",
    "Dorian",
    "\n\nDorian",
    "",
  ])("preserves meaningful content and other signatures: %j", (body) => {
    expect(emailBodyWithoutRedundantSignoff(body,signature)).toBe(body);
  });

  it.each([
    undefined,
    null,
    {html:"",text:signature.text},
    {html:"   ",text:signature.text},
    {html:signature.html,text:""},
    {html:"<b>Alice Martin</b>",text:"Alice Martin"},
    {html:"<b>Caraaios</b>",text:"Caraaios\nContact : Dorian Exemple"},
  ])("retains the sign-off without a matching replacement signature: %j", (replacement) => {
    const body=`${message}\n\nDorian`;
    expect(emailBodyWithoutRedundantSignoff(body,replacement)).toBe(body);
  });

  it("preserves an already pasted complete signature and its existing deduplication", () => {
    const replacement={html:"<b>Dorian Exemple</b>",text:"Dorian Exemple"};
    const body=`${message}\n\n${replacement.text}`;
    expect(emailBodyWithoutRedundantSignoff(body,replacement)).toBe(body);
    expect(emailTextWithSignature(body,replacement.text)).toBe(body);
    expect(emailHtmlWithSignature(body,replacement.html,replacement.text)).not.toContain('class="gmail_signature"');
  });

  it.each(["\n","\r\n"])("renders one rich signature for a matching delimited text signature (%j)", (lineEnding) => {
    const unsigned = `${message}\n\nVous pouvez me répondre pour ne plus être contacté.`.replaceAll("\n",lineEnding);
    const plainSignature = signature.text.replaceAll("\n",lineEnding);
    const body = [unsigned,"","-- ",plainSignature].join(lineEnding);
    expect(emailBodyBeforeGmailSignature(body,signature)).toBe(unsigned);
    expect(emailBodyWithoutRedundantSignoff(body,signature)).toBe(unsigned);
    expect(emailTextWithSignature(body,signature.text)).toBe(body);
    const html = emailHtmlWithSignature(body,signature.html,signature.text);
    expect(html).toContain(`Vous pouvez me répondre pour ne plus être contacté.</div><br><div class="gmail_signature" data-smartmail="gmail_signature" style="margin-left:0;padding-left:0;text-align:left">${signature.html}`);
    expect(html.match(/Dorian Exemple/g)).toHaveLength(1);
  });

  it("keeps body text with no exact rich replacement", () => {
    const fullBody = `${message}\n\n-- \n${signature.text}`;
    expect(emailBodyBeforeGmailSignature(fullBody,{html:"",text:signature.text})).toBe(fullBody);
    const different = `${message}\n\n-- \nDorian Dupont\ncaraaios.com`;
    expect(emailBodyBeforeGmailSignature(different,signature)).toBe(different);
  });

  it("keeps existing MIME/history composition faithful to a legacy raw snapshot", () => {
    const legacy=`${message}\n\nDorian`;
    expect(emailTextWithSignature(legacy,signature.text)).toBe(`${legacy}\n\n-- \n${signature.text}`);
    expect(emailHtmlWithSignature(legacy,signature.html,signature.text)).toContain('Dorian</div><br><div class="gmail_signature"');
  });
});
