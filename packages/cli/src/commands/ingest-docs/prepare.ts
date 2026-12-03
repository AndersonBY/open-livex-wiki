import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { computeFileSha256, extractReferenceLabels } from "@open-livex-wiki/core";
import {
  buildPaginatedDetailMarkdown,
  extractDocumentOutline,
  isRegularFile,
  oneLine,
} from "./documents.js";
import { extractDocx, type EmbeddedImage } from "./docx-extractor.js";
import { type IngestManifestDocument, IngestError } from "./manifest.js";
import { extractPdf } from "./pdf-extractor.js";
import { DOCUMENT_LIMIT } from "./zip.js";

export interface PreparedDocument {
  sha256?: string;
  pagesMarkdown?: string;
  images: EmbeddedImage[];
  pendingItems: string[];
  references?: string[];
  tables?: { section: string; markdown: string }[];
}

function columnNames(sample: string, delimiter: string) {
  const columns: string[] = [];
  let value = "",
    quoted = false;
  for (let index = 0; index < sample.length; index++) {
    const char = sample[index]!;
    if (char === '"') {
      if (quoted && sample[index + 1] === '"') {
        value += '"';
        index++;
      } else quoted = !quoted;
    } else if (!quoted && (char === "\n" || char === "\r")) break;
    else if (!quoted && char === delimiter) {
      columns.push(value.trim());
      value = "";
    } else value += char;
  }
  return [...columns, value.trim()].filter(Boolean);
}

export async function prepareDocument(
  doc: IngestManifestDocument,
  sourceDir: string,
  mode: "manifest" | "directory",
  linkRefs: boolean,
  warnings: string[],
): Promise<PreparedDocument> {
  const result: PreparedDocument = { images: [], pendingItems: [] };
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
  if (mode === "directory" && (ext === ".csv" || ext === ".tsv")) {
    result.sha256 = await computeFileSha256(abs);
    const handle = await fs.open(abs, "r");
    try {
      const sample = Buffer.alloc(Math.min(size, 65536));
      const { bytesRead } = await handle.read(sample);
      const text = sample.toString("utf8", 0, bytesRead);
      doc.summary = oneLine(
        `Columns: ${columnNames(text, ext === ".csv" ? "," : "\t").join(", ")}`,
        560,
      );
      if (bytesRead === size && text.includes("\f")) {
        const pages = text.split("\f");
        result.pagesMarkdown = buildPaginatedDetailMarkdown(pages);
        doc.pageCount ??= pages.length;
      }
      if (linkRefs) result.references = extractReferenceLabels(text);
    } finally {
      await handle.close();
    }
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
    if (pdf.isScannedOrImageOnly) {
      warnings.push(
        `Scanned or image-only PDF "${doc.file}" (${pdf.pageCount} page(s)) yielded 0 extractable text characters; OCR or visual inspection required`,
      );
      result.pendingItems.push(
        `Scanned or image-only PDF (\`${doc.file}\`, ${pdf.pageCount} page(s)): 0 extractable text characters; OCR or live visual inspection required.`,
      );
      return result;
    }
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
    doc.summary ??= outline.summary ?? outline.firstParagraph;
    doc.sections ??= outline.sectionDetails;
  }
  return result;
}
