import { createHash } from "node:crypto";
import type { EmbeddedImage } from "./docx-extractor.js";
import { encodePng, isRaster, type Raster } from "./png.js";
import { fileURLToPath } from "node:url";

import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api.js";
import { compositePdfPageSurface } from "./pdf-compositor.js";

async function resolvePageRaster(page: PDFPageProxy, ref: unknown): Promise<Raster | undefined> {
  if (isRaster(ref)) return ref;
  const id = ref && typeof ref === "object" && "data" in ref ? ref.data : ref;
  if (isRaster(id)) return id;
  if (typeof id !== "string") return;
  const [primary, secondary] = id.startsWith("g_")
    ? [page.commonObjs, page.objs]
    : [page.objs, page.commonObjs];
  const store = !primary.has(id) && secondary.has(id) ? secondary : primary;
  const value: unknown = store.has(id)
    ? store.get(id)
    : await new Promise<unknown>((done) => store.get(id, done));
  if (isRaster(value)) return value;
  if (ref && typeof ref === "object" && value instanceof Uint8Array) {
    const raster = { ...ref, data: value };
    if (isRaster(raster)) return raster;
  }
  return undefined;
}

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
    const hybridPages: number[] = [];
    const rasterOps = new Set<number>([
      OPS.paintSolidColorImageMask,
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
      const ops = await page.getOperatorList();
      if (ops.fnArray.some((fn) => rasterOps.has(fn))) {
        const resolveRaster = (ref: unknown) => resolvePageRaster(page, ref);
        for (const [index, fn] of ops.fnArray.entries()) {
          if (!rasterOps.has(fn)) continue;
          if (fn === OPS.paintSolidColorImageMask) {
            if (pageText) continue;
          } else {
            const raster = await resolveRaster(ops.argsArray[index]?.[0]);
            if (
              !raster ||
              (pageText &&
                (raster.width < 16 || raster.height < 12 || raster.width * raster.height < 512))
            )
              continue;
          }
          (pageText ? hybridPages : scannedPages).push(number);
          const vp = page.getViewport({ scale: 1 });
          const max = Math.max(vp.width, vp.height),
            min = Math.min(vp.width, vp.height);
          const scale =
            max > 1600 ? 1600 / max : min < 120 ? Math.min(2, 240 / Math.max(1, min)) : 1;
          const viewport = scale === 1 ? vp : page.getViewport({ scale });
          const data = encodePng(
            await compositePdfPageSurface({
              viewport,
              fnArray: ops.fnArray,
              argsArray: ops.argsArray,
              ops: OPS,
              resolveRaster,
            }),
          );
          images.push({
            fileName: `page-${number}.png`,
            section: `${pageText ? "Rendered" : "Scanned"} Page ${number}`,
            pageRange: [number, number],
            scopeNote: pageText
              ? "hybrid_page_with_unindexed_raster"
              : "scanned_page_without_text_layer",
            data,
            mediaSha256: createHash("sha256").update(data).digest("hex"),
          });
          break;
        }
      }
      page.cleanup();
    }
    const isScannedOrImageOnly = pages.length > 0 && pages.every((page) => !page);
    return {
      isPdf: true as const,
      images,
      scannedPages,
      hybridPages,
      pageCount: pages.length,
      pages,
      text: isScannedOrImageOnly ? "" : pages.join("\f"),
      isScannedOrImageOnly,
    };
  } finally {
    await task.destroy();
  }
}
