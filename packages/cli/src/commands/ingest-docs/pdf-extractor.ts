import { createHash } from "node:crypto";
import type { EmbeddedImage } from "./docx-extractor.js";
import { encodePng, isRaster, type Raster } from "./png.js";
import { fileURLToPath } from "node:url";

export async function extractPdf(buffer: Buffer) {
  if (!buffer.subarray(0, 1024).includes("%PDF-")) return { isPdf: false as const };
  const { getDocument, OPS, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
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
    const images: EmbeddedImage[] = [];
    const scannedPages: number[] = [];
    const rasterOps = new Set<number>([
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageXObjectRepeat,
      OPS.paintImageMaskXObject,
      OPS.paintImageMaskXObjectRepeat,
    ]);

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
      const pageText = chunks.join("").trim();
      pages.push(pageText);
      if (!pageText) {
        const ops = await page.getOperatorList();
        let largest: Raster | undefined;
        let scanned = false;
        for (const [index, fn] of ops.fnArray.entries()) {
          if (!rasterOps.has(fn)) continue;
          scanned = true;
          let candidate: unknown = ops.argsArray[index]?.[0];
          // Image masks may carry an object-store reference in their data field.
          if (
            candidate &&
            typeof candidate === "object" &&
            "data" in candidate &&
            typeof candidate.data === "string"
          )
            candidate = candidate.data;
          if (typeof candidate === "string") {
            const id = candidate;
            const [primary, secondary] = id.startsWith("g_")
              ? [page.commonObjs, page.objs]
              : [page.objs, page.commonObjs];
            const store = !primary.has(id) && secondary.has(id) ? secondary : primary;
            candidate = store.has(id)
              ? store.get(id)
              : await new Promise<unknown>((done) => store.get(id, done));
          }
          if (
            isRaster(candidate) &&
            (!largest || candidate.width * candidate.height > largest.width * largest.height)
          )
            largest = candidate;
        }
        if (scanned) scannedPages.push(number);
        if (largest) {
          const data = encodePng(largest);
          images.push({
            fileName: `page-${number}.png`,
            section: `Scanned Page ${number}`,
            pageRange: [number, number],
            scopeNote: "scanned_page_without_text_layer",
            data,
            mediaSha256: createHash("sha256").update(data).digest("hex"),
          });
        }
      }
      page.cleanup();
    }
    const isScannedOrImageOnly = pages.length > 0 && pages.every((page) => !page);
    return {
      isPdf: true as const,
      images,
      scannedPages,
      pageCount: pages.length,
      pages,
      text: isScannedOrImageOnly ? "" : pages.join("\f"),
      isScannedOrImageOnly,
    };
  } finally {
    await task.destroy();
  }
}
