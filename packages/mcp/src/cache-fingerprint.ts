import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  isSafeContainedRelativePath,
  type LoadedWiki,
  loadWiki,
  toPosixPath,
} from "@open-livex-wiki/core";

export interface WikiMcpCacheStats {
  loadCount: number;
  cacheHits: number;
  cacheMisses: number;
  lastFingerprint: string | null;
}

function isStrictlyInsideReal(rootReal: string, targetReal: string): boolean {
  const a =
    process.platform === "win32" ? path.resolve(rootReal).toLowerCase() : path.resolve(rootReal);
  const b =
    process.platform === "win32"
      ? path.resolve(targetReal).toLowerCase()
      : path.resolve(targetReal);
  const rel = path.relative(a, b);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Fast metadata fingerprint (`size` + `mtimeMs` + `ctimeMs`) that never reads file bytes.
 * `ctimeMs` is updated by the OS on every content write and cannot be restored via `utimes`,
 * so same-size edits with a restored `mtime` still invalidate the cache.
 */
async function statFingerprint(realPath: string): Promise<string> {
  const st = await fs.stat(realPath);
  return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
}

const fingerprintedFile = /\.(?:md|png|jpe?g|webp|svg)$/i;

function normalizeRealKey(realPath: string): string {
  return process.platform === "win32"
    ? path.resolve(realPath).toLowerCase()
    : path.resolve(realPath);
}

async function collectMarkdownStats(
  rootDir: string,
  rootReal: string,
  currentDir: string,
  currentReal: string,
  entries: string[],
  visitedRealDirs: Set<string>,
): Promise<void> {
  let dirEntries: import("node:fs").Dirent[];
  try {
    dirEntries = await fs.readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }

  await Promise.all(
    dirEntries.map(async (entry) => {
      if (entry.name.startsWith(".")) {
        return;
      }
      const absPath = path.join(currentDir, entry.name);
      const relPosix = toPosixPath(path.relative(rootDir, absPath));
      let entryReal = path.join(currentReal, entry.name);
      try {
        if (entry.isSymbolicLink()) entryReal = await fs.realpath(absPath);
      } catch {
        entries.push(`broken:${relPosix}`);
        return;
      }
      if (!isStrictlyInsideReal(rootReal, entryReal)) {
        entries.push(`escaped:${relPosix}`);
        return;
      }

      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const targetStat = await fs.stat(entryReal);
          isDir = targetStat.isDirectory();
          isFile = targetStat.isFile();
        } catch {
          entries.push(`broken:${relPosix}`);
          return;
        }
      }

      if (isDir) {
        const realKey = normalizeRealKey(entryReal);
        if (visitedRealDirs.has(realKey)) {
          entries.push(`cycle:${relPosix}`);
          return;
        }
        entries.push(`dir:${relPosix}`);
        await collectMarkdownStats(
          rootDir,
          rootReal,
          absPath,
          entryReal,
          entries,
          new Set(visitedRealDirs).add(realKey),
        );
      } else if (isFile && fingerprintedFile.test(entry.name)) {
        try {
          entries.push(`file:${relPosix}:${await statFingerprint(entryReal)}`);
        } catch {
          entries.push(`file:${relPosix}:missing`);
        }
      }
    }),
  );
}

/**
 * Computes a fast stat-metadata fingerprint (`size` + `mtimeMs` + `ctimeMs`) over `wiki.config.yaml`
 * and Markdown and cached images under the domains directory without reading file contents.
 * Directory traversal preserves symlink/junction containment and directory-cycle guards.
 */
