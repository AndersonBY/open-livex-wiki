import { createHash } from "node:crypto";
import type { EmbeddedImage } from "./docx-extractor.js";
import { openPdf, renderPdfPagePng } from "@open-livex-wiki/mcp/pdf-runtime";
import { hasMeaningfulVectorGraphic } from "./pdf-vector.js";
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api.js";

function dimensions(value: unknown) {
  if (
    value &&
    typeof value === "object" &&
    "width" in value &&
    "height" in value &&
    typeof value.width === "number" &&
    typeof value.height === "number"
  )
    return { width: value.width, height: value.height };
}

function rasterDimensions(page: PDFPageProxy, args: readonly unknown[]) {
  const [ref, width, height] = args;
  if (typeof width === "number" && typeof height === "number") return { width, height };
  const direct = dimensions(ref);
  if (direct) return direct;
  if (typeof ref === "string")
    for (const store of [page.objs, page.commonObjs])
      if (store.has(ref)) return dimensions(store.get(ref));
}

export async function extractPdf(buffer: Buffer) {
  if (!buffer.subarray(0, 1024).includes("%PDF-")) return { isPdf: false as const };
  const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = await openPdf(buffer);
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

    const vectorOps = new Set<number>([
      OPS.constructPath,
      OPS.fill,
      OPS.eoFill,
      OPS.fillStroke,
      OPS.eoFillStroke,
      OPS.closeFillStroke,
      OPS.closeEOFillStroke,
      OPS.stroke,
      OPS.closeStroke,
      OPS.shadingFill,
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
      const hasMeaningfulRaster = ops.fnArray.some((fn, i) => {
        if (!rasterOps.has(fn)) return false;
        if (!pageText) return true;
        const size = rasterDimensions(page, ops.argsArray[i] ?? []);
        return size && size.width >= 16 && size.height >= 12 && size.width * size.height >= 512;
      });
      const hasVectorGraphic = pageText
        ? !hasMeaningfulRaster && hasMeaningfulVectorGraphic(ops, OPS)
        : ops.fnArray.some((fn) => vectorOps.has(fn));
      if (hasMeaningfulRaster || hasVectorGraphic) {
        const { data, nonWhitePixels } = await renderPdfPagePng(page);
        if (hasMeaningfulRaster || nonWhitePixels > 0) {
          (pageText ? hybridPages : scannedPages).push(number);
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
        }
      }
      page.cleanup();
    }
    const isScannedOrImageOnly = scannedPages.length > 0 && pages.every((page) => !page);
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
