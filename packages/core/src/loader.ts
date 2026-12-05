import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { loadWikiConfig } from "./loader/config.js";
import { loadDomainIndex, type ScannedDomainEntry } from "./loader/domain.js";
import { isPathStrictlyInsideRoot, isRealpathStrictlyInside, pathExists } from "./loader/paths.js";
import { type LoadedSceneTaskResult, loadScene, type SceneTask } from "./loader/scene.js";
import type {
  DomainDoc,
  LoadedWiki,
  LoadWikiOptions,
  SceneDoc,
  WikiLoadParseError,
} from "./types.js";
import { isSafeContainedRelativePath, toPosixPath } from "./utils.js";

export { isPathStrictlyInsideRoot } from "./loader/paths.js";

const LOAD_WIKI_CONCURRENCY = 64;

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

/**
 * Loads and parses a LiveX Wiki repository from `rootDir` with bounded parallel I/O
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

  const { config, configExists, configPath, configDigest } = await loadWikiConfig(
    resolvedRoot,
    rootRealPath,
    options,
    parseErrors,
  );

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
      configDigest,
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
      configDigest,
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
      configDigest,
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

  // Phase 2: Flatten all scene tasks across all domains so bounded concurrency stays saturated even for 1 mega-domain
  const sceneTasks: SceneTask[] = [];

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

  const loadedSceneResults = await mapWithConcurrency(sceneTasks, LOAD_WIKI_CONCURRENCY, (task) =>
    loadScene(task, resolvedRoot, rootRealPath, options),
  );

  // Phase 3: Parse domain index.md files concurrently
  const loadedDomainIndexResults = await mapWithConcurrency(
    scannedDomains,
    LOAD_WIKI_CONCURRENCY,
    (domain) => loadDomainIndex(domain, resolvedRoot, rootRealPath, options, infraSet),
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
    configDigest,
    config,
    domains,
    scenes,
    reverseDependencies,
    parseErrors,
  };
}
