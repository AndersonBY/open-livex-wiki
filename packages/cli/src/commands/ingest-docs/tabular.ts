import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { computeFileSha256, extractReferenceLabels } from "@open-livex-wiki/core";
import { buildPaginatedDetailMarkdown, oneLine, rowsHeader, stripFileExt } from "./documents.js";
import { IngestError, type IngestManifestDocument } from "./manifest.js";

function* records(text: string, delimiter: string, partial = false): Generator<string[], void> {
  let row: string[] = [],
    field = "",
    quoted = false,
    endedQuote = false,
    started = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        endedQuote = true;
      }
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
      started = true;
      endedQuote = false;
    } else if (ch === "\n" || ch === "\r" || ch === "\f") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      yield started || field ? [...row, field] : [];
      row = [];
      field = "";
      started = endedQuote = false;
    } else if (ch === '"' && !field && !endedQuote) {
      quoted = started = true;
    } else {
      if (endedQuote || ch === '"')
        throw new IngestError("Unexpected character in delimited field");
      started = true;
      field += ch;
    }
  }
  if (quoted && !partial) throw new IngestError("Unclosed quoted field in delimited record");
  if (started) yield [...row, field];
}

function dimensionSummary(headers: string[], rows: string[][]) {
  const dimensions: string[] = [];
  for (const [i, header] of headers.entries()) {
    const values = new Set<string>();
    for (const row of rows) {
      const value = row[i]?.trim();
      if (value) values.add(value);
      if (values.size > 16) break;
    }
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
) {
  if (size > 512 * 1024) {
    const handle = await fs.open(abs, "r");
    try {
      const sample = Buffer.alloc(65536);
      const { bytesRead } = await handle.read(sample);
      const text = sample.toString("utf8", 0, bytesRead);
      const first = records(text.replace(/^\uFEFF/, ""), delimiter, true).next();
      const headers = first.done ? [] : first.value;
      doc.summary = oneLine(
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
  const text = bytes.toString("utf8");
  doc.intro = "";
  const rows = [...records(text.replace(/^\uFEFF/, ""), delimiter)];
  while (rows.at(-1)?.length === 0) rows.pop();
  const headers = rows.shift() ?? [];
  const columns = headers.join(", ");
  doc.summary = oneLine(
    `Columns: ${columns} (${rows.length} rows).${dimensionSummary(headers, rows)}`,
    560,
  );
  const section = "Table Data";
  doc.sections = [
    {
      title: section,
      summary: `${rows.length} row(s) across columns: ${columns}`,
      tables: [
        {
          assetId: stripFileExt(doc.file),
          caption: `${doc.file} (${rows.length} rows: ${columns})`,
        },
      ],
    },
  ];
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
    ...rows.slice(0, 500).map(format),
  ].join("\n");
  const pages = text.includes("\f") ? text.split("\f") : undefined;
  if (pages) doc.pageCount ??= pages.length;
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    tables: [{ section, markdown }],
    references: linkRefs ? extractReferenceLabels(text) : undefined,
    ...(pages
      ? { pagesMarkdown: buildPaginatedDetailMarkdown(pages) }
      : { rowsMarkdown: rowsHeader + text.replace(/\r\n/g, "\n").trimEnd() + "\n" }),
  };
}
