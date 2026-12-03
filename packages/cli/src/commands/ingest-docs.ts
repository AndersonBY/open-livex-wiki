import fs from "node:fs/promises";
import path from "node:path";
import {
  type Anchor,
  AnchorSchema,
  type CorpusSourceRef,
  type SkippedHubCode,
  extractReferenceLabels,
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
import {
  buildPaginatedDetailMarkdown,
  buildSceneMarkdown,
  collectTextDocuments,
  extractDocumentOutline,
  isGeneratedPageDetail,
  isRegularFile,
  oneLine,
  slugifyKebab,
  stripFileExt,
  titleCaseFromId,
} from "./ingest-docs/documents.js";
import {
  IngestError,
  type IngestManifestDocument,
  sectionAssets,
  parseIngestManifest,
} from "./ingest-docs/manifest.js";

import {
  manualDependencies,
  type PendingScene,
  syncReferences,
} from "./ingest-docs/reference-sync.js";

export { extractDocumentOutline, slugifyKebab } from "./ingest-docs/documents.js";
export {
  type IngestManifest,
  type IngestManifestDocument,
  type IngestManifestFigure,
  type IngestManifestSection,
  parseIngestManifest,
} from "./ingest-docs/manifest.js";

export interface IngestDocsCommandOptions {
  wiki?: string;
  domain?: string;
  source?: string;
  maintainers?: string;
  confidence?: string;
  force?: boolean;
  linkRefs?: boolean;
  preserveUnmarkedDerived?: boolean;
  keepEdge?: string[];
  refScope?: string;
  json?: boolean;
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
  linkedEdgeCount: number;
  ambiguousReferenceCodes: string[];
  skippedHubCodes: SkippedHubCode[];
  warnings: string[];
}

export const DEFAULT_INGEST_CONFIDENCE = 0.85;

function fail(ctx: CliContext, json: boolean | undefined, msg: string): undefined {
  if (json) {
    writeJson(ctx.io, { ok: false, error: msg });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
  }
  ctx.exitCode = 1;
  return undefined;
}

interface PlannedScene {
  doc: IngestManifestDocument;
  sceneId: string;
  sha256?: string;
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
      if (result.linkedEdgeCount || result.ambiguousReferenceCodes.length) {
        writeLine(
          ctx.io,
          `  Linked ${result.linkedEdgeCount} reference edge(s)${result.ambiguousReferenceCodes.length ? `; ambiguous codes: ${result.ambiguousReferenceCodes.join(", ")}` : ""}`,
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
  const refScope = options.refScope ?? "auto";
  if (refScope !== "auto" && refScope !== "series-year" && refScope !== "global")
    throw new IngestError("Invalid --ref-scope. Expected auto, series-year, or global.");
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
  const sourceReferences = new Map<string, string[]>();
  const pagination = new Map<string, { count: number; markdown: string }>();
  function recordPagination(file: string, text: string) {
    if (!text.includes("\f")) return;
    const pages = text.replace(/\r\n/g, "\n").split("\f");
    pagination.set(file, { count: pages.length, markdown: buildPaginatedDetailMarkdown(pages) });
  }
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
      const buffer = await fs.readFile(path.join(sourceDir, file));
      const text = buffer.toString("utf8");
      if (buffer.length <= 4_000_000) recordPagination(file, text);
      if (options.linkRefs !== false) sourceReferences.set(file, extractReferenceLabels(text));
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
      if (
        mode === "manifest" &&
        /\.(?:md|markdown|txt|csv)$/i.test(doc.file) &&
        (await fs.stat(absFile)).size <= 4_000_000
      ) {
        const text = await fs.readFile(absFile, "utf8");
        recordPagination(doc.file, text);
        if (options.linkRefs !== false)
          sourceReferences.set(doc.file, extractReferenceLabels(text));
      }
    } else {
      warnings.push(
        `Document file "${doc.file}" not found under "${sourceLocalPath}"; sha256 omitted (olw validate --check-anchors will report it)`,
      );
    }
    doc.pageCount ??= pagination.get(doc.file)?.count;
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

  const pending = new Map<string, PendingScene>();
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
    for (const section of sections) {
      anchors.push({
        source,
        file: doc.file,
        kind: "section",
        sectionTitle: oneLine(section.title, 200),
        ...(section.pageRange ? { pageRange: section.pageRange } : {}),
      });
      for (const { kind, asset: fig } of sectionAssets(section)) {
        anchors.push({
          source,
          file: doc.file,
          kind,
          ...(fig.caption ? { caption: fig.caption } : {}),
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
      dependsOn:
        options.linkRefs === false
          ? manualDependencies(existingWiki.scenes.get(id)?.frontmatter)
          : [],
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
      referenceLabels: sourceReferences.get(doc.file),
    });
    pending.set(id, {
      domainId,
      targetPath,
      frontmatter,
      body,
      pagesMarkdown: pagination.get(doc.file)?.markdown,
    });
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

  const links =
    options.linkRefs === false
      ? undefined
      : await syncReferences(
          existingWiki,
          pending,
          refScope,
          options.preserveUnmarkedDerived,
          options.keepEdge,
        );
  for (const [id, { targetPath, frontmatter, body, pagesMarkdown }] of pending) {
    const content = ["---", stringifySafeYaml(frontmatter).trimEnd(), "---", "", body].join("\n");
    if (content !== existingWiki.scenes.get(id)?.raw)
      await writeFileAtomic(targetPath, content, wikiDir);
    const pagesPath = path.join(path.dirname(targetPath), "pages.md");
    const previousPages = existingWiki.scenes.get(id)?.details.find((d) => d.name === "pages");
    if (pagesMarkdown !== undefined) {
      if (pagesMarkdown !== previousPages?.raw)
        await writeFileAtomic(pagesPath, pagesMarkdown, wikiDir);
    } else if (options.force && previousPages && isGeneratedPageDetail(previousPages)) {
      assertTargetWithinRoot(wikiDir, pagesPath);
      await fs.unlink(pagesPath);
    }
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
    linkedEdgeCount: links?.edgeCount ?? 0,
    ambiguousReferenceCodes: links?.ambiguousCodes ?? [],
    skippedHubCodes: links?.skippedHubCodes ?? [],
    warnings,
  };
}
