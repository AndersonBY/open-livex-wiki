import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  type FrontmatterParseResult,
  parseFrontmatterMarkdown,
  parseSafeYaml,
} from "./frontmatter.js";
import {
  DomainFrontmatterSchema,
  InfrastructureFrontmatterSchema,
  SceneFrontmatterSchema,
  WikiConfigSchema,
} from "./schemas.js";
import type {
  DetailDoc,
  DomainDoc,
  LoadedWiki,
  LoadWikiOptions,
  SceneDoc,
  WikiConfig,
  WikiLoadParseError,
} from "./types.js";
import {
  extractMarkdownHeadings,
  isSafeContainedRelativePath,
  parseSceneMarkdownStructure,
  toPosixPath,
} from "./utils.js";

const LOAD_WIKI_CONCURRENCY = 64;

export function isPathStrictlyInsideRoot(rootPath: string, candidatePath: string): boolean {
  const normRoot =
    process.platform === "win32" ? path.resolve(rootPath).toLowerCase() : path.resolve(rootPath);
  const normCandidate =
    process.platform === "win32"
      ? path.resolve(candidatePath).toLowerCase()
      : path.resolve(candidatePath);
  const rel = path.relative(normRoot, normCandidate);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function isRealpathStrictlyInside(
  rootRealPath: string,
  candidatePath: string,
): Promise<boolean> {
  try {
    const candidateRealPath = await fs.realpath(candidatePath);
    return isPathStrictlyInsideRoot(rootRealPath, candidateRealPath);
  } catch {
    return false;
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const total = items.length;
  if (total === 0) {
    return [];
  }
  const results = new Array<R>(total);
  const workerCount = Math.max(1, Math.min(concurrency, total));
  let nextIndex = 0;
  let aborted = false;

  async function runWorker(): Promise<void> {
    while (!aborted) {
      const idx = nextIndex;
      if (idx >= total) {
        return;
      }
      nextIndex += 1;
      try {
        results[idx] = await mapper(items[idx]!, idx);
      } catch (err) {
        aborted = true;
        throw err;
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

interface ScannedDomainEntry {
  folderDomainId: string;
  domainDirPath: string;
  domainIndexPath: string;
  domainRelPath: string;
  skipped: boolean;
  dirErrors: WikiLoadParseError[];
  domainIndexEntry?: Dirent;
  sortedSceneDirs: Dirent[];
}

interface LoadedSceneTaskResult {
  domainIndex: number;
  canonicalSceneId: string;
  sceneDoc?: SceneDoc;
  errors: WikiLoadParseError[];
}

interface LoadedDomainIndexTaskResult {
  domainDoc?: Omit<DomainDoc, "sceneIds">;
  errors: WikiLoadParseError[];
}

/**
 * Loads and parses a LiveX Wiki repository from `rootDir` with bounded parallel I/O (`concurrency = 32`)
 * and deterministic lexicographical ordering across all maps, arrays, and diagnostics.
 */
export async function loadWiki(
  rootDir: string,
  options: LoadWikiOptions = {},
): Promise<LoadedWiki> {
  const resolvedRoot = path.resolve(rootDir);
  const parseErrors: WikiLoadParseError[] = [];

  let rootRealPath = resolvedRoot;
  try {
    rootRealPath = await fs.realpath(resolvedRoot);
  } catch {
    rootRealPath = resolvedRoot;
  }

  let config: WikiConfig;
  let configExists = false;
  const configPath = path.join(resolvedRoot, "wiki.config.yaml");
  if (await pathExists(configPath)) {
    if (!(await isRealpathStrictlyInside(rootRealPath, configPath))) {
      const msg = `Unsafe wiki.config.yaml: realpath escapes wiki root "${resolvedRoot}" via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      parseErrors.push({
        relativePath: "wiki.config.yaml",
        filePath: configPath,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
    } else {
      let isRegularConfig = false;
      try {
        isRegularConfig = (await fs.stat(configPath)).isFile();
      } catch {
        isRegularConfig = false;
      }
      if (isRegularConfig) {
        configExists = true;
        const rawConfig = await fs.readFile(configPath, "utf8");
        try {
          const parsedYaml = parseSafeYaml(rawConfig) ?? {};
          const validated = WikiConfigSchema.safeParse(parsedYaml);
          if (!validated.success) {
            const msg = validated.error.issues
              .map((iss) => `${iss.path.join(".") || "wiki.config.yaml"}: ${iss.message}`)
              .join("; ");
            if (options.strict) {
              throw new Error(`Invalid wiki.config.yaml: ${msg}`);
            }
            parseErrors.push({
              relativePath: "wiki.config.yaml",
              filePath: configPath,
              code: "INVALID_WIKI_CONFIG",
              message: msg,
            });
            config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
          } else {
            config = validated.data;
          }
        } catch (err) {
          if (options.strict) {
            throw err;
          }
          parseErrors.push({
            relativePath: "wiki.config.yaml",
            filePath: configPath,
            code: "YAML_PARSE_ERROR",
            message: err instanceof Error ? err.message : String(err),
          });
          config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
        }
      } else {
        config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
      }
    }
  } else {
    config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
  }

  const domains = new Map<string, DomainDoc>();
  const scenes = new Map<string, SceneDoc>();
  const reverseDependencies = new Map<string, string[]>();
  const infraSet = new Set(config.infrastructureDomains);

  const domainsRoot = path.resolve(resolvedRoot, config.domainsDir);
  if (
    !isSafeContainedRelativePath(config.domainsDir) ||
    !isPathStrictlyInsideRoot(resolvedRoot, domainsRoot)
  ) {
    const msg = `Unsafe domainsDir "${config.domainsDir}": must remain strictly inside wiki root "${resolvedRoot}"`;
    if (options.strict) {
      throw new Error(msg);
    }
    parseErrors.push({
      relativePath: "wiki.config.yaml",
      filePath: configPath,
      field: "domainsDir",
      code: "UNSAFE_DOMAINS_DIR",
      message: msg,
    });
    return {
      rootDir: resolvedRoot,
      configExists,
      config,
      domains,
      scenes,
      reverseDependencies,
      parseErrors,
    };
  }

  if (!(await pathExists(domainsRoot))) {
    return {
      rootDir: resolvedRoot,
      configExists,
      config,
      domains,
      scenes,
      reverseDependencies,
      parseErrors,
    };
  }

  if (!(await isRealpathStrictlyInside(rootRealPath, domainsRoot))) {
    const msg = `Unsafe domainsDir "${config.domainsDir}": realpath escapes wiki root "${resolvedRoot}" via symlink or junction`;
    if (options.strict) {
      throw new Error(msg);
    }
    parseErrors.push({
      relativePath: toPosixPath(config.domainsDir),
      filePath: domainsRoot,
      field: "domainsDir",
      code: "UNSAFE_DOMAINS_DIR",
      message: msg,
    });
    return {
      rootDir: resolvedRoot,
      configExists,
      config,
      domains,
      scenes,
      reverseDependencies,
      parseErrors,
    };
  }

  const domainEntries = await fs.readdir(domainsRoot, { withFileTypes: true });
  const sortedDomainDirs = domainEntries
    .filter(
      (entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith("."),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  // Phase 1: Scan domain directories concurrently, reusing Dirents and checking realpath only on symlinks/junctions
  const scannedDomains = await mapWithConcurrency(
    sortedDomainDirs,
    LOAD_WIKI_CONCURRENCY,
    async (domainDirEntry): Promise<ScannedDomainEntry> => {
      const folderDomainId = domainDirEntry.name;
      const domainDirPath = path.join(domainsRoot, folderDomainId);
      const domainIndexPath = path.join(domainDirPath, "index.md");
      const domainRelPath = toPosixPath(path.relative(resolvedRoot, domainIndexPath));
      const dirErrors: WikiLoadParseError[] = [];

      if (domainDirEntry.isSymbolicLink()) {
        if (!(await isRealpathStrictlyInside(rootRealPath, domainDirPath))) {
          const msg = `Domain directory "${toPosixPath(path.relative(resolvedRoot, domainDirPath))}" escapes wiki root via symlink or junction`;
          if (options.strict) {
            throw new Error(msg);
          }
          dirErrors.push({
            relativePath: toPosixPath(path.relative(resolvedRoot, domainDirPath)),
            filePath: domainDirPath,
            entityId: folderDomainId,
            code: "UNSAFE_SYMLINK_ESCAPE",
            message: msg,
          });
          return {
            folderDomainId,
            domainDirPath,
            domainIndexPath,
            domainRelPath,
            skipped: true,
            dirErrors,
            sortedSceneDirs: [],
          };
        }
        try {
          const domainStat = await fs.stat(domainDirPath);
          if (!domainStat.isDirectory()) {
            return {
              folderDomainId,
              domainDirPath,
              domainIndexPath,
              domainRelPath,
              skipped: true,
              dirErrors,
              sortedSceneDirs: [],
            };
          }
        } catch {
          return {
            folderDomainId,
            domainDirPath,
            domainIndexPath,
            domainRelPath,
            skipped: true,
            dirErrors,
            sortedSceneDirs: [],
          };
        }
      }

      let subEntries: Dirent[];
      try {
        subEntries = await fs.readdir(domainDirPath, { withFileTypes: true });
      } catch {
        return {
          folderDomainId,
          domainDirPath,
          domainIndexPath,
          domainRelPath,
          skipped: true,
          dirErrors,
          sortedSceneDirs: [],
        };
      }

      const domainIndexEntry = subEntries.find((e) => e.name === "index.md");
      const sortedSceneDirs = subEntries
        .filter(
          (entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith("."),
        )
        .sort((a, b) => a.name.localeCompare(b.name));

      return {
        folderDomainId,
        domainDirPath,
        domainIndexPath,
        domainRelPath,
        skipped: false,
        dirErrors,
        domainIndexEntry,
        sortedSceneDirs,
      };
    },
  );

  // Phase 2: Flatten all scene tasks across all domains so bounded concurrency=32 stays saturated even for 1 mega-domain
  const sceneTasks: Array<{
    domainIndex: number;
    folderDomainId: string;
    domainDirPath: string;
    sceneDirEntry: Dirent;
  }> = [];

  for (let dIdx = 0; dIdx < scannedDomains.length; dIdx++) {
    const dom = scannedDomains[dIdx]!;
    if (dom.skipped) {
      continue;
    }
    for (const sceneDirEntry of dom.sortedSceneDirs) {
      sceneTasks.push({
        domainIndex: dIdx,
        folderDomainId: dom.folderDomainId,
        domainDirPath: dom.domainDirPath,
        sceneDirEntry,
      });
    }
  }

  const loadedSceneResults = await mapWithConcurrency(
    sceneTasks,
    LOAD_WIKI_CONCURRENCY,
    async (task): Promise<LoadedSceneTaskResult> => {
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
        pendingItems: pending.items,
        hasPendingConfirmations: pending.hasActiveItems,
        details,
      };

      return { domainIndex, canonicalSceneId, sceneDoc, errors };
    },
  );

  // Phase 3: Parse domain index.md files concurrently
  const loadedDomainIndexResults = await mapWithConcurrency(
    scannedDomains,
    LOAD_WIKI_CONCURRENCY,
    async (dom): Promise<LoadedDomainIndexTaskResult> => {
      if (dom.skipped) {
        return { errors: [] };
      }
      const { folderDomainId, domainDirPath, domainIndexPath, domainRelPath, domainIndexEntry } =
        dom;
      const errors: WikiLoadParseError[] = [];

      if (!domainIndexEntry) {
        const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
        if (options.strict) {
          throw new Error(msg);
        }
        errors.push({
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          entityId: folderDomainId,
          code: "MISSING_DOMAIN_INDEX",
          message: msg,
        });
        return { errors };
      }

      if (domainIndexEntry.isSymbolicLink()) {
        if (!(await isRealpathStrictlyInside(rootRealPath, domainIndexPath))) {
          const msg = `Domain index "${domainRelPath}" escapes wiki root via symlink or junction`;
          if (options.strict) {
            throw new Error(msg);
          }
          errors.push({
            relativePath: domainRelPath,
            filePath: domainIndexPath,
            entityId: folderDomainId,
            code: "UNSAFE_SYMLINK_ESCAPE",
            message: msg,
          });
          return { errors };
        }
        try {
          if (!(await fs.stat(domainIndexPath)).isFile()) {
            const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
            if (options.strict) {
              throw new Error(msg);
            }
            errors.push({
              relativePath: domainRelPath,
              filePath: domainIndexPath,
              entityId: folderDomainId,
              code: "MISSING_DOMAIN_INDEX",
              message: msg,
            });
            return { errors };
          }
        } catch {
          const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
          if (options.strict) {
            throw new Error(msg);
          }
          errors.push({
            relativePath: domainRelPath,
            filePath: domainIndexPath,
            entityId: folderDomainId,
            code: "MISSING_DOMAIN_INDEX",
            message: msg,
          });
          return { errors };
        }
      } else if (!domainIndexEntry.isFile()) {
        const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
        if (options.strict) {
          throw new Error(msg);
        }
        errors.push({
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          entityId: folderDomainId,
          code: "MISSING_DOMAIN_INDEX",
          message: msg,
        });
        return { errors };
      }

      const rawDomain = await fs.readFile(domainIndexPath, "utf8");
      let domainMatter: FrontmatterParseResult;
      try {
        domainMatter = parseFrontmatterMarkdown(rawDomain);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        if (options.strict) {
          throw new Error(`Failed to parse frontmatter in ${domainRelPath}: ${detail}`);
        }
        errors.push({
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          entityId: folderDomainId,
          code: "FRONTMATTER_PARSE_ERROR",
          message: `Failed to parse frontmatter in ${domainRelPath}: ${detail}`,
        });
        return { errors };
      }

      const domainValidation = DomainFrontmatterSchema.safeParse(domainMatter.data);
      if (!domainValidation.success) {
        const msg = domainValidation.error.issues
          .map((iss) => `${iss.path.join(".") || "frontmatter"}: ${iss.message}`)
          .join("; ");
        if (options.strict) {
          throw new Error(`Invalid frontmatter in ${domainRelPath}: ${msg}`);
        }
        errors.push({
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          entityId: folderDomainId,
          field: domainValidation.error.issues[0]?.path.join("."),
          code: "INVALID_DOMAIN_FRONTMATTER",
          message: msg,
        });
        return { errors };
      }

      if (domainValidation.data.domainId !== folderDomainId) {
        const msg = `Frontmatter domainId "${domainValidation.data.domainId}" does not match folder name "${folderDomainId}"`;
        if (options.strict) {
          throw new Error(`${domainRelPath}: ${msg}`);
        }
        errors.push({
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          entityId: folderDomainId,
          field: "domainId",
          code: "FOLDER_ID_MISMATCH",
          message: msg,
        });
      }

      return {
        domainDoc: {
          domainId: folderDomainId,
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          frontmatter: domainValidation.data,
          content: domainMatter.content,
          raw: rawDomain,
          headings: extractMarkdownHeadings(domainMatter.content).map((h) => h.text),
          isInfrastructureDomain:
            infraSet.has(folderDomainId) || infraSet.has(domainValidation.data.domainId),
        },
        errors,
      };
    },
  );

  // Phase 4: Reassemble scenes, domains, and parseErrors in 100% deterministic lexicographical order
  const scenesByDomainIdx = new Map<number, LoadedSceneTaskResult[]>();
  for (const res of loadedSceneResults) {
    const bucket = scenesByDomainIdx.get(res.domainIndex);
    if (bucket) {
      bucket.push(res);
    } else {
      scenesByDomainIdx.set(res.domainIndex, [res]);
    }
  }

  for (let dIdx = 0; dIdx < scannedDomains.length; dIdx++) {
    const dom = scannedDomains[dIdx]!;
    if (dom.dirErrors.length > 0) {
      parseErrors.push(...dom.dirErrors);
    }
    if (dom.skipped) {
      continue;
    }

    const domainSceneIds: string[] = [];
    for (const sceneRes of scenesByDomainIdx.get(dIdx) ?? []) {
      if (sceneRes.errors.length > 0) {
        parseErrors.push(...sceneRes.errors);
      }
      if (sceneRes.sceneDoc) {
        scenes.set(sceneRes.canonicalSceneId, sceneRes.sceneDoc);
        domainSceneIds.push(sceneRes.canonicalSceneId);
      }
    }

    const domIndexRes = loadedDomainIndexResults[dIdx]!;
    if (domIndexRes.errors.length > 0) {
      parseErrors.push(...domIndexRes.errors);
    }
    if (domIndexRes.domainDoc) {
      domains.set(dom.folderDomainId, {
        ...domIndexRes.domainDoc,
        sceneIds: domainSceneIds,
      });
    }
  }

  const sortedLoadedScenes = Array.from(scenes.values()).sort((a, b) => a.id.localeCompare(b.id));
  for (const scene of sortedLoadedScenes) {
    const uniqueDeps = Array.from(new Set(scene.frontmatter.dependsOn));
    for (const dep of uniqueDeps) {
      const dependents = reverseDependencies.get(dep);
      if (dependents) {
        dependents.push(scene.id);
      } else {
        reverseDependencies.set(dep, [scene.id]);
      }
    }
  }

  return {
    rootDir: resolvedRoot,
    configExists,
    config,
    domains,
    scenes,
    reverseDependencies,
    parseErrors,
  };
}
