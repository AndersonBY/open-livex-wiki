import fs from "node:fs/promises";
import path from "node:path";
import {
  type Anchor,
  AnchorSchema,
  type CorpusSourceRef,
  computeFileSha256,
  DomainFrontmatterSchema,
  extractDesignatorMentions,
  isSafeContainedRelativePath,
  KEBAB_CASE_REGEX,
  loadWiki,
  SceneFrontmatterSchema,
  stringifySafeYaml,
  toPosixPath,
  type WikiConfig,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import {
  assertTargetWithinRoot,
  computeWikiRelativeOrAbsPosixPath,
  readWikiConfigFile,
  splitCsvList,
  writeFileAtomic,
  writeWikiConfigFile,
} from "../repo-utils.js";
import { formatPageRangeLabel } from "./discover.js";

export interface IngestDocsCommandOptions {
  wiki?: string;
  domain?: string;
  source?: string;
  maintainers?: string;
  confidence?: string;
  force?: boolean;
  json?: boolean;
}

export interface IngestManifestFigure {
  handle?: string;
  assetId: string;
  sectionTitle?: string;
  pageRange?: [number, number];
  scopeNote?: string;
}

export interface IngestManifestSection {
  title: string;
  pageRange?: [number, number];
  summary?: string;
  figures?: IngestManifestFigure[];
}

export interface IngestManifestDocument {
  file: string;
  sceneId?: string;
  title?: string;
  summary?: string;
  aliases?: string[];
  pageCount?: number;
  sections?: IngestManifestSection[];
}

export interface IngestManifest {
  source?: string;
  localPath?: string;
  documents: IngestManifestDocument[];
}

export interface IngestedSceneResult {
  id: string;
  relativePath: string;
  title: string;
  file: string;
  sha256?: string;
  sectionCount: number;
  figureCount: number;
  aliases: string[];
  status: "created" | "overwritten" | "skipped_existing";
}

export interface IngestDocsResult {
  ok: true;
  mode: "manifest" | "directory";
  wikiDir: string;
  domainId: string;
  source: string;
  sourceLocalPath: string;
  sourceRegistered: boolean;
  domainCreated: boolean;
  scenes: IngestedSceneResult[];
  warnings: string[];
}

export const DEFAULT_INGEST_CONFIDENCE = 0.85;

class IngestError extends Error {}

function fail(ctx: CliContext, json: boolean | undefined, msg: string): undefined {
  if (json) {
    writeJson(ctx.io, { ok: false, error: msg });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
  }
  ctx.exitCode = 1;
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optString(obj: Record<string, unknown>, key: string, where: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) {
    return undefined;
  }
  if (typeof v !== "string") {
    throw new IngestError(`${where}.${key} must be a string`);
  }
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optPageRange(
  obj: Record<string, unknown>,
  key: string,
  where: string,
): [number, number] | undefined {
  const v = obj[key];
  if (v === undefined || v === null) {
    return undefined;
  }
  if (
    !Array.isArray(v) ||
    v.length !== 2 ||
    !v.every((n) => Number.isInteger(n) && (n as number) > 0) ||
    (v[0] as number) > (v[1] as number)
  ) {
    throw new IngestError(
      `${where}.${key} must be [start, end] positive integers with start <= end`,
    );
  }
  return [v[0] as number, v[1] as number];
}

/** Parses and structurally validates an ingest manifest / bookmark outline JSON document. */
export function parseIngestManifest(raw: unknown): IngestManifest {
  const root: Record<string, unknown> = Array.isArray(raw)
    ? { documents: raw }
    : isRecord(raw)
      ? raw
      : {};
  if (!Array.isArray(root.documents)) {
    throw new IngestError(
      'Manifest must be an object with a "documents" array (or a top-level array of documents)',
    );
  }
  const documents = root.documents.map((rawDoc, di): IngestManifestDocument => {
    const where = `documents[${di}]`;
    if (!isRecord(rawDoc)) {
      throw new IngestError(`${where} must be an object`);
    }
    const file = optString(rawDoc, "file", where);
    if (!file) {
      throw new IngestError(`${where}.file is required`);
    }
    const aliasesRaw = rawDoc.aliases;
    if (
      aliasesRaw !== undefined &&
      (!Array.isArray(aliasesRaw) || !aliasesRaw.every((a) => typeof a === "string"))
    ) {
      throw new IngestError(`${where}.aliases must be an array of strings`);
    }
    const pageCountRaw = rawDoc.pageCount;
    if (
      pageCountRaw !== undefined &&
      (!Number.isInteger(pageCountRaw) || (pageCountRaw as number) < 1)
    ) {
      throw new IngestError(`${where}.pageCount must be a positive integer`);
    }
    const sectionsRaw = rawDoc.sections;
    if (sectionsRaw !== undefined && !Array.isArray(sectionsRaw)) {
      throw new IngestError(`${where}.sections must be an array`);
    }
    const sections = (sectionsRaw ?? []).map((rawSec, si): IngestManifestSection => {
      const sw = `${where}.sections[${si}]`;
      if (!isRecord(rawSec)) {
        throw new IngestError(`${sw} must be an object`);
      }
      const title = optString(rawSec, "title", sw);
      if (!title) {
        throw new IngestError(`${sw}.title is required`);
      }
      const figuresRaw = rawSec.figures;
      if (figuresRaw !== undefined && !Array.isArray(figuresRaw)) {
        throw new IngestError(`${sw}.figures must be an array`);
      }
      const figures = (figuresRaw ?? []).map((rawFig, fi): IngestManifestFigure => {
        const fw = `${sw}.figures[${fi}]`;
        if (!isRecord(rawFig)) {
          throw new IngestError(`${fw} must be an object`);
        }
        const assetId = optString(rawFig, "assetId", fw);
        if (!assetId) {
          throw new IngestError(`${fw}.assetId is required`);
        }
        return {
          assetId,
          ...(optString(rawFig, "handle", fw) ? { handle: optString(rawFig, "handle", fw) } : {}),
          ...(optString(rawFig, "sectionTitle", fw)
            ? { sectionTitle: optString(rawFig, "sectionTitle", fw) }
            : {}),
          ...(optPageRange(rawFig, "pageRange", fw)
            ? { pageRange: optPageRange(rawFig, "pageRange", fw) }
            : {}),
          ...(optString(rawFig, "scopeNote", fw)
            ? { scopeNote: optString(rawFig, "scopeNote", fw) }
            : {}),
        };
      });
      return {
        title,
        ...(optPageRange(rawSec, "pageRange", sw)
          ? { pageRange: optPageRange(rawSec, "pageRange", sw) }
          : {}),
        ...(optString(rawSec, "summary", sw) ? { summary: optString(rawSec, "summary", sw) } : {}),
        ...(figures.length > 0 ? { figures } : {}),
      };
    });
    return {
      file: toPosixPath(file),
      ...(optString(rawDoc, "sceneId", where)
        ? { sceneId: optString(rawDoc, "sceneId", where) }
        : {}),
      ...(optString(rawDoc, "title", where) ? { title: optString(rawDoc, "title", where) } : {}),
      ...(optString(rawDoc, "summary", where)
        ? { summary: optString(rawDoc, "summary", where) }
        : {}),
      ...(aliasesRaw
        ? { aliases: (aliasesRaw as string[]).map((a) => a.trim()).filter(Boolean) }
        : {}),
      ...(pageCountRaw !== undefined ? { pageCount: pageCountRaw as number } : {}),
      ...(sections.length > 0 ? { sections } : {}),
    };
  });

  return {
    ...(optString(root, "source", "manifest")
      ? { source: optString(root, "source", "manifest") }
      : {}),
    ...(optString(root, "localPath", "manifest")
      ? { localPath: optString(root, "localPath", "manifest") }
      : {}),
    documents,
  };
}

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

function oneLine(text: string, maxLen = 300): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1).trimEnd()}…` : collapsed;
}

function stripFileExt(file: string): string {
  return path.posix.basename(file).replace(/\.[^.]+$/, "");
}

function titleCaseFromId(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

async function isRegularFile(filePath: string): Promise<boolean> {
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
  firstParagraph?: string;
} {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceMarker = "";
  let title: string | undefined;
  const sections: string[] = [];
  let firstParagraph: string | undefined;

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
        sections.push(headingText);
      }
      continue;
    }
    const trimmed = line.trim();
    if (
      firstParagraph === undefined &&
      trimmed &&
      !/^#{1,6}\s/.test(trimmed) &&
      !/^(?:[-*_]\s*){3,}$/.test(trimmed) &&
      !trimmed.startsWith("|") &&
      !trimmed.startsWith("<")
    ) {
      firstParagraph = oneLine(trimmed.replace(/[*_`>]/g, ""), 240);
    }
  }
  return { ...(title ? { title } : {}), sections, ...(firstParagraph ? { firstParagraph } : {}) };
}

