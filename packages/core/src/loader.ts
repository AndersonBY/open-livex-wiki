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
  extractPendingConfirmations,
  extractSceneChains,
  isSafeContainedRelativePath,
  toPosixPath,
} from "./utils.js";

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

/**
 * Loads and parses a LiveX Wiki repository from `rootDir`.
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

  for (const domainDirEntry of sortedDomainDirs) {
    const folderDomainId = domainDirEntry.name;
    const domainDirPath = path.join(domainsRoot, folderDomainId);
    const domainIndexPath = path.join(domainDirPath, "index.md");
    const domainRelPath = toPosixPath(path.relative(resolvedRoot, domainIndexPath));

    if (!(await isRealpathStrictlyInside(rootRealPath, domainDirPath))) {
      const msg = `Domain directory "${toPosixPath(path.relative(resolvedRoot, domainDirPath))}" escapes wiki root via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      parseErrors.push({
        relativePath: toPosixPath(path.relative(resolvedRoot, domainDirPath)),
        filePath: domainDirPath,
        entityId: folderDomainId,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      continue;
    }

    try {
      const domainStat = await fs.stat(domainDirPath);
      if (!domainStat.isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }

    const domainSceneIds: string[] = [];

    // Load scenes under <domainsDir>/<domainId>/<sceneId>/
    const subEntries = await fs.readdir(domainDirPath, { withFileTypes: true });
    const sortedSceneDirs = subEntries
      .filter(
        (entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith("."),
      )
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const sceneDirEntry of sortedSceneDirs) {
      const folderSceneId = sceneDirEntry.name;
      const sceneDirPath = path.join(domainDirPath, folderSceneId);
      const sceneIndexPath = path.join(sceneDirPath, "index.md");
      const sceneRelPath = toPosixPath(path.relative(resolvedRoot, sceneIndexPath));
      const canonicalSceneId = `${folderDomainId}/${folderSceneId}`;

      if (!(await isRealpathStrictlyInside(rootRealPath, sceneDirPath))) {
        const msg = `Scene directory "${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}" escapes wiki root via symlink or junction`;
        if (options.strict) {
          throw new Error(msg);
        }
        parseErrors.push({
          relativePath: toPosixPath(path.relative(resolvedRoot, sceneDirPath)),
          filePath: sceneDirPath,
          entityId: canonicalSceneId,
          code: "UNSAFE_SYMLINK_ESCAPE",
          message: msg,
        });
        continue;
      }

      try {
        const sceneStat = await fs.stat(sceneDirPath);
        if (!sceneStat.isDirectory()) {
          continue;
        }
      } catch {
        continue;
      }

      if (!(await pathExists(sceneIndexPath))) {
        const msg = `Missing index.md in scene directory ${toPosixPath(path.relative(resolvedRoot, sceneDirPath))}`;
        if (options.strict) {
          throw new Error(msg);
        }
        parseErrors.push({
          relativePath: sceneRelPath,
          filePath: sceneIndexPath,
          entityId: canonicalSceneId,
          code: "MISSING_SCENE_INDEX",
          message: msg,
        });
        continue;
      }

      if (!(await isRealpathStrictlyInside(rootRealPath, sceneIndexPath))) {
        const msg = `Scene index "${sceneRelPath}" escapes wiki root via symlink or junction`;
        if (options.strict) {
          throw new Error(msg);
        }
        parseErrors.push({
          relativePath: sceneRelPath,
          filePath: sceneIndexPath,
          entityId: canonicalSceneId,
          code: "UNSAFE_SYMLINK_ESCAPE",
          message: msg,
        });
        continue;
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
        parseErrors.push({
          relativePath: sceneRelPath,
          filePath: sceneIndexPath,
          entityId: canonicalSceneId,
          code: "FRONTMATTER_PARSE_ERROR",
          message: `Failed to parse frontmatter in ${sceneRelPath}: ${detail}`,
        });
        continue;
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
        parseErrors.push({
          relativePath: sceneRelPath,
          filePath: sceneIndexPath,
          entityId: canonicalSceneId,
          field: validation.error.issues[0]?.path.join("."),
          code: "INVALID_SCENE_FRONTMATTER",
          message: msg,
        });
        continue;
      }

      if (validation.data.sceneId !== folderSceneId) {
        const msg = `Frontmatter sceneId "${validation.data.sceneId}" does not match folder name "${folderSceneId}"`;
        if (options.strict) {
          throw new Error(`${sceneRelPath}: ${msg}`);
        }
        parseErrors.push({
          relativePath: sceneRelPath,
          filePath: sceneIndexPath,
          entityId: canonicalSceneId,
          field: "sceneId",
          code: "FOLDER_ID_MISMATCH",
          message: msg,
        });
      }

      // Load optional sibling detail docs (*.md excluding index.md)
      const sceneFiles = await fs.readdir(sceneDirPath, { withFileTypes: true });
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
        if (!(await isRealpathStrictlyInside(rootRealPath, detailPath))) {
          const msg = `Detail document "${detailRelPath}" escapes wiki root via symlink or junction`;
          if (options.strict) {
            throw new Error(msg);
          }
          parseErrors.push({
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
        const detailRaw = await fs.readFile(detailPath, "utf8");
        let detailMatter: FrontmatterParseResult;
        try {
          detailMatter = parseFrontmatterMarkdown(detailRaw);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          if (options.strict) {
            throw new Error(`Failed to parse frontmatter in ${detailRelPath}: ${detail}`);
          }
          parseErrors.push({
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

      const headings = extractMarkdownHeadings(parsedMatter.content).map((h) => h.text);
      const chains = extractSceneChains(parsedMatter.content);
      const pending = extractPendingConfirmations(parsedMatter.content);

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

      scenes.set(canonicalSceneId, sceneDoc);
      domainSceneIds.push(canonicalSceneId);
    }

    if (!(await pathExists(domainIndexPath))) {
      const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
      if (options.strict) {
        throw new Error(msg);
      }
      parseErrors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        code: "MISSING_DOMAIN_INDEX",
        message: msg,
      });
      continue;
    }

    if (!(await isRealpathStrictlyInside(rootRealPath, domainIndexPath))) {
      const msg = `Domain index "${domainRelPath}" escapes wiki root via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      parseErrors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      continue;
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
      parseErrors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        code: "FRONTMATTER_PARSE_ERROR",
        message: `Failed to parse frontmatter in ${domainRelPath}: ${detail}`,
      });
      continue;
    }

    const domainValidation = DomainFrontmatterSchema.safeParse(domainMatter.data);
    if (!domainValidation.success) {
      const msg = domainValidation.error.issues
        .map((iss) => `${iss.path.join(".") || "frontmatter"}: ${iss.message}`)
        .join("; ");
      if (options.strict) {
        throw new Error(`Invalid frontmatter in ${domainRelPath}: ${msg}`);
      }
      parseErrors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        field: domainValidation.error.issues[0]?.path.join("."),
        code: "INVALID_DOMAIN_FRONTMATTER",
        message: msg,
      });
      continue;
    }

    if (domainValidation.data.domainId !== folderDomainId) {
      const msg = `Frontmatter domainId "${domainValidation.data.domainId}" does not match folder name "${folderDomainId}"`;
      if (options.strict) {
        throw new Error(`${domainRelPath}: ${msg}`);
      }
      parseErrors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        field: "domainId",
        code: "FOLDER_ID_MISMATCH",
        message: msg,
      });
    }

    domains.set(folderDomainId, {
      domainId: folderDomainId,
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      frontmatter: domainValidation.data,
      content: domainMatter.content,
      raw: rawDomain,
      headings: extractMarkdownHeadings(domainMatter.content).map((h) => h.text),
      isInfrastructureDomain:
        infraSet.has(folderDomainId) || infraSet.has(domainValidation.data.domainId),
      sceneIds: domainSceneIds,
    });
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
