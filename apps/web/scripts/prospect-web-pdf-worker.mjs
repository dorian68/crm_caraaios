// Isolated parser: no URLs are passed to PDF.js and source bytes are never persisted.
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { input += chunk; if (input.length > 11_000_000) process.exit(2); });
process.stdin.on("end", async () => {
  let parser;
  try {
    const request = JSON.parse(input);
    const bytes = new Uint8Array(Buffer.from(request.bytesBase64, "base64"));
    if (bytes.length > 8_000_000 || Buffer.from(bytes.subarray(0, 5)).toString("ascii") !== "%PDF-") throw new Error("PDF invalide.");
    const { PDFParse } = await import("pdf-parse");
    parser = new PDFParse({ data: bytes, isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
    const info = await parser.getInfo();
    const pageCount = Number(info.total || 0);
    if (!pageCount) throw new Error("Le nombre de pages du PDF est inconnu.");
    const pageNumber = request.pageNumber;
    if (pageNumber !== undefined && (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount))
      throw new Error("Page introuvable dans le PDF.");
    const pagesToRead = pageNumber === undefined ? { first: Math.min(30, request.maxPages || 30) } : { partial: [pageNumber] };
    const result = await parser.getText({ ...pagesToRead, pageJoiner: "\n" });
    const text = String(result.text || "").slice(0, Math.min(180_000, request.maxTextChars || 180_000));
    const pages = (result.pages || []).slice(0, 30).map(page => ({ pageNumber: page.num, text: String(page.text || "").slice(0, 18_000) }));
    const warnings = [];
    if (pageNumber === undefined && pageCount > 30) warnings.push("Seules les 30 premières pages du PDF ont été examinées.");
    if (text.trim().length < 20) warnings.push("Ce PDF contient peu de texte exploitable ; les pages numérisées nécessitent une reconnaissance OCR.");
    process.stdout.write(JSON.stringify({ ok: true, text, pageCount, pages, warnings }));
  } catch {
    process.stdout.write(JSON.stringify({ ok: false, error: "Le PDF est illisible, chiffré ou ne peut pas être analysé." }));
  } finally {
    await parser?.destroy().catch(() => {});
  }
});