async function collectTextDocuments(rootDir: string, excludeDir: string): Promise<string[]> {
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
      } else if (entry.isFile() && /\.(?:md|markdown|txt)$/i.test(entry.name)) {
        results.push(toPosixPath(path.relative(rootDir, abs)));
      }
    }
  }

  await walk(rootDir);
  return results;
}

interface PlannedScene {
  doc: IngestManifestDocument;
  sceneId: string;
  sha256?: string;
}

function buildSceneMarkdown(options: {
  doc: IngestManifestDocument;
  title: string;
  summary: string;
  source: string;
  sha256?: string;
  modeLabel: string;
  sectionHandles: Map<IngestManifestFigure, string | undefined>;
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
    oneLine(summary, 600),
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
    lines.push(`- **Summary**: ${oneLine(summary, 600)}`);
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
      for (const fig of section.figures ?? []) {
        const handle = options.sectionHandles.get(fig);
        const figPages = formatPageRangeLabel(fig.pageRange);
        lines.push(
          `- **Figure**: ${handle ? `[${handle}] ` : ""}\`${fig.assetId}\`${figPages ? ` (${figPages})` : ""}${
            fig.scopeNote ? ` — scope: ${oneLine(fig.scopeNote, 300)}` : ""
          }`,
        );
      }
      lines.push("");
    });
  }

  lines.push("## 4. Pending Confirmations");
  lines.push("");
  lines.push("None");
  lines.push("");
  return lines.join("\n");
}

