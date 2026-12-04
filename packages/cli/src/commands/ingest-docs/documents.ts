import fs from "node:fs/promises";
import path from "node:path";
import {
  type Anchor,
  type SourcePageRawMapEntry,
  AnchorSchema,
  rowsHeader,
  sourceHeader,
  extractReferenceLabels,
  toPosixPath,
} from "@open-livex-wiki/core";
import { formatPageRangeLabel } from "../discover.js";
import {
  type IngestManifestDocument,
  IngestError,
  type IngestManifestFigure,
  sectionAssets,
} from "./manifest.js";

/** Converts arbitrary text into a kebab-case identifier (ASCII only), or "" when nothing remains. */
export function slugifyKebab(text: string, maxLen = 60): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, maxLen).replace(/-+$/g, "");
}

export function oneLine(text: string, maxLen = 300): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1).trimEnd()}…` : collapsed;
}

export function stripFileExt(file: string): string {
  return path.posix.basename(file).replace(/\.[^.]+$/, "");
}

export function titleCaseFromId(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

export async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

/** Extracts `#` / `##` headings (outside fenced code blocks) from Markdown / plain-text documents. */
export function extractDocumentOutline(text: string): {
  title?: string;
  sections: string[];
  intro?: string;
  firstParagraph?: string;
  summary?: string;
  sectionDetails: Array<{ title: string; summary?: string; body?: string }>;
} {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceMarker = "";
  let title: string | undefined;
  const sections: string[] = [];
  const sectionDetails: Array<{ title: string; summary?: string; body?: string }> = [];
  const seen = new Set<string>();
  let firstParagraph: string | undefined;
  const paragraphs: string[][] = [[]];
  let introduction: string | undefined;

  for (const line of lines) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence?.[1]) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1];
      } else if (line.trim().startsWith(fenceMarker)) {
        inFence = false;
      }
      continue;
    }
    if (inFence) {
      continue;
    }
    const heading = /^ {0,3}(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading?.[1] && heading[2]) {
      const headingText = oneLine(heading[2], 200);
      if (!headingText) {
        continue;
      }
      if (heading[1].length === 1 && title === undefined) {
        title = headingText;
      } else {
        paragraphs.push([]);
        sections.push(headingText);
        sectionDetails.push({ title: headingText });
      }
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) paragraphs.at(-1)!.push("");
    if (
      trimmed &&
      !/^#{1,6}\s/.test(trimmed) &&
      !/^(?:[-*_]\s*){3,}$/.test(trimmed) &&
      !trimmed.startsWith("|") &&
      !/^<(?:[A-Za-z/!]|\?)/.test(trimmed)
    ) {
      paragraphs.at(-1)!.push(line);
      const sentence = trimmed.replace(/\s+/g, " ");
      if (!sentence || seen.has(sentence)) continue;
      seen.add(sentence);
      firstParagraph ??= oneLine(sentence, 240);
      const section = sectionDetails.at(-1);
      if (!section) introduction ??= oneLine(sentence, 160);
      if (section && (section.summary?.length ?? 0) < 400)
        section.summary = oneLine([section.summary, sentence].filter(Boolean).join(" "), 400);
    }
  }
  const intro = introduction ?? "";
  const substantive = sectionDetails.filter((section) => section.summary);
  const budget = Math.floor((560 - intro.length) / Math.max(1, substantive.length));
  const summary = [
    intro,
    ...substantive.map((section) =>
      oneLine(`${section.title}: ${section.summary}`, Math.max(1, budget - 1)),
    ),
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 560);
  function verbatim(lines: string[], limit: number) {
    const kept: string[] = [];
    for (let i = 0; i < lines.length; ) {
      const line = lines[i]!;
      let end = i + 1;
      while (end < lines.length && lines[end] === line) end++;
      const count = end - i;
      kept.push(...Array<string>(count > 3 ? 1 : count).fill(line));
      i = end;
    }
    return kept.join("\n").trim().slice(0, limit) || undefined;
  }
  for (const [index, section] of sectionDetails.entries())
    section.body = verbatim(paragraphs[index + 1]!, 4000);
  return {
    title,
    sections,
    firstParagraph,
    intro: verbatim(paragraphs[0]!, 600),
    summary: summary || undefined,
    sectionDetails,
  };
}

