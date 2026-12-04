import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { computeFileSha256, extractReferenceLabels } from "@open-livex-wiki/core";
import {
  buildPaginatedDetailMarkdown,
  extractDocumentOutline,
  isRegularFile,
  oneLine,
  stripFileExt,
} from "./documents.js";
import { extractDocx, type EmbeddedImage } from "./docx-extractor.js";
import { type IngestManifestDocument, IngestError } from "./manifest.js";
import { extractPdf } from "./pdf-extractor.js";
import { prepareTable } from "./tabular.js";
import { DOCUMENT_LIMIT } from "./zip.js";

export interface PreparedDocument {
  sha256?: string;
  pagesMarkdown?: string;
  rowsMarkdown?: string;
  images: EmbeddedImage[];
  pendingItems: string[];
  references?: string[];
  tables?: { section: string; markdown: string }[];
}

export async function prepareDocument(
  doc: IngestManifestDocument,
  sourceDir: string,
  mode: "manifest" | "directory",
  linkRefs: boolean,
  warnings: string[],
): Promise<PreparedDocument> {
  const result: PreparedDocument = { images: [], pendingItems: [] };
  const hadExplicitSummary = Boolean(doc.summary);
  const abs = path.resolve(sourceDir, doc.file);
  if (!(await isRegularFile(abs))) {
    warnings.push(
      `Document file "${doc.file}" not found under "${sourceDir}"; sha256 omitted (olw validate --check-anchors will report it)`,
    );
    return result;
  }
  const ext = path.extname(doc.file).toLowerCase();
  const native = ext === ".pdf" || ext === ".docx";
  const size = (await fs.stat(abs)).size;
  if (native && size > DOCUMENT_LIMIT)
    throw new IngestError(`Document "${doc.file}" exceeds 64 MiB`);
  if (ext === ".csv" || ext === ".tsv") {
    Object.assign(
      result,
      await prepareTable(doc, abs, size, ext === ".csv" ? "," : "\t", linkRefs, {
        warnings,
        pendingItems: result.pendingItems,
      }),
    );
    return result;
  }
  if (
    !native &&
    ((mode === "manifest" && size > 4_000_000) || !/\.(md|markdown|txt|csv|tsv)$/i.test(doc.file))
  ) {
    result.sha256 = await computeFileSha256(abs);
    return result;
  }
  const bytes = await fs.readFile(abs);
  result.sha256 = createHash("sha256").update(bytes).digest("hex");
  let text: string;
  let pages: string[] | undefined;
  if (ext === ".pdf") {
    const pdf = await extractPdf(bytes);
    if (!pdf.isPdf) {
      if (mode === "directory") throw new IngestError(`Invalid PDF signature: ${doc.file}`);
      return result;
    }
    doc.pageCount ??= pdf.pageCount;
    result.images = pdf.images;
    if (pdf.isScannedOrImageOnly) {
      warnings.push(
        `Scanned or image-only PDF "${doc.file}" (${pdf.pageCount} page(s)) yielded 0 extractable text characters; OCR or visual inspection required`,
      );
      result.pendingItems.push(
        `Scanned or image-only PDF (\`${doc.file}\`, ${pdf.pageCount} page(s)): 0 extractable text characters; OCR or live visual inspection required.`,
      );
      return result;
    }
    if (pdf.scannedPages.length)
      warnings.push(
        `PDF "${doc.file}" contains ${pdf.scannedPages.length} scanned or image-only page(s) without extractable text (p.${pdf.scannedPages.join(", p.")}); extracted ${pdf.scannedPages.length} page asset(s) for visual inspection`,
      );
    if (pdf.hybridPages.length)
      warnings.push(
        `PDF "${doc.file}" contains ${pdf.hybridPages.length} hybrid text+raster page(s) with unindexed visual content (p.${pdf.hybridPages.join(", p.")}); rendered ${pdf.hybridPages.length} physical page asset(s) for visual inspection`,
      );
    pages = pdf.pages;
    text = pdf.text;
  } else if (ext === ".docx") {
    const extracted = extractDocx(bytes);
    result.images = extracted.images;
    result.tables = extracted.tables;
    text = extracted.text;
  } else {
    text = bytes.toString("utf8");
    if (size <= 4_000_000 && text.includes("\f")) pages = text.split("\f");
  }
  if (pages) {
    result.pagesMarkdown = buildPaginatedDetailMarkdown(pages);
    doc.pageCount ??= pages.length;
  }
  if (linkRefs) result.references = extractReferenceLabels(text);
  if (mode === "directory" || (native && (!doc.sections || !doc.summary))) {
    const outline = extractDocumentOutline(text.replaceAll("\f", "\n\n"));
    doc.title ??= outline.title;
    if (!doc.summary) doc.intro = outline.intro ?? "";
    doc.summary ??= outline.summary ?? outline.firstParagraph;
    doc.sections ??= outline.sectionDetails;
    const stem = stripFileExt(doc.file),
      title = doc.title ?? stem;
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
        .trim();
    if (
      !hadExplicitSummary &&
      doc.summary &&
      normalize(title) &&
      normalize(title) !== normalize(stem) &&
      !doc.summary.toLowerCase().startsWith(title.toLowerCase())
    )
      doc.summary = oneLine(title, 100) + " — " + doc.summary;
  }
  return result;
}
