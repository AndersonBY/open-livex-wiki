import { fileURLToPath } from "node:url";

export async function extractPdf(buffer: Buffer) {
  if (!buffer.subarray(0, 1024).includes("%PDF-")) return { isPdf: false as const };
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const parameters = {
    data: Uint8Array.from(buffer),
    standardFontDataUrl: fileURLToPath(
      new URL("standard_fonts/", import.meta.resolve("pdfjs-dist/package.json")),
    ).replaceAll("\\", "/"),
    verbosity: VerbosityLevel.ERRORS,
    disableFontFace: true,
    useSystemFonts: true,
    isEvalSupported: false,
  };
  const task = getDocument(parameters);
  try {
    const document = await task.promise;
    const pages: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const chunks: string[] = [];
      let previous: { end: number; y: number; height: number } | undefined;
      for (const item of (await page.getTextContent()).items) {
        if (!("str" in item)) continue;
        const left = item.transform[4];
        const baseline = item.transform[5];
        if (previous) {
          if (Math.abs(baseline - previous.y) > Math.max(previous.height * 0.5, 1))
            chunks.push("\n");
          else if (left - previous.end > previous.height * 0.15) chunks.push(" ");
        }
        chunks.push(item.str);
        previous = { end: left + item.width, y: baseline, height: Math.abs(item.height) };
        if (item.hasEOL) {
          chunks.push("\n");
          previous = undefined;
        }
      }
      pages.push(chunks.join("").trim());
      page.cleanup();
    }
    const isScannedOrImageOnly = pages.length > 0 && pages.every((page) => !page);
    return {
      isPdf: true as const,
      pageCount: pages.length,
      pages,
      text: isScannedOrImageOnly ? "" : pages.join("\f"),
      isScannedOrImageOnly,
    };
  } finally {
    await task.destroy();
  }
}