export async function computeWikiFingerprint(
  wikiDir: string,
  domainsDir = "domains",
  additionalMedia: readonly string[] = [],
): Promise<string> {
  const resolvedRoot = path.resolve(wikiDir);
  let rootReal = resolvedRoot;
  try {
    rootReal = await fs.realpath(resolvedRoot);
  } catch {
    rootReal = resolvedRoot;
  }
  const entries: string[] = [];

  async function recordFile(relativePath: string) {
    if (!isSafeContainedRelativePath(relativePath)) return;
    try {
      const real = await fs.realpath(path.join(resolvedRoot, relativePath));
      const metadata = isStrictlyInsideReal(rootReal, real)
        ? await statFingerprint(real)
        : "escaped";
      entries.push(`file:${relativePath}:${metadata}`);
    } catch {
      entries.push(`file:${relativePath}:missing`);
    }
  }

  async function recordDomains() {
    if (!isSafeContainedRelativePath(domainsDir)) {
      entries.push(`dir:${toPosixPath(domainsDir)}:unsafe`);
    } else {
      const domainsRoot = path.resolve(resolvedRoot, domainsDir);
      try {
        const domainsReal = await fs.realpath(domainsRoot);
        const domainsStat = await fs.stat(domainsReal);
        if (domainsStat.isDirectory() && isStrictlyInsideReal(rootReal, domainsReal)) {
          const visitedRealDirs = new Set<string>([normalizeRealKey(domainsReal)]);
          entries.push(`dir:${toPosixPath(domainsDir)}`);
          await collectMarkdownStats(
            resolvedRoot,
            rootReal,
            domainsRoot,
            domainsReal,
            entries,
            visitedRealDirs,
          );
        } else {
          entries.push(`dir:${toPosixPath(domainsDir)}:invalid`);
        }
      } catch {
        entries.push(`dir:${toPosixPath(domainsDir)}:missing`);
      }
    }
  }
  await Promise.all([recordDomains(), ...["wiki.config.yaml", ...additionalMedia].map(recordFile)]);
  entries.sort();
  return crypto.createHash("sha256").update(entries.join("\n")).digest("hex");
}

// Manifests may reference shared media outside the directory walk (including hidden folders).
function additionalMediaPaths(wiki: LoadedWiki): string[] {
  const paths = new Set<string>();
  for (const scene of wiki.scenes.values()) {
    for (const { mediaPath, mediaSha256 } of scene.frontmatter.anchors ?? []) {
      if (!mediaPath || !mediaSha256) continue;
      const relative = path.posix.relative(wiki.config.domainsDir, mediaPath);
      if (
        relative.split("/").some((part) => part.startsWith(".")) ||
        !fingerprintedFile.test(mediaPath)
      )
        paths.add(mediaPath);
    }
  }
  return [...paths].sort();
}

export function createWikiCache(
  resolvedWikiDir: string,
  options: { wiki?: LoadedWiki },
  onInvalidate?: (force?: boolean) => void,
) {
  let cachedWiki: LoadedWiki | undefined = options.wiki;
  let cachedFingerprint: string | null = null;
  let cachedDomainsDir = options.wiki?.config.domainsDir ?? "domains";
  let additionalMedia: string[] = [];
  let loadCount = 0;
  let cacheHits = 0;
  let cacheMisses = 0;

  async function resolveWiki(): Promise<LoadedWiki> {
    if (options.wiki) {
      cacheHits += 1;
      return options.wiki;
    }

    const prevDomainsDir = cachedDomainsDir;
    const prevMedia = additionalMedia;
    const fingerprint = await computeWikiFingerprint(resolvedWikiDir, prevDomainsDir, prevMedia);
    if (cachedWiki && cachedFingerprint === fingerprint) {
      cacheHits += 1;
      return cachedWiki;
    }

    cacheMisses += 1;
    loadCount += 1;
    const loaded = await loadWiki(resolvedWikiDir, { strict: false });
    onInvalidate?.();
    cachedWiki = loaded;
    cachedDomainsDir = loaded.config.domainsDir;
    additionalMedia = additionalMediaPaths(loaded);
    // Only pre-load metadata can vouch for the bytes just verified by loadWiki.
    cachedFingerprint =
      cachedDomainsDir === prevDomainsDir &&
      prevMedia.length === additionalMedia.length &&
      additionalMedia.every((p, i) => p === prevMedia[i])
        ? fingerprint
        : null;
    return loaded;
  }

  return {
    resolveWiki,
    getCacheStats: (): WikiMcpCacheStats => ({
      loadCount,
      cacheHits,
      cacheMisses,
      lastFingerprint: cachedFingerprint,
    }),
    invalidateCache: (): void => {
      onInvalidate?.(true);
      if (!options.wiki) {
        cachedWiki = undefined;
      }
      cachedFingerprint = null;
    },
  };
}
