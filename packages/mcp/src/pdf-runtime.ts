import { createCanvas } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import type { PDFPageProxy } from "pdfjs-dist/types/src/display/api.js";

export async function renderPdfPagePng(page: PDFPageProxy, requestedScale?: number) {
  const vp = page.getViewport({ scale: 1 });
  const max = Math.max(vp.width, vp.height),
    min = Math.min(vp.width, vp.height);
  const adaptive = max > 1600 ? 1600 / max : min < 120 ? Math.min(2, 240 / Math.max(1, min)) : 1;
  const scale = Math.min(
    requestedScale === undefined ? adaptive : Math.max(0.25, Math.min(4, requestedScale)),
    4096 / max,
  );
  const viewport = scale === 1 ? vp : page.getViewport({ scale });
  const canvas = createCanvas(
    Math.max(1, Math.ceil(viewport.width)),
    Math.max(1, Math.ceil(viewport.height)),
  );
  const ctx = canvas.getContext("2d");
  // PDF.js uses the native canvas on Node, but declares its render target as a DOM element.
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    viewport,
    background: "rgb(255,255,255)",
  }).promise;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let nonWhitePixels = 0;
  for (let i = 0; i < data.length; i += 4)
    if (Math.min(data[i]!, data[i + 1]!, data[i + 2]!) < 250) nonWhitePixels++;
  return {
    width: canvas.width,
    height: canvas.height,
    nonWhitePixels,
    data: canvas.toBuffer("image/png"),
  };
}

export async function openPdf(buffer: Buffer) {
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdfjsPkgUrl = import.meta.resolve("pdfjs-dist/package.json");
  const assetDirectory = (directory: string) =>
    fileURLToPath(new URL(directory, pdfjsPkgUrl)).replaceAll("\\", "/").replace(/\/?$/, "/");
  const parameters = {
    data: Uint8Array.from(buffer),
    standardFontDataUrl: assetDirectory("standard_fonts/"),
    cMapUrl: assetDirectory("cmaps/"),
    cMapPacked: true,
    verbosity: VerbosityLevel.ERRORS,
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
  };
  return getDocument(parameters);
}