/**
 * `olw ingest-docs <inputPath>` — zero-dependency document corpus ingestion.
 * Mode 1: JSON manifest / bookmark outline (`*.json`). Mode 2: directory of `.md` / `.txt` documents.
 */
export async function runIngestDocsCommand(
  inputPath: string,
  options: IngestDocsCommandOptions,
  ctx: CliContext,
): Promise<IngestDocsResult | undefined> {
  try {
    const result = await ingestDocs(inputPath, options);
    if (options.json) {
      writeJson(ctx.io, result);
    } else {
      writeLine(
        ctx.io,
        pc.green(
          `Ingested ${result.scenes.filter((s) => s.status !== "skipped_existing").length}/${result.scenes.length} document(s) into domain "${result.domainId}" (source "${result.source}" -> ${result.sourceLocalPath}, mode=${result.mode})`,
        ),
      );
      if (result.sourceRegistered) {
        writeLine(ctx.io, pc.dim(`  Registered source "${result.source}" in wiki.config.yaml`));
      }
      if (result.domainCreated) {
        writeLine(ctx.io, pc.dim(`  Created domain index for "${result.domainId}"`));
      }
      for (const s of result.scenes) {
        const statusText =
          s.status === "skipped_existing"
            ? pc.yellow("[skipped: exists]")
            : pc.cyan(`[${s.status}]`);
        writeLine(
          ctx.io,
          `  ${statusText} ${pc.bold(s.id)} — ${s.title} ${pc.dim(
            `(${s.file}${s.sha256 ? ` sha256=${s.sha256.slice(0, 12)}…` : ""}, sections=${s.sectionCount}, figures=${s.figureCount})`,
          )}`,
        );
      }
      for (const w of result.warnings) {
        writeLine(ctx.io, pc.yellow(`  WARN: ${w}`));
      }
      writeLine(ctx.io, "");
      writeLine(
        ctx.io,
        pc.dim(`Next: olw validate --wiki "${result.wikiDir}" --strict --check-anchors`),
      );
    }
    return result;
  } catch (err) {
    return fail(ctx, options.json, err instanceof Error ? err.message : String(err));
  }
}

