let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", async () => {
  let failureStage = "input_validation";
  try {
    const request = JSON.parse(input);
    const bytes = new Uint8Array(Buffer.from(request.bytesBase64, "base64"));
    if (request.kind === "pdf") {
      failureStage = "pdf_module_load";
      const parserPackage = await import("pdf-parse");
      const PDFParse = parserPackage.PDFParse;
      if (!PDFParse) throw new Error("parser unavailable");
      const parser = new PDFParse({ data: bytes });
      try {
        failureStage = "pdf_parse";
        const result = await parser.getText();
        const pageCount = typeof result.total === "number" ? result.total : null;
        if (pageCount !== null && pageCount > request.maxPages) {
          process.stdout.write(JSON.stringify({ ok: false, errorCode: "too_many_pages" }));
          return;
        }
        process.stdout.write(JSON.stringify({ ok: true, text: String(result.text ?? "").slice(0, request.maxTextChars), pageCount, warnings: [] }));
      } finally {
        await parser.destroy?.();
      }
      return;
    }
    if (request.kind === "docx") {
      failureStage = "docx_module_load";
      const parserPackage = await import("mammoth");
      const extractRawText = parserPackage.extractRawText ?? parserPackage.default?.extractRawText;
      if (!extractRawText) throw new Error("parser unavailable");
      failureStage = "docx_parse";
      const result = await extractRawText({ buffer: Buffer.from(bytes) });
      process.stdout.write(JSON.stringify({ ok: true, text: String(result.value ?? "").slice(0, request.maxTextChars), pageCount: null, warnings: (result.messages ?? []).map((message) => String(message.message ?? "Avertissement DOCX")).slice(0, 5) }));
      return;
    }
    throw new Error("unsupported parser kind");
  } catch {
    process.stdout.write(JSON.stringify({ ok: false, errorCode: "extraction_failed", failureStage }));
  }
});