export async function collectTextDocuments(rootDir: string, excludeDir: string): Promise<string[]> {
  const results: string[] = [];
  const excludeKey = path.resolve(excludeDir).toLowerCase();

  async function walk(dir: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") {
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Never ingest the wiki repository itself when it lives inside the corpus directory
        if (path.resolve(abs).toLowerCase() === excludeKey) {
          continue;
        }
        await walk(abs);
      } else if (entry.isFile() && /\.(?:md|markdown|txt|csv|tsv|pdf|docx)$/i.test(entry.name)) {
        results.push(toPosixPath(path.relative(rootDir, abs)));
      }
    }
  }

  await walk(rootDir);
  return results;
}

export function buildPaginatedDetailMarkdown(
  rawPages: string[],
  options?: { includeRawMap?: boolean },
): string {
  const trimmed = rawPages.map((page) => page.replace(/\r\n/g, "\n").trim());
  const lengths = trimmed.map((page) => page.length);
  let header = `# Source Pages\n<!-- olw-page-lengths: ${JSON.stringify(lengths)} -->`;
  if (options?.includeRawMap ?? rawPages.some((p) => p.includes("\r") || p !== p.trim())) {
    let rawStart = 0;
    const rawMap = rawPages.map((page): SourcePageRawMapEntry => {
      const afterLead = page.trimStart();
      const lead = page.slice(0, page.length - afterLead.length);
      const core = afterLead.trimEnd();
      const trail = afterLead.slice(core.length);
      const entry: SourcePageRawMapEntry = {
        rawStart,
        leadTrim: lead.length,
        cr: Array.from(core.matchAll(/\r\n/g), (match, index) => match.index - index),
        ...(lead ? { lead } : {}),
        ...(trail ? { trail } : {}),
      };
      rawStart += page.length + 1;
      return entry;
    });
    header += `\n<!-- olw-page-raw-map: ${JSON.stringify(rawMap)} -->`;
  }
  return (
    [header, ...trimmed.map((page, i) => `## Page ${i + 1} (p.${i + 1})\n\n${page}`)].join("\n\n") +
    "\n"
  );
}

export function isGeneratedPageDetail(detail: { name: string; raw: string }): boolean {
  return (
    detail.name === "pages" &&
    /^# Source Pages\r?\n(?:<!-- olw-page-lengths: \[[0-9,\s]*\] -->\r?\n(?:<!-- olw-page-raw-map: \[[^\n]*\] -->\r?\n)?)?\r?\n## Page 1 \(p\.1\)(?:\r?\n|$)/.test(
      detail.raw,
    )
  );
}

export function isGeneratedRowsDetail(detail: { name: string; raw: string }) {
  return detail.name === "rows" && detail.raw.replace(/\r\n/g, "\n").startsWith(rowsHeader);
}

export function isGeneratedSourceDetail(detail: { name: string; raw: string }) {
  return detail.name === "source" && detail.raw.replace(/\r\n/g, "\n").startsWith(sourceHeader);
}

export function buildDocumentAnchors(
  doc: IngestManifestDocument,
  source: string,
  id: string,
): Anchor[] {
  const location = { source, file: doc.file };
  const anchors: Anchor[] = [
    { ...location, kind: "document", pageRange: doc.pageCount ? [1, doc.pageCount] : undefined },
  ];
  for (const section of doc.sections ?? []) {
    anchors.push({
      ...location,
      kind: "section",
      sectionTitle: oneLine(section.title, 200),
      pageRange: section.pageRange,
    });
    for (const { asset, kind } of sectionAssets(section))
      anchors.push({
        ...location,
        ...asset,
        kind,
        sectionTitle: oneLine(asset.sectionTitle ?? section.title, 200),
        scopeNote: asset.scopeNote ? oneLine(asset.scopeNote, 400) : undefined,
      });
  }
  return anchors.map((anchor, index) => {
    const check = AnchorSchema.safeParse(anchor);
    if (!check.success)
      throw new IngestError(
        `Invalid anchor #${index + 1} for "${id}": ${check.error.issues.map((issue) => issue.message).join("; ")}`,
      );
    return check.data;
  });
}

