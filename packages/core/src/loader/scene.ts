import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { type FrontmatterParseResult, parseFrontmatterMarkdown } from "../frontmatter.js";
import { InfrastructureFrontmatterSchema, SceneFrontmatterSchema } from "../schemas.js";
import type { DetailDoc, LoadWikiOptions, SceneDoc, WikiLoadParseError } from "../types.js";
import { extractMarkdownHeadings, parseSceneMarkdownStructure, toPosixPath } from "../utils.js";
import { isSafeContainedRelativePath } from "../utils/paths.js";
import { computeFileSha256 } from "../validator/source-resolver.js";
import { isPathStrictlyInsideRoot, isRealpathStrictlyInside } from "./paths.js";

export interface LoadedSceneTaskResult {
  domainIndex: number;
  canonicalSceneId: string;
  sceneDoc?: SceneDoc;
  errors: WikiLoadParseError[];
}

export interface SceneTask {
  domainIndex: number;
  folderDomainId: string;
  domainDirPath: string;
  sceneDirEntry: Dirent;
}

async function inspectCachedMedia(
  root: string,
  rootRealPath: string,
  mediaPath: string,
  sha256: string,
): Promise<NonNullable<SceneDoc["cachedMedia"]>[number]> {
  const file = path.resolve(root, mediaPath);
  if (!isSafeContainedRelativePath(mediaPath) || !isPathStrictlyInsideRoot(root, file))
    return { integrity: "mismatch" };
  // Only an absent directory entry is optional for non-ingested scenes. A dangling link is invalid.
  try {
    await fs.lstat(file);
  } catch (error) {
    return {
      integrity:
        error instanceof Error && "code" in error && error.code === "ENOENT"
          ? "missing"
          : "mismatch",
    };
  }
  if (!(await isRealpathStrictlyInside(rootRealPath, file))) return { integrity: "mismatch" };
  try {
    if (!(await fs.stat(file)).isFile()) return { integrity: "mismatch" };
    const digest = await computeFileSha256(file);
    return { integrity: digest === sha256.toLowerCase() ? "ok" : "mismatch", digest };
  } catch {
    return { integrity: "mismatch" };
  }
}

