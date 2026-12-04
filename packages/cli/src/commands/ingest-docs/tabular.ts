import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import {
  computeFileSha256,
  extractReferenceLabels,
  rowsHeader,
  delimitedRecords,
} from "@open-livex-wiki/core";
import { buildPaginatedDetailMarkdown, oneLine, stripFileExt } from "./documents.js";
import type { IngestManifestDocument } from "./manifest.js";

export const MAX_INLINE_TABLE_BYTES = 16 * 1024 * 1024;

function dimensionSummary(headers: string[], valuesByColumn: Set<string>[]) {
  const dimensions: string[] = [];
  for (const [i, header] of headers.entries()) {
    const values = valuesByColumn[i];
    if (!values.size || values.size > 16) continue;
    const labels = [...values];
    const years = labels.every((v) => /^\d{4}$/.test(v) && +v >= 1900 && +v <= 2100);
    if (
      !years &&
      (labels.every((v) => /^[+-]?(?:\d{2,}|\d*\.\d+)$/.test(v)) ||
        /^(?:count|value|total|amount|quantity|rate|percent)$/i.test(header))
    )
      continue;
    dimensions.push(`${header}: ${labels.join(", ")}`);
  }
  return dimensions.length ? ` Dimensions — ${dimensions.join("; ")}` : "";
}

export async function prepareTable(
  doc: IngestManifestDocument,
  abs: string,
  size: number,
  delimiter: string,
  linkRefs: boolean,
  options?: { maxInlineBytes?: number; warnings?: string[]; pendingItems?: string[] },
) {
  const maxInlineBytes = options?.maxInlineBytes ?? MAX_INLINE_TABLE_BYTES;
  if (size > maxInlineBytes) {
    options?.warnings?.push(
      `Tabular file "${doc.file}" (${size} bytes) exceeds inline row budget (${maxInlineBytes} bytes); full row index omitted — inspect raw source file directly`,
    );
    options?.pendingItems?.push(
      `Tabular source \`${doc.file}\` (${size} bytes) exceeds inline row budget (${maxInlineBytes} bytes); inspect the raw source file before certifying row values, completeness, or missing records.`,
    );
    const handle = await fs.open(abs, "r");
    try {
      const sample = Buffer.alloc(65536);
      const { bytesRead } = await handle.read(sample);
      const text = sample.toString("utf8", 0, bytesRead);
      const first = delimitedRecords(text.replace(/^\uFEFF/, ""), delimiter, true).next();
      const headers = first.done ? [] : first.value.cells;
      doc.summary ??= oneLine(
        `Columns: ${headers
          .map((s) => s.trim())
          .filter(Boolean)
          .join(", ")}`,
        560,
      );
      return {
        sha256: await computeFileSha256(abs),
        references: linkRefs ? extractReferenceLabels(text) : undefined,
      };
    } finally {
      await handle.close();
    }
  }
  const bytes = await fs.readFile(abs);
  const text = bytes.toString("utf8").replace(/^\uFEFF/, "");
  const records = delimitedRecords(text, delimiter);
  const header = records.next(),
    headers = header.done ? [] : header.value.cells;
  const values = headers.map(() => new Set<string>());
  const head: string[][] = [],
    tail: string[][] = [];
  let count = 0;
  for (const { cells } of records) {
    count++;
    for (let i = 0; i < headers.length; i++) {
      if (values[i].size > 16) continue;
      const value = cells[i]?.trim();
      if (value) values[i].add(value);
    }
    if (count <= 30) head.push(cells);
    else {
      if (tail.length === 10) tail.shift();
      tail.push(cells);
    }
  }
  const columns = headers.join(", ");
  if (!doc.summary) doc.intro = "";
  doc.summary ??= oneLine(
    `Columns: ${columns} (${count} rows).${dimensionSummary(headers, values)}`,
    560,
  );
  const section = "Table Data";
  doc.sections ??= [];
  if (!doc.sections.some((s) => s.title === section))
    doc.sections.push({
      title: section,
      summary: `${count} row(s) across columns: ${columns}`,
      tables: [
        { assetId: stripFileExt(doc.file), caption: `${doc.file} (${count} rows: ${columns})` },
      ],
    });
  const format = (row: string[]) =>
    `| ${row
      .map((cell) =>
        cell
          .replaceAll("\\", "\\\\")
          .replaceAll("|", "\\|")
          .replace(/\r\n?|\n/g, "<br>"),
      )
      .join(" | ")} |`;
  const markdown = [
    format(headers),
    format(headers.map(() => "---")),
    ...head.map(format),
    ...(count > 40
      ? [
          format(
            headers.map((_, i) => (i === 0 ? `… (${count - 40} middle rows in rows.md)` : "…")),
          ),
        ]
      : []),
    ...tail.map(format),
  ].join("\n");
  const pages = text.includes("\f") ? text.split("\f") : undefined;
  if (pages) doc.pageCount ??= pages.length;
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    tables: [{ section, markdown }],
    references: linkRefs ? extractReferenceLabels(text) : undefined,
    ...(pages ? { pagesMarkdown: buildPaginatedDetailMarkdown(pages) } : {}),
    rowsMarkdown: rowsHeader + text,
  };
}