export function buildSceneMarkdown(options: {
  doc: IngestManifestDocument;
  title: string;
  summary: string;
  source: string;
  sha256?: string;
  modeLabel: string;
  hadExplicitSummary?: boolean;
  hasPages?: boolean;
  pendingItems?: readonly string[];
  tables?: readonly { section: string; markdown: string }[];
  referenceLabels?: readonly string[];
  sectionHandles?: Map<IngestManifestFigure, string | undefined>;
}): string {
  const { doc, title, summary, source, sha256, modeLabel } = options;
  const today = new Date().toISOString().slice(0, 10);
  const shaShort = sha256 ? sha256.slice(0, 12) : undefined;
  const baseline = shaShort
    ? `\`${source}:${doc.file}@sha256:${shaShort}\``
    : `\`${source}:${doc.file}\``;
  const lines: string[] = [
    `# ${oneLine(title, 200)}`,
    "",
    "## 1. Business Background",
    "",
    oneLine(
      doc.sections?.length
        ? doc.intro ||
            (modeLabel === "JSON bookmark-outline manifest" && doc.intro === undefined
              ? summary
              : `Source document: ${doc.file}`)
        : summary,
      640,
    ),
    "",
    `- **Corpus Source**: \`${source}\` → \`${doc.file}\`${shaShort ? ` (sha256 \`${shaShort}…\`)` : ""}${
      doc.pageCount ? ` | ${doc.pageCount} pages` : ""
    }`,
    `- **Ingestion**: Generated by \`olw ingest-docs\` from a ${modeLabel}; chain entries mirror the document outline and cite deterministic section/figure anchors.`,
    "",
    "## 2. Change History",
    "",
    "| Date | Summary | Source Baseline |",
    "| --- | --- | --- |",
    `| ${today} | Ingested document outline via \`olw ingest-docs\` | ${baseline} |`,
    "",
    "## 3. Chain Details",
    "",
  ];

  const sections = doc.sections ?? [];
  if (sections.length === 0) {
    lines.push(`### Document Overview (${doc.file})`);
    lines.push("");
    lines.push(`- **Location**: \`${doc.file}\`${doc.pageCount ? ` pp.1-${doc.pageCount}` : ""}`);
    const label =
      modeLabel === "JSON bookmark-outline manifest" && options.hadExplicitSummary
        ? "Retrieval Summary (Derived — cite Verbatim Source for quotes)"
        : "Summary";
    lines.push(`- **${label}**: ${oneLine(summary, 640)}`);
    lines.push("");
  } else {
    sections.forEach((section, idx) => {
      const pages = formatPageRangeLabel(section.pageRange);
      lines.push(
        `### Section ${idx + 1}: ${oneLine(section.title, 200)}${pages ? ` (${pages})` : ""}`,
      );
      lines.push("");
      lines.push(`- **Location**: \`${doc.file}\`${pages ? ` ${pages}` : ""}`);
      if (section.summary) {
        lines.push(`- **Summary**: ${oneLine(section.summary, 600)}`);
      }
      if (
        !options.hasPages &&
        section.body &&
        section.body.replace(/\s+/g, " ") !== section.summary
      )
        lines.push("", section.body, "");
      for (const table of options.tables ?? [])
        if (table.section === section.title) lines.push("", table.markdown, "");
      for (const { kind, asset: fig } of sectionAssets(section)) {
        const handle = options.sectionHandles ? options.sectionHandles.get(fig) : fig.handle;
        const figPages = formatPageRangeLabel(fig.pageRange);
        lines.push(
          `- **${kind === "table" ? "Table" : "Figure"}**: ${handle ? `[${handle}] ` : ""}\`${fig.assetId}\`${figPages ? ` (${figPages})` : ""}${
            fig.caption ? ` — ${oneLine(fig.caption)}` : ""
          }${fig.scopeNote ? ` — scope: ${oneLine(fig.scopeNote, 300)}` : ""}`,
        );
      }
      lines.push("");
    });
  }

  if (options.referenceLabels?.length) {
    // Preserve identifiers from source paragraphs omitted by the outline for incremental ingests.
    const recorded = new Set(extractReferenceLabels(lines.join("\n")));
    const omitted = options.referenceLabels.filter((code) => !recorded.has(code));
    if (omitted.length) lines.push(`Document references: ${omitted.join(", ")}`, "");
  }
  for (const table of options.tables ?? [])
    if (!sections.some((section) => section.title === table.section))
      lines.push("", table.markdown, "");
  lines.push("## 4. Pending Confirmations");
  lines.push("");
  lines.push(
    ...(options.pendingItems?.length ? options.pendingItems.map((item) => `- ${item}`) : ["None"]),
  );
  lines.push("");
  return lines.join("\n");
}
