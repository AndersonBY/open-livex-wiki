import crypto from "node:crypto";
import fsSync from "node:fs";
import path from "node:path";
import process from "node:process";
import { isGitRepoRoot } from "../git-utils.js";
import type {
  LoadedWiki,
  ResolveLocalRepoOptions,
  ResolveLocalSourceOptions,
  WikiConfig,
} from "../types.js";
import { isSafeContainedRelativePath, normalizeGitUrlKey, toPosixPath } from "../utils.js";
import {
  hasConflictingOriginRemote,
  isDirectorySync,
  isNetworkGitUrl,
  resolveCandidateInReposDirSync,
  scanReposDirByRemoteUrl,
} from "./git-remotes.js";

function sameRealPath(left: string, right: string): boolean {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function findNearestEnclosingGitRepoRoot(startDir: string): string | undefined {
  let current: string;
  try {
    current = fsSync.realpathSync(startDir);
  } catch {
    return undefined;
  }
  while (true) {
    if (isGitRepoRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/**
 * Allows an in-repo self-hosted wiki (e.g. `docs/wiki` with `localPath: ../..`) to validate
 * against forks or mirrors whose `origin` differs from upstream `gitUrl`, while preserving
 * strict origin checks for sibling repos, nested independent wiki repos, and ambiguous configs.
 */
function isUniqueSelfHostedEnclosingRepo(
  rootDir: string,
  candidate: string,
  config: WikiConfig,
): boolean {
  if (!isGitRepoRoot(candidate)) {
    return false;
  }
  const enclosing = findNearestEnclosingGitRepoRoot(rootDir);
  if (!enclosing) {
    return false;
  }
  let realCandidate: string;
  try {
    realCandidate = fsSync.realpathSync(candidate);
  } catch {
    return false;
  }
  if (!sameRealPath(realCandidate, enclosing)) {
    return false;
  }
  let enclosingEntryCount = 0;
  for (const entry of config.repositories ?? []) {
    if (!entry.localPath) {
      continue;
    }
    try {
      const entryReal = fsSync.realpathSync(path.resolve(rootDir, entry.localPath));
      if (sameRealPath(entryReal, enclosing)) {
        enclosingEntryCount += 1;
      }
    } catch {
      // Missing localPath cannot collide with enclosing repo
    }
  }
  return enclosingEntryCount === 1;
}

/**
 * Resolves a logical `repo` identifier (e.g. `demo-team/demo-app-server`) to a local filesystem
 * directory, supporting `options.repoPaths`, `wiki.config.repositories[].localPath` (when existing
 * and non-conflicting), `options.reposDir` (falling back to `process.env.OLW_REPOS_DIR`), and
 * 1-level subdirectory `.git/config` remote URL matching with ambiguity and path-containment guards.
 */
export function resolveLocalRepoDir(
  wiki: LoadedWiki,
  repoName: string,
  options?: ResolveLocalRepoOptions,
): string | undefined;

export function resolveLocalRepoDir(
  rootDir: string,
  config: WikiConfig,
  repoName: string,
  options?: ResolveLocalRepoOptions,
): string | undefined;

export function resolveLocalRepoDir(
  wikiOrRootDir: LoadedWiki | string,
  configOrRepoName: WikiConfig | string,
  repoNameOrOptions?: string | ResolveLocalRepoOptions,
  maybeOptions?: ResolveLocalRepoOptions,
): string | undefined {
  let rootDir: string;
  let config: WikiConfig;
  let loadedWiki: LoadedWiki | undefined;
  let repoName: string;
  let options: ResolveLocalRepoOptions;

  if (typeof wikiOrRootDir === "string") {
    rootDir = wikiOrRootDir;
    config = configOrRepoName as WikiConfig;
    repoName = repoNameOrOptions as string;
    options = maybeOptions ?? {};
  } else {
    loadedWiki = wikiOrRootDir;
    rootDir = wikiOrRootDir.rootDir;
    config = wikiOrRootDir.config;
    repoName = configOrRepoName as string;
    options = (repoNameOrOptions as ResolveLocalRepoOptions | undefined) ?? {};
  }

  const trimmedRepo = repoName.trim();
  if (!trimmedRepo) {
    return undefined;
  }

  const normalizedRepo = toPosixPath(trimmedRepo).replace(/\.git$/i, "");
  const normalizedRepoKey = normalizeGitUrlKey(normalizedRepo);
  const baseRepoName = normalizedRepo.split("/").pop() ?? normalizedRepo;

  const explicit =
    options.repoPaths?.[repoName] ??
    options.repoPaths?.[normalizedRepo] ??
    options.repoPaths?.[baseRepoName];
  if (explicit) {
    return path.resolve(explicit);
  }

  const effectiveReposDir =
    options.reposDir?.trim() || process.env.OLW_REPOS_DIR?.trim() || undefined;

  const configuredExact = config.repositories?.find(
    (r) =>
      toPosixPath(r.repo.trim())
        .replace(/\.git$/i, "")
        .toLowerCase() === normalizedRepo.toLowerCase(),
  );

  // Collect authoritative expected network Git URL keys for identity verification
  const expectedNetworkUrlKeys = new Set<string>();
  if (options.gitUrl && isNetworkGitUrl(options.gitUrl)) {
    const k = normalizeGitUrlKey(options.gitUrl);
    if (k) {
      expectedNetworkUrlKeys.add(k);
    }
  }
  if (configuredExact?.gitUrl && isNetworkGitUrl(configuredExact.gitUrl)) {
    const k = normalizeGitUrlKey(configuredExact.gitUrl);
    if (k) {
      expectedNetworkUrlKeys.add(k);
    }
  }
  if (loadedWiki) {
    for (const scene of loadedWiki.scenes.values()) {
      for (const repoRef of scene.frontmatter.repositories) {
        const refNorm = toPosixPath(repoRef.repo.trim())
          .replace(/\.git$/i, "")
          .toLowerCase();
        if (
          refNorm === normalizedRepo.toLowerCase() &&
          repoRef.gitUrl &&
          isNetworkGitUrl(repoRef.gitUrl)
        ) {
          const k = normalizeGitUrlKey(repoRef.gitUrl);
          if (k) {
            expectedNetworkUrlKeys.add(k);
          }
        }
      }
    }
  }

  if (configuredExact?.localPath) {
    const candidate = path.resolve(rootDir, configuredExact.localPath);
    if (
      fsSync.existsSync(candidate) &&
      isDirectorySync(candidate) &&
      (isGitRepoRoot(candidate) || !effectiveReposDir) &&
      (!hasConflictingOriginRemote(candidate, normalizedRepo, expectedNetworkUrlKeys) ||
        isUniqueSelfHostedEnclosingRepo(rootDir, candidate, config))
    ) {
      return candidate;
    }
  }

  // Only match `config.repositories` by basename when neither side conflicts on org/namespace
  // and at most one configured entry shares that basename
  const baseMatches = (config.repositories ?? []).filter((r) => {
    const rClean = toPosixPath(r.repo.trim()).replace(/\.git$/i, "");
    if (normalizedRepo.includes("/") && rClean.includes("/")) {
      return false;
    }
    return (rClean.split("/").pop() ?? rClean).toLowerCase() === baseRepoName.toLowerCase();
  });
  if (baseMatches.length === 1 && baseMatches[0]?.localPath) {
    const configuredByBase = baseMatches[0];
    const candidate = path.resolve(rootDir, configuredByBase.localPath!);
    if (
      fsSync.existsSync(candidate) &&
      isDirectorySync(candidate) &&
      (isGitRepoRoot(candidate) || !effectiveReposDir) &&
      (!hasConflictingOriginRemote(candidate, normalizedRepo, expectedNetworkUrlKeys) ||
        isUniqueSelfHostedEnclosingRepo(rootDir, candidate, config))
    ) {
      return candidate;
    }
  }

  if (effectiveReposDir) {
    // Reject `..`, absolute paths, Windows drives, or root aliases before deriving paths inside `reposDir`
    if (!isSafeContainedRelativePath(normalizedRepo)) {
      return undefined;
    }

    const resolvedReposDir = path.resolve(effectiveReposDir);
    if (!fsSync.existsSync(resolvedReposDir)) {
      return undefined;
    }
    let reposRealDir: string;
    try {
      reposRealDir = fsSync.realpathSync(resolvedReposDir);
    } catch {
      return undefined;
    }

    // 1. Direct `<namespace>/<repo>` path inside `reposDir` (e.g. `.repos/orgA/service`)
    if (normalizedRepo.includes("/")) {
      const namespacedCandidates = [
        path.resolve(resolvedReposDir, normalizedRepo),
        path.resolve(resolvedReposDir, `${normalizedRepo}.git`),
      ];
      for (const rawCandidate of namespacedCandidates) {
        const verified = resolveCandidateInReposDirSync(
          resolvedReposDir,
          reposRealDir,
          rawCandidate,
        );
        if (
          verified &&
          !hasConflictingOriginRemote(verified.candidateDir, normalizedRepo, expectedNetworkUrlKeys)
        ) {
          return verified.candidateDir;
        }
      }
    }

    // 2. Exact normalized `gitUrl` match across 1-level subdirectories (rejects >1 distinct matches as ambiguous)
    if (expectedNetworkUrlKeys.size > 0) {
      const exactScan = scanReposDirByRemoteUrl(
        resolvedReposDir,
        reposRealDir,
        normalizedRepo,
        normalizedRepoKey,
        expectedNetworkUrlKeys,
        "exact_url",
      );
      if (exactScan.ambiguous) {
        return undefined;
      }
      if (exactScan.match) {
        return exactScan.match;
      }
    }

    // 3. Direct `<repo>` basename path inside `reposDir` when its `origin` remote does NOT conflict
    if (isSafeContainedRelativePath(baseRepoName)) {
      const basenameCandidates = [
        path.resolve(resolvedReposDir, baseRepoName),
        path.resolve(resolvedReposDir, `${baseRepoName}.git`),
      ];
      for (const rawCandidate of basenameCandidates) {
        const verified = resolveCandidateInReposDirSync(
          resolvedReposDir,
          reposRealDir,
          rawCandidate,
        );
        if (
          verified &&
          !hasConflictingOriginRemote(verified.candidateDir, normalizedRepo, expectedNetworkUrlKeys)
        ) {
          return verified.candidateDir;
        }
      }
    }

    // 4. Namespace-path remote fallback ONLY when no expected `gitUrl` was known (rejects >1 distinct matches)
    if (expectedNetworkUrlKeys.size === 0) {
      const fallbackScan = scanReposDirByRemoteUrl(
        resolvedReposDir,
        reposRealDir,
        normalizedRepo,
        normalizedRepoKey,
        expectedNetworkUrlKeys,
        "namespace_fallback",
      );
      if (!fallbackScan.ambiguous && fallbackScan.match) {
        return fallbackScan.match;
      }
    }

    return undefined;
  }

  return undefined;
}

/**
 * Resolves all repositories referenced across `wiki.config.yaml` and loaded scenes to verified
 * existing local POSIX Git repository paths (keyed by `repo` identifier).
 */
export function resolveSceneRepoLocalPaths(
  wiki: LoadedWiki,
  options: ResolveLocalRepoOptions = {},
): Record<string, string> {
  const repoGitUrls = new Map<string, string | undefined>();

  for (const cfgRepo of wiki.config.repositories ?? []) {
    if (!repoGitUrls.has(cfgRepo.repo)) {
      repoGitUrls.set(cfgRepo.repo, cfgRepo.gitUrl);
    }
  }
  for (const scene of wiki.scenes.values()) {
    for (const repoRef of scene.frontmatter.repositories) {
      if (!repoGitUrls.has(repoRef.repo) || repoRef.gitUrl) {
        repoGitUrls.set(repoRef.repo, repoRef.gitUrl);
      }
    }
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (anchor.repo && !repoGitUrls.has(anchor.repo)) {
        repoGitUrls.set(anchor.repo, undefined);
      }
    }
  }

  const resolvedMap: Record<string, string> = {};
  const sortedRepos = Array.from(repoGitUrls.keys()).sort((a, b) => a.localeCompare(b));

  for (const repo of sortedRepos) {
    const gitUrl = repoGitUrls.get(repo);
    const candidate = resolveLocalRepoDir(wiki, repo, {
      ...options,
      ...(gitUrl ? { gitUrl } : {}),
    });
    if (candidate && fsSync.existsSync(candidate) && isGitRepoRoot(candidate)) {
      resolvedMap[repo] = toPosixPath(candidate);
    }
  }

  return resolvedMap;
}

/**
 * Resolves a logical corpus `source` identifier to a local filesystem directory, supporting
 * `options.sourcePaths`, `wiki.config.sources[].localPath` (relative to `wiki.rootDir` or absolute),
 * and `options.sourcesDir` (falling back to `process.env.OLW_SOURCES_DIR`) with strict path-traversal
 * and symlink/junction containment.
 */
export function resolveLocalSourceDir(
  wiki: LoadedWiki,
  sourceName: string,
  options?: ResolveLocalSourceOptions,
): string | undefined;

export function resolveLocalSourceDir(
  rootDir: string,
  config: WikiConfig,
  sourceName: string,
  options?: ResolveLocalSourceOptions,
): string | undefined;

export function resolveLocalSourceDir(
  wikiOrRootDir: LoadedWiki | string,
  configOrSourceName: WikiConfig | string,
  sourceNameOrOptions?: string | ResolveLocalSourceOptions,
  maybeOptions?: ResolveLocalSourceOptions,
): string | undefined {
  let rootDir: string;
  let config: WikiConfig;
  let sourceName: string;
  let options: ResolveLocalSourceOptions;

  if (typeof wikiOrRootDir === "string") {
    rootDir = wikiOrRootDir;
    config = configOrSourceName as WikiConfig;
    sourceName = sourceNameOrOptions as string;
    options = maybeOptions ?? {};
  } else {
    rootDir = wikiOrRootDir.rootDir;
    config = wikiOrRootDir.config;
    sourceName = configOrSourceName as string;
    options = (sourceNameOrOptions as ResolveLocalSourceOptions | undefined) ?? {};
  }

  const trimmedSource = sourceName.trim();
  if (!trimmedSource) {
    return undefined;
  }

  const normalizedSource = toPosixPath(trimmedSource);
  const baseSourceName = normalizedSource.split("/").pop() ?? normalizedSource;

  const explicit =
    options.sourcePaths?.[sourceName] ??
    options.sourcePaths?.[normalizedSource] ??
    options.sourcePaths?.[baseSourceName];
  if (explicit) {
    return path.resolve(explicit);
  }

  const effectiveSourcesDir =
    options.sourcesDir?.trim() || process.env.OLW_SOURCES_DIR?.trim() || undefined;

  const configuredExact = config.sources?.find(
    (s) => toPosixPath(s.source.trim()).toLowerCase() === normalizedSource.toLowerCase(),
  );

  if (configuredExact?.localPath) {
    const candidate = path.resolve(rootDir, configuredExact.localPath);
    if (fsSync.existsSync(candidate) && isDirectorySync(candidate)) {
      return candidate;
    }
  }

  if (effectiveSourcesDir) {
    if (!isSafeContainedRelativePath(normalizedSource)) {
      return undefined;
    }
    const resolvedSourcesDir = path.resolve(effectiveSourcesDir);
    if (!fsSync.existsSync(resolvedSourcesDir)) {
      return undefined;
    }
    let sourcesRealDir: string;
    try {
      sourcesRealDir = fsSync.realpathSync(resolvedSourcesDir);
    } catch {
      return undefined;
    }

    const directCandidate = path.resolve(resolvedSourcesDir, normalizedSource);
    const verifiedDirect = resolveCandidateInReposDirSync(
      resolvedSourcesDir,
      sourcesRealDir,
      directCandidate,
    );
    if (verifiedDirect) {
      return verifiedDirect.candidateDir;
    }

    if (normalizedSource.includes("/") && isSafeContainedRelativePath(baseSourceName)) {
      const baseCandidate = path.resolve(resolvedSourcesDir, baseSourceName);
      const verifiedBase = resolveCandidateInReposDirSync(
        resolvedSourcesDir,
        sourcesRealDir,
        baseCandidate,
      );
      if (verifiedBase) {
        return verifiedBase.candidateDir;
      }
    }
  }

  return undefined;
}

/**
 * Resolves all corpus sources referenced across `wiki.config.yaml` and loaded scenes to verified
 * existing local POSIX directory paths (keyed by `source` identifier).
 */
export function resolveSceneSourceLocalPaths(
  wiki: LoadedWiki,
  options: ResolveLocalSourceOptions = {},
): Record<string, string> {
  const sourceNames = new Set<string>();
  for (const cfgSrc of wiki.config.sources ?? []) {
    sourceNames.add(cfgSrc.source);
  }
  for (const scene of wiki.scenes.values()) {
    for (const srcRef of scene.frontmatter.sources ?? []) {
      sourceNames.add(srcRef.source);
    }
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (anchor.source) {
        sourceNames.add(anchor.source);
      }
    }
  }

  const resolvedMap: Record<string, string> = {};
  const sortedSources = Array.from(sourceNames).sort((a, b) => a.localeCompare(b));
  for (const source of sortedSources) {
    const candidate = resolveLocalSourceDir(wiki, source, options);
    if (candidate && fsSync.existsSync(candidate) && isDirectorySync(candidate)) {
      resolvedMap[source] = toPosixPath(candidate);
    }
  }
  return resolvedMap;
}

export async function computeFileSha256(
  filePath: string,
  cache?: Map<string, string>,
): Promise<string> {
  const cached = cache?.get(filePath);
  if (cached) {
    return cached;
  }
  const digest = await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fsSync.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
  cache?.set(filePath, digest);
  return digest;
}