export async function loadScene(
  task: SceneTask,
  resolvedRoot: string,
  rootRealPath: string,
  options: LoadWikiOptions,
): Promise<LoadedSceneTaskResult> {
  const { domainIndex, folderDomainId, domainDirPath, sceneDirEntry } = task;
  const folderSceneId = sceneDirEntry.name;
  const sceneDirPath = path.join(domainDirPath, folderSceneId);
  const sceneIndexPath = path.join(sceneDirPath, "index.md");
  const sceneRelPath = toPosixPath(path.relative(resolvedRoot, sceneIndexPath));
  const canonicalSceneId = `${folderDomainId}/${folderSceneId}`;
  const errors: WikiLoadParseError[] = [];

  if (sceneDirEntry.isSymbolicLink()) {
    if (!(await isRealpathStrictlyInside(rootRealPath, sceneDirPath))) {
      const msg = `Scene directory "${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}" escapes wiki root via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      errors.push({
        relativePath: toPosixPath(path.relative(resolvedRoot, sceneDirPath)),
        filePath: sceneDirPath,
        entityId: canonicalSceneId,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      return { domainIndex, canonicalSceneId, errors };
    }
    try {
      const sceneStat = await fs.stat(sceneDirPath);
      if (!sceneStat.isDirectory()) {
        return { domainIndex, canonicalSceneId, errors };
      }
    } catch {
      return { domainIndex, canonicalSceneId, errors };
    }
  }

  let sceneFiles: Dirent[];
  try {
    sceneFiles = await fs.readdir(sceneDirPath, { withFileTypes: true });
  } catch {
    return { domainIndex, canonicalSceneId, errors };
  }

  const indexEntry = sceneFiles.find((f) => f.name === "index.md");
  if (!indexEntry) {
    const msg = `Missing index.md in scene directory ${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}`;
    if (options.strict) {
      throw new Error(msg);
    }
    errors.push({
      relativePath: sceneRelPath,
      filePath: sceneIndexPath,
      entityId: canonicalSceneId,
      code: "MISSING_SCENE_INDEX",
      message: msg,
    });
    return { domainIndex, canonicalSceneId, errors };
  }

  if (indexEntry.isSymbolicLink()) {
    if (!(await isRealpathStrictlyInside(rootRealPath, sceneIndexPath))) {
      const msg = `Scene index "${sceneRelPath}" escapes wiki root via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      errors.push({
        relativePath: sceneRelPath,
        filePath: sceneIndexPath,
        entityId: canonicalSceneId,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      return { domainIndex, canonicalSceneId, errors };
    }
    try {
      if (!(await fs.stat(sceneIndexPath)).isFile()) {
        const msg = `Missing index.md in scene directory ${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}`;
        if (options.strict) {
          throw new Error(msg);
        }
        errors.push({
          relativePath: sceneRelPath,
          filePath: sceneIndexPath,
          entityId: canonicalSceneId,
          code: "MISSING_SCENE_INDEX",
          message: msg,
        });
        return { domainIndex, canonicalSceneId, errors };
      }
    } catch {
      const msg = `Missing index.md in scene directory ${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}`;
      if (options.strict) {
        throw new Error(msg);
      }
      errors.push({
        relativePath: sceneRelPath,
        filePath: sceneIndexPath,
        entityId: canonicalSceneId,
        code: "MISSING_SCENE_INDEX",
        message: msg,
      });
      return { domainIndex, canonicalSceneId, errors };
    }
  } else if (!indexEntry.isFile()) {
    const msg = `Missing index.md in scene directory ${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}`;
    if (options.strict) {
      throw new Error(msg);
    }
    errors.push({
      relativePath: sceneRelPath,
      filePath: sceneIndexPath,
      entityId: canonicalSceneId,
      code: "MISSING_SCENE_INDEX",
      message: msg,
    });
    return { domainIndex, canonicalSceneId, errors };
  }

  const rawScene = await fs.readFile(sceneIndexPath, "utf8");
  let parsedMatter: FrontmatterParseResult;
  try {
    parsedMatter = parseFrontmatterMarkdown(rawScene);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (options.strict) {
      throw new Error(`Failed to parse frontmatter in ${sceneRelPath}: ${detail}`);
    }
    errors.push({
      relativePath: sceneRelPath,
      filePath: sceneIndexPath,
      entityId: canonicalSceneId,
      code: "FRONTMATTER_PARSE_ERROR",
      message: `Failed to parse frontmatter in ${sceneRelPath}: ${detail}`,
    });
    return { domainIndex, canonicalSceneId, errors };
  }

  const rawSchema = (parsedMatter.data as Record<string, unknown> | undefined)?.schema;
  const isInfraSchema = rawSchema === "infrastructure-index/v1";
  const validation = isInfraSchema
    ? InfrastructureFrontmatterSchema.safeParse(parsedMatter.data)
    : SceneFrontmatterSchema.safeParse(parsedMatter.data);

  if (!validation.success) {
    const msg = validation.error.issues
      .map((iss) => `${iss.path.join(".") || "frontmatter"}: ${iss.message}`)
      .join("; ");
    if (options.strict) {
      throw new Error(`Invalid frontmatter in ${sceneRelPath}: ${msg}`);
    }
    errors.push({
      relativePath: sceneRelPath,
      filePath: sceneIndexPath,
      entityId: canonicalSceneId,
      field: validation.error.issues[0]?.path.join("."),
      code: "INVALID_SCENE_FRONTMATTER",
      message: msg,
    });
    return { domainIndex, canonicalSceneId, errors };
  }

  if (validation.data.sceneId !== folderSceneId) {
    const msg = `Frontmatter sceneId "${validation.data.sceneId}" does not match folder name "${folderSceneId}"`;
    if (options.strict) {
      throw new Error(`${sceneRelPath}: ${msg}`);
    }
    errors.push({
      relativePath: sceneRelPath,
      filePath: sceneIndexPath,
      entityId: canonicalSceneId,
      field: "sceneId",
      code: "FOLDER_ID_MISMATCH",
      message: msg,
    });
  }

  // Load optional sibling detail docs (*.md excluding index.md) reusing `sceneFiles` Dirents
  const detailEntries = sceneFiles
    .filter(
      (f) =>
        (f.isFile() || f.isSymbolicLink()) &&
        f.name.endsWith(".md") &&
        f.name !== "index.md" &&
        !f.name.startsWith("."),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  const details: DetailDoc[] = [];
  for (const detailFile of detailEntries) {
    const detailPath = path.join(sceneDirPath, detailFile.name);
    const detailRelPath = toPosixPath(path.relative(resolvedRoot, detailPath));
    if (detailFile.isSymbolicLink()) {
      if (!(await isRealpathStrictlyInside(rootRealPath, detailPath))) {
        const msg = `Detail document "${detailRelPath}" escapes wiki root via symlink or junction`;
        if (options.strict) {
          throw new Error(msg);
        }
        errors.push({
          relativePath: detailRelPath,
          filePath: detailPath,
          entityId: canonicalSceneId,
          code: "UNSAFE_SYMLINK_ESCAPE",
          message: msg,
        });
        continue;
      }
      try {
        const detailStat = await fs.stat(detailPath);
        if (!detailStat.isFile()) {
          continue;
        }
      } catch {
        continue;
      }
    }
    const detailRaw = await fs.readFile(detailPath, "utf8");
    let detailMatter: FrontmatterParseResult;
    try {
      detailMatter = parseFrontmatterMarkdown(detailRaw);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (options.strict) {
        throw new Error(`Failed to parse frontmatter in ${detailRelPath}: ${detail}`);
      }
      errors.push({
        relativePath: detailRelPath,
        filePath: detailPath,
        entityId: canonicalSceneId,
        code: "DETAIL_FRONTMATTER_PARSE_ERROR",
        message: `Failed to parse frontmatter in ${detailRelPath}: ${detail}`,
      });
      continue;
    }
    const detailHeadings = extractMarkdownHeadings(detailMatter.content);
    const nameStem = detailFile.name.slice(0, -3);
    const fmTitle =
      typeof detailMatter.data?.title === "string" && detailMatter.data.title.trim().length > 0
        ? detailMatter.data.title.trim()
        : undefined;
    details.push({
      name: nameStem,
      title: fmTitle ?? detailHeadings[0]?.text ?? nameStem,
      relativePath: detailRelPath,
      filePath: detailPath,
      frontmatter: (detailMatter.data as Record<string, unknown>) ?? {},
      content: detailMatter.content,
      raw: detailRaw,
    });
  }

  const { headings, chains, pending } = parseSceneMarkdownStructure(parsedMatter.content);
  const hasIngestDigest = Boolean(validation.data.sources?.some((s) => Boolean(s.ingestDigest)));
  const anchors = validation.data.anchors ?? [];
  const cachedMedia = await Promise.all(
    anchors.map((a) =>
      a.mediaPath && a.mediaSha256
        ? inspectCachedMedia(resolvedRoot, rootRealPath, a.mediaPath, a.mediaSha256)
        : { integrity: "none" as const },
    ),
  );
  const tampered = cachedMedia.flatMap(({ integrity }, index) =>
    integrity === "mismatch" || (hasIngestDigest && integrity === "missing") ? [index] : [],
  );
  const mismatches = tampered.map(
    (index) => `Cached media SHA-256 mismatch for ${anchors[index]!.mediaPath}`,
  );

  const sceneDoc: SceneDoc = {
    id: canonicalSceneId,
    domainId: folderDomainId,
    sceneId: folderSceneId,
    kind: isInfraSchema ? "infrastructure" : "scene",
    relativePath: sceneRelPath,
    filePath: sceneIndexPath,
    frontmatter: validation.data,
    content: parsedMatter.content,
    raw: rawScene,
    headings,
    chains,
    ...(anchors.length && { cachedMedia }),
    ...(tampered.length && { tamperedMediaAnchorIndices: tampered }),
    pendingItems: tampered.length ? [...new Set([...pending.items, ...mismatches])] : pending.items,
    hasPendingConfirmations: pending.hasActiveItems || tampered.length > 0,
    details,
  };

  return { domainIndex, canonicalSceneId, sceneDoc, errors };
}