export async function ingestDocs(
  inputPath: string,
  options: IngestDocsCommandOptions,
): Promise<IngestDocsResult> {
  const domainId = options.domain?.trim() ?? "";
  if (!KEBAB_CASE_REGEX.test(domainId)) {
    throw new IngestError(
      `Invalid or missing --domain "${domainId}". Must be lowercase kebab-case (e.g. "defense-reports").`,
    );
  }
  const sourceFlag = options.source?.trim();
  if (sourceFlag !== undefined && !sourceFlag) {
    throw new IngestError("--source must not be empty");
  }
  let confidence = DEFAULT_INGEST_CONFIDENCE;
  if (options.confidence !== undefined) {
    confidence = Number(options.confidence);
    if (Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
      throw new IngestError(
        `Invalid --confidence "${options.confidence}". Must be between 0 and 1.`,
      );
    }
  }
  const maintainers = splitCsvList(options.maintainers ?? "@wiki-maintainers");
  if (maintainers.length === 0) {
    throw new IngestError("--maintainers must contain at least one handle");
  }

  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  const config: WikiConfig = await readWikiConfigFile(wikiDir);
  if ((config.infrastructureDomains ?? []).includes(domainId)) {
    throw new IngestError(
      `Domain "${domainId}" is an infrastructure domain; ingest-docs writes scene-index/v1 scenes into business domains only.`,
    );
  }

  const resolvedInput = path.resolve(inputPath);
  let inputStat: import("node:fs").Stats;
  try {
    inputStat = await fs.stat(resolvedInput);
  } catch {
    throw new IngestError(`Input path does not exist: ${resolvedInput}`);
  }

  const warnings: string[] = [];
  let mode: "manifest" | "directory";
  let sourceDir: string;
  let manifestSource: string | undefined;
  let documents: IngestManifestDocument[];

  if (inputStat.isFile() && /\.json$/i.test(resolvedInput)) {
    mode = "manifest";
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse((await fs.readFile(resolvedInput, "utf8")).replace(/^\uFEFF/, ""));
    } catch (err) {
      throw new IngestError(
        `Failed to parse manifest JSON "${resolvedInput}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const manifest = parseIngestManifest(parsedJson);
    manifestSource = manifest.source;
    sourceDir = path.resolve(path.dirname(resolvedInput), manifest.localPath ?? ".");
    documents = manifest.documents;
  } else if (inputStat.isDirectory()) {
    mode = "directory";
    sourceDir = resolvedInput;
    const files = await collectTextDocuments(sourceDir, wikiDir);
    documents = [];
    for (const file of files) {
      const text = await fs.readFile(path.join(sourceDir, file), "utf8");
      const outline = extractDocumentOutline(text);
      documents.push({
        file,
        title: outline.title ?? stripFileExt(file),
        ...(outline.firstParagraph ? { summary: outline.firstParagraph } : {}),
        ...(outline.sections.length > 0
          ? { sections: outline.sections.map((title) => ({ title })) }
          : {}),
      });
    }
  } else {
    throw new IngestError(
      `Unsupported input "${resolvedInput}": pass a JSON manifest (*.json) or a directory of .md/.txt documents.`,
    );
  }

  if (documents.length === 0) {
    throw new IngestError(`No documents found in "${resolvedInput}".`);
  }

  const source = sourceFlag ?? manifestSource ?? `${domainId}-corpus`;
  const sourceLocalPath = computeWikiRelativeOrAbsPosixPath(wikiDir, sourceDir);

  // Register (or verify) corpus source in wiki.config.yaml
  const existingSource = (config.sources ?? []).find(
    (s) => toPosixPath(s.source.trim()).toLowerCase() === source.toLowerCase(),
  );
  let sourceRegistered = false;
  let nextConfig: WikiConfig | undefined;
  if (!existingSource) {
    nextConfig = {
      ...config,
      sources: [
        ...(config.sources ?? []),
        {
          source,
          localPath: sourceLocalPath,
          description: `Document corpus ingested via olw ingest-docs (${mode})`,
        },
      ],
    };
    sourceRegistered = true;
  } else {
    const existingAbs = existingSource.localPath
      ? path.resolve(wikiDir, existingSource.localPath)
      : undefined;
    if (!existingAbs || path.relative(existingAbs, sourceDir) !== "") {
      if (!options.force) {
        throw new IngestError(
          `Source "${source}" is already registered in wiki.config.yaml with localPath "${existingSource.localPath ?? "(none)"}" which differs from "${sourceLocalPath}". Pass --force to update it or choose another --source.`,
        );
      }
      nextConfig = {
        ...config,
        sources: (config.sources ?? []).map((s) =>
          s === existingSource ? { ...s, localPath: sourceLocalPath } : s,
        ),
      };
      warnings.push(`Updated localPath of existing source "${source}" to "${sourceLocalPath}"`);
    }
  }

  // Load existing wiki to avoid alias collisions and sceneId clashes
  const existingWiki = await loadWiki(wikiDir, { strict: false });
  const aliasOwners = new Map<string, string>();
  for (const scene of existingWiki.scenes.values()) {
    for (const alias of scene.frontmatter.aliases) {
      aliasOwners.set(alias.trim().toLowerCase(), scene.id);
    }
  }

  // Plan scenes (unique sceneIds, sha256, file validation)
  const planned: PlannedScene[] = [];
  const usedSceneIds = new Set<string>();
  for (const [idx, doc] of documents.entries()) {
    if (!isSafeContainedRelativePath(doc.file)) {
      throw new IngestError(
        `documents[${idx}].file "${doc.file}" must be a relative path contained inside the source directory`,
      );
    }
    let sceneId = doc.sceneId;
    if (sceneId !== undefined && !KEBAB_CASE_REGEX.test(sceneId)) {
      throw new IngestError(`documents[${idx}].sceneId "${sceneId}" must be lowercase kebab-case`);
    }
    if (!sceneId) {
      sceneId =
        slugifyKebab(doc.title ?? "") || slugifyKebab(stripFileExt(doc.file)) || `doc-${idx + 1}`;
    }
    if (usedSceneIds.has(sceneId)) {
      if (doc.sceneId) {
        throw new IngestError(`Duplicate sceneId "${sceneId}" in input`);
      }
      let n = 2;
      while (usedSceneIds.has(`${sceneId}-${n}`)) {
        n += 1;
      }
      sceneId = `${sceneId}-${n}`;
    }
    usedSceneIds.add(sceneId);

    const absFile = path.resolve(sourceDir, doc.file);
    let sha256: string | undefined;
    if (await isRegularFile(absFile)) {
      sha256 = await computeFileSha256(absFile);
    } else {
      warnings.push(
        `Document file "${doc.file}" not found under "${sourceLocalPath}"; sha256 omitted (olw validate --check-anchors will report it)`,
      );
    }
    planned.push({ doc, sceneId, ...(sha256 ? { sha256 } : {}) });
  }

  const domainsDir = config.domainsDir || "domains";

  // Create domain index if missing
  const domainIndexPath = path.resolve(wikiDir, domainsDir, domainId, "index.md");
  assertTargetWithinRoot(wikiDir, domainIndexPath);
  let domainCreated = false;
  if (!(await isRegularFile(domainIndexPath))) {
    const domainTitle = titleCaseFromId(domainId);
    const domainFm = DomainFrontmatterSchema.parse({
      schema: "domain-index/v1",
      domainId,
      title: domainTitle,
      aliases: [],
      summary: `Document-corpus knowledge for ${domainTitle}, ingested from source "${source}".`,
      maintainers,
    });
    const domainBody = [
      "---",
      stringifySafeYaml(domainFm).trimEnd(),
      "---",
      "",
      `# ${domainTitle}`,
      "",
      "## Domain Identity & Boundaries",
      "",
      `- **In Scope**: Documents from corpus source \`${source}\` ingested via \`olw ingest-docs\`, one scene per document with section/figure anchors.`,
      "- **Out of Scope**: Source-code scenes and shared infrastructure (owned by their own domains).",
      "",
    ].join("\n");
    await writeFileAtomic(domainIndexPath, domainBody, wikiDir);
    domainCreated = true;
  }

  const modeLabel =
    mode === "manifest" ? "JSON bookmark-outline manifest" : "Markdown/text heading scan";
  const sceneResults: IngestedSceneResult[] = [];

  for (const plan of planned) {
    const { doc, sceneId, sha256 } = plan;
    const id = `${domainId}/${sceneId}`;
    const targetPath = path.resolve(wikiDir, domainsDir, domainId, sceneId, "index.md");
    assertTargetWithinRoot(wikiDir, targetPath);
    const relativePath = toPosixPath(path.relative(wikiDir, targetPath));
    const title = doc.title ?? stripFileExt(doc.file);
    const sections = doc.sections ?? [];
    const figureCount = sections.reduce((n, s) => n + (s.figures?.length ?? 0), 0);

    const exists = await isRegularFile(targetPath);
    const existingOwnedId = existingWiki.scenes.has(id) ? id : undefined;
    if (exists && !options.force) {
      warnings.push(`Scene "${id}" already exists at "${relativePath}"; pass --force to overwrite`);
      sceneResults.push({
        id,
        relativePath,
        title,
        file: doc.file,
        ...(sha256 ? { sha256 } : {}),
        sectionCount: sections.length,
        figureCount,
        aliases: existingWiki.scenes.get(id)?.frontmatter.aliases ?? [],
        status: "skipped_existing",
      });
      continue;
    }

    // Aliases: explicit + designator mentions from title / filename / summary (deduped, collision-free)
    const candidateAliases = [
      ...(doc.aliases ?? []),
      ...extractDesignatorMentions(
        [title, stripFileExt(doc.file), doc.summary ?? ""].join(" "),
      ).map((m) => m.raw),
    ];
    const aliases: string[] = [];
    const seenAliasKeys = new Set<string>();
    for (const raw of candidateAliases) {
      const alias = oneLine(raw, 120);
      const key = alias.toLowerCase();
      if (!alias || seenAliasKeys.has(key)) {
        continue;
      }
      const owner = aliasOwners.get(key);
      if (owner && owner !== existingOwnedId && owner !== id) {
        warnings.push(`Alias "${alias}" on "${id}" skipped: already owned by "${owner}"`);
        continue;
      }
      seenAliasKeys.add(key);
      aliases.push(alias);
    }
    for (const alias of aliases) {
      aliasOwners.set(alias.toLowerCase(), id);
    }

    const summary =
      doc.summary ??
      `Outline of "${oneLine(title, 160)}" (${doc.file}${doc.pageCount ? `, ${doc.pageCount} pages` : ""}) from corpus source "${source}".`;

    const sourceRef: CorpusSourceRef = {
      source,
      path: doc.file,
      ...(sha256 ? { sha256 } : {}),
      ...(doc.pageCount ? { pageCount: doc.pageCount } : {}),
    };

    const anchors: Anchor[] = [
      {
        source,
        file: doc.file,
        kind: "document",
        ...(doc.pageCount ? { pageRange: [1, doc.pageCount] as [number, number] } : {}),
      },
    ];
    const figureHandles = new Map<IngestManifestFigure, string | undefined>();
    for (const section of sections) {
      anchors.push({
        source,
        file: doc.file,
        kind: "section",
        sectionTitle: oneLine(section.title, 200),
        ...(section.pageRange ? { pageRange: section.pageRange } : {}),
      });
      for (const fig of section.figures ?? []) {
        figureHandles.set(fig, fig.handle);
        anchors.push({
          source,
          file: doc.file,
          kind: "figure",
          assetId: fig.assetId,
          sectionTitle: oneLine(fig.sectionTitle ?? section.title, 200),
          ...(fig.handle ? { handle: fig.handle } : {}),
          ...(fig.pageRange ? { pageRange: fig.pageRange } : {}),
          ...(fig.scopeNote ? { scopeNote: oneLine(fig.scopeNote, 400) } : {}),
        });
      }
    }
    for (const [ai, anchor] of anchors.entries()) {
      const check = AnchorSchema.safeParse(anchor);
      if (!check.success) {
        throw new IngestError(
          `Invalid anchor #${ai + 1} for "${id}": ${check.error.issues.map((i) => i.message).join("; ")}`,
        );
      }
    }

    const frontmatter = SceneFrontmatterSchema.parse({
      schema: "scene-index/v1",
      sceneId,
      title: oneLine(title, 200),
      aliases,
      summary: oneLine(summary, 600),
      maintainers,
      confidence,
      dependsOn: [],
      repositories: [],
      sources: [sourceRef],
      anchors,
    });

    const body = buildSceneMarkdown({
      doc,
      title,
      summary,
      source,
      ...(sha256 ? { sha256 } : {}),
      modeLabel,
      sectionHandles: figureHandles,
    });
    await writeFileAtomic(
      targetPath,
      ["---", stringifySafeYaml(frontmatter).trimEnd(), "---", "", body].join("\n"),
      wikiDir,
    );
    sceneResults.push({
      id,
      relativePath,
      title: frontmatter.title,
      file: doc.file,
      ...(sha256 ? { sha256 } : {}),
      sectionCount: sections.length,
      figureCount,
      aliases,
      status: exists ? "overwritten" : "created",
    });
  }

  if (nextConfig) {
    await writeWikiConfigFile(wikiDir, nextConfig);
  }

  return {
    ok: true,
    mode,
    wikiDir: toPosixPath(wikiDir),
    domainId,
    source,
    sourceLocalPath,
    sourceRegistered,
    domainCreated,
    scenes: sceneResults,
    warnings,
  };
}
