import mammoth from "mammoth";
let body = "";
for await (const chunk of process.stdin) { body += chunk.toString("utf8"); if (body.length > 12000000) throw new Error("Document trop volumineux."); }
try {
  const input = JSON.parse(body), bytes = Buffer.from(input.bytesBase64, "base64");
  const result = await mammoth.extractRawText({ buffer: bytes });
  const text = result.value.slice(0, 100000);
  const warnings = result.value.length > text.length ? ["Le DOCX est limité à 100 000 caractères."] : [];
  if (result.messages.length) warnings.push("Le lecteur DOCX a signalé des éléments non textuels ; vérifiez le contenu importé.");
  process.stdout.write(JSON.stringify({ text, warnings }));
} catch { process.exitCode = 1; }
