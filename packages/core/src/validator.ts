import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import {
  inspectGitFileAtRef,
  isBareGitRepository,
  isGitRepoRoot,
  resolveGitCommit,
} from "./git-utils.js";
import { isPathStrictlyInsideRoot, loadWiki } from "./loader.js";
import type {
  Anchor,
  CorpusSourceRef,
  LoadedWiki,
  ResolveLocalRepoOptions,
  ResolveLocalSourceOptions,
  ValidateWikiOptions,
  ValidationIssue,
  ValidationResult,
  WikiConfig,
} from "./types.js";
import {
  containsSymbol,
  detectSceneContentPlaceholders,
  extractPendingConfirmations,
  hasExplicitChainSubheadings,
  isSafeContainedRelativePath,
  KEBAB_CASE_REGEX,
  normalizeGitUrlKey,
  toPosixPath,
} from "./utils.js";

export { normalizeGitUrlKey };

const DOMAIN_BOUNDARY_HEADING_REGEX =
  /^(?:\d+\s*[.、:：)\]]\s*)?(?:域身份与边界|Domain Identity\s*(?:&|and)\s*Boundaries)(?:$|\s|[:：(/（-])/i;

const REQUIRED_SCENE_SECTIONS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "1. 业务背景 / 1. Business Background",
    regex: /^(?:1\s*[.、:：)\]]\s*)?(?:业务背景|Business Background)(?:$|\s|[:：(/（-])/i,
  },
  {
    label: "2. 变更历史 / 2. Change History",
    regex: /^(?:2\s*[.、:：)\]]\s*)?(?:变更历史|Change History)(?:$|\s|[:：(/（-])/i,
  },
  {
    label: "3. 链路详解 / 3. Chain Details",
    regex: /^(?:3\s*[.、:：)\]]\s*)?(?:链路详解|Chain Details)(?:$|\s|[:：(/（-])/i,
  },
  {
    label: "4. 待确认项 / 4. Pending Confirmations",
    regex: /^(?:4\s*[.、:：)\]]\s*)?(?:待确认项|Pending Confirmations)(?:$|\s|[:：(/（-])/i,
  },
];

function isNetworkGitUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return false;
  }
  if (/^(?:git\+)?(?:https?|ssh|git):\/\//i.test(trimmed)) {
    return true;
  }
  if (!/^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return /^(?:[^@/\s]+@)?[a-zA-Z0-9.-]+\.[a-zA-Z0-9-]+:.+$/.test(trimmed);
  }
  return false;
}

function parseGitConfigRemotes(configContent: string): {
  originUrls: string[];
  otherUrls: string[];
} {
  const originUrls: string[] = [];
  const otherUrls: string[] = [];
  let currentRemoteName: string | null = null;

  for (const rawLine of configContent.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith(";")) {
      continue;
    }
    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sectionMatch?.[1]) {
      const remoteMatch = /^remote\s+(?:"([^"]+)"|(\S+))$/i.exec(sectionMatch[1].trim());
      currentRemoteName = (remoteMatch?.[1] ?? remoteMatch?.[2] ?? "").trim() || null;
      continue;
    }
    if (!currentRemoteName) {
      continue;
    }
    const urlMatch = /^url\s*=\s*(.+)$/i.exec(trimmed);
    if (urlMatch?.[1]) {
      const cleaned = urlMatch[1]
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .trim();
      if (cleaned) {
        if (currentRemoteName === "origin") {
          originUrls.push(cleaned);
        } else {
          otherUrls.push(cleaned);
        }
      }
    }
  }

  return { originUrls, otherUrls };
}

function readLocalRepoRemotesSync(repoDir: string): {
  originUrls: string[];
  allUrls: string[];
} {
  const resolved = path.resolve(repoDir);
  if (!isGitRepoRoot(resolved)) {
    return { originUrls: [], allUrls: [] };
  }

  const configPaths: string[] = [];
  const dotGitPath = path.join(resolved, ".git");

  try {
    if (fsSync.existsSync(dotGitPath)) {
      const stat = fsSync.statSync(dotGitPath);
      if (stat.isDirectory()) {
        configPaths.push(path.join(dotGitPath, "config"));
      } else if (stat.isFile()) {
        const gitdirRaw = fsSync.readFileSync(dotGitPath, "utf8");
        const gitdirMatch = /^gitdir:\s*(.+)$/im.exec(gitdirRaw);
        if (gitdirMatch?.[1]) {
          const gitDir = path.resolve(resolved, gitdirMatch[1].trim());
          configPaths.push(path.join(gitDir, "config"));
          const commondirFile = path.join(gitDir, "commondir");
          if (fsSync.existsSync(commondirFile)) {
            const commonRel = fsSync.readFileSync(commondirFile, "utf8").trim();
            if (commonRel) {
              configPaths.push(path.join(path.resolve(gitDir, commonRel), "config"));
            }
          }
        }
      }
    } else {
      // Bare repository
      configPaths.push(path.join(resolved, "config"));
    }
  } catch {
    return { originUrls: [], allUrls: [] };
  }

  const originUrls: string[] = [];
  const otherUrls: string[] = [];
  for (const cfgPath of configPaths) {
    try {
      if (fsSync.existsSync(cfgPath)) {
        const raw = fsSync.readFileSync(cfgPath, "utf8");
        const parsed = parseGitConfigRemotes(raw);
        originUrls.push(...parsed.originUrls);
        otherUrls.push(...parsed.otherUrls);
      }
    } catch {
      // Ignore unreadable git config
    }
  }

  const uniqueOrigin = Array.from(new Set(originUrls));
  const uniqueAll = Array.from(new Set([...originUrls, ...otherUrls]));
  return { originUrls: uniqueOrigin, allUrls: uniqueAll };
}

function isDirectorySync(dirPath: string): boolean {
  try {
    return fsSync.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function resolveCandidateInReposDirSync(
  resolvedReposDir: string,
  reposRealDir: string,
  candidateDir: string,
): { candidateDir: string; realDir: string } | undefined {
  if (!isPathStrictlyInsideRoot(resolvedReposDir, candidateDir)) {
    return undefined;
  }
  if (!fsSync.existsSync(candidateDir)) {
    return undefined;
  }
  try {
    const realDir = fsSync.realpathSync(candidateDir);
    if (!isPathStrictlyInsideRoot(reposRealDir, realDir)) {
      return undefined;
    }
    if (!fsSync.statSync(realDir).isDirectory()) {
      return undefined;
    }
    return { candidateDir, realDir };
  } catch {
    return undefined;
  }
}

function hasConflictingOriginRemote(
  candidateDir: string,
  normalizedRepo: string,
  expectedNetworkUrlKeys: ReadonlySet<string>,
): boolean {
  const { originUrls } = readLocalRepoRemotesSync(candidateDir);
  const networkOriginKeys = originUrls
    .filter(isNetworkGitUrl)
    .map((u) => normalizeGitUrlKey(u))
    .filter(Boolean);

  if (networkOriginKeys.length === 0) {
    return false;
  }

  if (expectedNetworkUrlKeys.size > 0) {
    return !networkOriginKeys.some((k) => expectedNetworkUrlKeys.has(k));
  }

  if (normalizedRepo.includes("/")) {
    const expectedPath = normalizedRepo.toLowerCase();
    return !networkOriginKeys.some((k) => k.split("/").slice(1).join("/") === expectedPath);
  }

  return false;
}

function scanReposDirByRemoteUrl(
  resolvedReposDir: string,
  reposRealDir: string,
  normalizedRepo: string,
  normalizedRepoKey: string,
  expectedNetworkUrlKeys: ReadonlySet<string>,
  mode: "exact_url" | "namespace_fallback",
): { match?: string; ambiguous: boolean } {
  let entries: fsSync.Dirent[];
  try {
    entries = fsSync.readdirSync(resolvedReposDir, { withFileTypes: true });
  } catch {
    return { ambiguous: false };
  }

  const sortedDirs = entries
    .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  const matchedByRealDir = new Map<string, string>();

  for (const entry of sortedDirs) {
    const rawCandidate = path.resolve(resolvedReposDir, entry.name);
    const verified = resolveCandidateInReposDirSync(resolvedReposDir, reposRealDir, rawCandidate);
    if (!verified) {
      continue;
    }

    const { allUrls } = readLocalRepoRemotesSync(verified.candidateDir);
    const networkKeys = allUrls
      .filter(isNetworkGitUrl)
      .map((u) => normalizeGitUrlKey(u))
      .filter(Boolean);
    if (networkKeys.length === 0) {
      continue;
    }

    if (mode === "exact_url") {
      if (
        expectedNetworkUrlKeys.size > 0 &&
        networkKeys.some((rk) => expectedNetworkUrlKeys.has(rk))
      ) {
        if (!matchedByRealDir.has(verified.realDir)) {
          matchedByRealDir.set(verified.realDir, verified.candidateDir);
        }
      }
      continue;
    }

    // `namespace_fallback`: only used when no expected `gitUrl` was known
    for (const remoteKey of networkKeys) {
      const remoteNamespacePath = remoteKey.split("/").slice(1).join("/");
      if (normalizedRepo.includes("/")) {
        if (remoteNamespacePath === normalizedRepo.toLowerCase()) {
          if (!matchedByRealDir.has(verified.realDir)) {
            matchedByRealDir.set(verified.realDir, verified.candidateDir);
          }
          break;
        }
      } else {
        const remoteBase = remoteKey.split("/").pop() ?? remoteKey;
        if (remoteBase === normalizedRepoKey) {
          if (!matchedByRealDir.has(verified.realDir)) {
            matchedByRealDir.set(verified.realDir, verified.candidateDir);
          }
          break;
        }
      }
    }
  }

  if (matchedByRealDir.size > 1) {
    return { ambiguous: true };
  }
  if (matchedByRealDir.size === 1) {
    return { match: matchedByRealDir.values().next().value, ambiguous: false };
  }
  return { ambiguous: false };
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
      !hasConflictingOriginRemote(candidate, normalizedRepo, expectedNetworkUrlKeys)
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
      !hasConflictingOriginRemote(candidate, normalizedRepo, expectedNetworkUrlKeys)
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

async function resolveContainedRegularFile(
  resolvedRootDir: string,
  rootRealDir: string,
  ownerLabel: string,
  ownerKind: "repository" | "source",
  normRelFile: string,
): Promise<{ ok: true; realFilePath: string } | { ok: false; message: string }> {
  const targetFile = path.resolve(resolvedRootDir, normRelFile);
  if (
    !isSafeContainedRelativePath(normRelFile) ||
    !isPathStrictlyInsideRoot(resolvedRootDir, targetFile)
  ) {
    return {
      ok: false,
      message: `File "${normRelFile}" escapes ${ownerKind} root "${ownerLabel}"`,
    };
  }

  try {
    const lstat = await fs.lstat(targetFile);
    const targetRealFile = await fs.realpath(targetFile);
    if (!isPathStrictlyInsideRoot(rootRealDir, targetRealFile)) {
      return {
        ok: false,
        message: `File "${normRelFile}" resolves via symlink/junction outside ${ownerKind} root "${ownerLabel}"`,
      };
    }
    const stat = lstat.isSymbolicLink() ? await fs.stat(targetRealFile) : lstat;
    if (!stat.isFile()) {
      return {
        ok: false,
        message: `Path "${normRelFile}" in ${ownerKind} "${ownerLabel}" is not a regular file`,
      };
    }
    return { ok: true, realFilePath: targetRealFile };
  } catch {
    let ancestor = path.dirname(targetFile);
    while (isPathStrictlyInsideRoot(resolvedRootDir, ancestor)) {
      try {
        const ancestorReal = await fs.realpath(ancestor);
        if (!isPathStrictlyInsideRoot(rootRealDir, ancestorReal)) {
          return {
            ok: false,
            message: `Path "${normRelFile}" traverses a symlink/junction outside ${ownerKind} root "${ownerLabel}"`,
          };
        }
        break;
      } catch {
        ancestor = path.dirname(ancestor);
      }
    }
    return {
      ok: false,
      message: `File "${normRelFile}" not found in ${ownerKind} "${ownerLabel}"`,
    };
  }
}

export async function verifySourceAnchorOnDisk(
  sourceDir: string | undefined,
  anchor: Anchor,
): Promise<
  | { ok: true }
  | {
      ok: false;
      code: "ANCHOR_SOURCE_UNREACHABLE" | "BROKEN_ANCHOR_FILE" | "BROKEN_ANCHOR_SYMBOL";
      message: string;
    }
> {
  const sourceLabel = anchor.source ?? "unknown-source";
  if (!sourceDir) {
    return {
      ok: false,
      code: "ANCHOR_SOURCE_UNREACHABLE",
      message: `No local path configured for corpus source "${sourceLabel}"`,
    };
  }

  const resolvedSourceDir = path.resolve(sourceDir);
  let sourceRealDir: string;
  try {
    await fs.access(resolvedSourceDir);
    sourceRealDir = await fs.realpath(resolvedSourceDir);
    if (!(await fs.stat(sourceRealDir)).isDirectory()) {
      return {
        ok: false,
        code: "ANCHOR_SOURCE_UNREACHABLE",
        message: `Corpus source path "${sourceDir}" for "${sourceLabel}" is not a directory`,
      };
    }
  } catch {
    return {
      ok: false,
      code: "ANCHOR_SOURCE_UNREACHABLE",
      message: `Corpus source directory "${sourceDir}" for "${sourceLabel}" does not exist`,
    };
  }

  const normAnchorFile = toPosixPath(anchor.file).replace(/^(?:\.\/|\/)+/, "");
  const fileCheck = await resolveContainedRegularFile(
    resolvedSourceDir,
    sourceRealDir,
    sourceLabel,
    "source",
    normAnchorFile,
  );
  if (!fileCheck.ok) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_FILE",
      message: `Anchor ${fileCheck.message}`,
    };
  }

  if (anchor.symbol) {
    const content = await fs.readFile(fileCheck.realFilePath, "utf8");
    if (!containsSymbol(content, anchor.symbol)) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_SYMBOL",
        message: `Anchor symbol "${anchor.symbol}" not found in "${normAnchorFile}" (${sourceLabel})`,
      };
    }
  }

  return { ok: true };
}

export async function verifyCorpusSourceRefOnDisk(
  sourceDir: string | undefined,
  sourceRef: CorpusSourceRef,
  fallbackDocFile: string | undefined,
  sha256Cache?: Map<string, string>,
): Promise<
  | { ok: true; normPath?: string }
  | {
      ok: false;
      code: "SOURCE_UNREACHABLE" | "BROKEN_SOURCE_FILE" | "SOURCE_SHA256_MISMATCH";
      normPath?: string;
      actualSha256?: string;
      message: string;
    }
> {
  if (!sourceDir) {
    return {
      ok: false,
      code: "SOURCE_UNREACHABLE",
      message: `No local path configured for corpus source "${sourceRef.source}"`,
    };
  }

  const resolvedSourceDir = path.resolve(sourceDir);
  let sourceRealDir: string;
  try {
    await fs.access(resolvedSourceDir);
    sourceRealDir = await fs.realpath(resolvedSourceDir);
    if (!(await fs.stat(sourceRealDir)).isDirectory()) {
      return {
        ok: false,
        code: "SOURCE_UNREACHABLE",
        message: `Corpus source path "${sourceDir}" for "${sourceRef.source}" is not a directory`,
      };
    }
  } catch {
    return {
      ok: false,
      code: "SOURCE_UNREACHABLE",
      message: `Corpus source directory "${sourceDir}" for "${sourceRef.source}" does not exist`,
    };
  }

  const rawTargetRel = sourceRef.path ?? (sourceRef.sha256 ? fallbackDocFile : undefined);
  if (!rawTargetRel) {
    if (sourceRef.sha256) {
      return {
        ok: false,
        code: "BROKEN_SOURCE_FILE",
        message: `Source "${sourceRef.source}" specifies sha256 without a file path`,
      };
    }
    return { ok: true };
  }

  const normRel = toPosixPath(rawTargetRel).replace(/^(?:\.\/|\/)+/, "");
  const fileCheck = await resolveContainedRegularFile(
    resolvedSourceDir,
    sourceRealDir,
    sourceRef.source,
    "source",
    normRel,
  );
  if (!fileCheck.ok) {
    return {
      ok: false,
      code: "BROKEN_SOURCE_FILE",
      normPath: normRel,
      message: fileCheck.message,
    };
  }

  if (sourceRef.sha256) {
    const actualSha256 = await computeFileSha256(fileCheck.realFilePath, sha256Cache);
    if (actualSha256.toLowerCase() !== sourceRef.sha256.toLowerCase()) {
      return {
        ok: false,
        code: "SOURCE_SHA256_MISMATCH",
        normPath: normRel,
        actualSha256,
        message: `Source "${sourceRef.source}" file "${normRel}" SHA-256 mismatch (pinned ${sourceRef.sha256.slice(0, 12)}..., actual ${actualSha256.slice(0, 12)}...)`,
      };
    }
  }

  return { ok: true, normPath: normRel };
}

async function verifyAnchorOnDisk(
  repoDir: string | undefined,
  anchor: Anchor,
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  if (!repoDir) {
    return {
      ok: false,
      code: "ANCHOR_REPO_UNREACHABLE",
      message: `No local checkout path configured for repository "${anchor.repo}"`,
    };
  }

  try {
    await fs.access(repoDir);
  } catch {
    return {
      ok: false,
      code: "ANCHOR_REPO_UNREACHABLE",
      message: `Repository checkout "${repoDir}" for "${anchor.repo}" does not exist`,
    };
  }

  const normAnchorFile = toPosixPath(anchor.file).replace(/^(?:\.\/|\/)+/, "");
  const resolvedRepoDir = path.resolve(repoDir);
  const targetFile = path.resolve(resolvedRepoDir, normAnchorFile);

  if (
    !isSafeContainedRelativePath(normAnchorFile) ||
    !isPathStrictlyInsideRoot(resolvedRepoDir, targetFile)
  ) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_FILE",
      message: `Anchor file "${normAnchorFile}" escapes repository root "${anchor.repo}"`,
    };
  }

  let repoRealDir = resolvedRepoDir;
  try {
    repoRealDir = await fs.realpath(resolvedRepoDir);
  } catch {
    return {
      ok: false,
      code: "ANCHOR_REPO_UNREACHABLE",
      message: `Repository checkout "${repoDir}" for "${anchor.repo}" could not be resolved`,
    };
  }

  const isBareRepo = isGitRepoRoot(resolvedRepoDir) && (await isBareGitRepository(resolvedRepoDir));

  // Bare Git repository: verify `HEAD:<file>` exists strictly as a `"blob"` (rejecting `"tree"` directories)
  if (isBareRepo) {
    const headSha = await resolveGitCommit(resolvedRepoDir, "HEAD");
    if (!headSha) {
      return {
        ok: false,
        code: "ANCHOR_REPO_UNREACHABLE",
        message: `Repository "${anchor.repo}" at "${resolvedRepoDir}" has no resolvable HEAD commit`,
      };
    }

    const gitBlob = await inspectGitFileAtRef(
      resolvedRepoDir,
      headSha,
      normAnchorFile,
      Boolean(anchor.symbol),
    );
    if (!gitBlob.exists) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_FILE",
        message: `Anchor file "${normAnchorFile}" not found as blob in bare repo "${anchor.repo}"`,
      };
    }

    if (anchor.symbol && (!gitBlob.content || !containsSymbol(gitBlob.content, anchor.symbol))) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_SYMBOL",
        message: `Anchor symbol "${anchor.symbol}" not found in "${normAnchorFile}" (${anchor.repo})`,
      };
    }

    return { ok: true };
  }

  // Non-bare working-tree checkout: inspect live file on disk ONLY (never fall back to deleted files in `HEAD`!)
  let content: string | undefined;
  let fileExists = false;

  try {
    const lstat = await fs.lstat(targetFile);
    const targetRealFile = await fs.realpath(targetFile);
    if (!isPathStrictlyInsideRoot(repoRealDir, targetRealFile)) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_FILE",
        message: `Anchor file "${normAnchorFile}" resolves via symlink/junction outside repository root "${anchor.repo}"`,
      };
    }
    const stat = lstat.isSymbolicLink() ? await fs.stat(targetRealFile) : lstat;
    if (!stat.isFile()) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_FILE",
        message: `Anchor path "${normAnchorFile}" in repo "${anchor.repo}" is not a regular file`,
      };
    }
    fileExists = true;
    if (anchor.symbol) {
      content = await fs.readFile(targetRealFile, "utf8");
    }
  } catch {
    let ancestor = path.dirname(targetFile);
    while (isPathStrictlyInsideRoot(resolvedRepoDir, ancestor)) {
      try {
        const ancestorReal = await fs.realpath(ancestor);
        if (!isPathStrictlyInsideRoot(repoRealDir, ancestorReal)) {
          return {
            ok: false,
            code: "BROKEN_ANCHOR_FILE",
            message: `Anchor path "${normAnchorFile}" traverses a symlink/junction outside repository root "${anchor.repo}"`,
          };
        }
        break;
      } catch {
        ancestor = path.dirname(ancestor);
      }
    }
  }

  if (!fileExists) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_FILE",
      message: `Anchor file "${normAnchorFile}" not found in working tree of repo "${anchor.repo}"`,
    };
  }

  if (anchor.symbol && (!content || !containsSymbol(content, anchor.symbol))) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_SYMBOL",
      message: `Anchor symbol "${anchor.symbol}" not found in "${normAnchorFile}" (${anchor.repo})`,
    };
  }

  return { ok: true };
}

function detectDependencyCycles(wiki: LoadedWiki): string[][] {
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenCycleKeys = new Set<string>();

  const sortedIds = Array.from(wiki.scenes.keys()).sort((a, b) => a.localeCompare(b));

  function dfs(nodeId: string): void {
    visited.add(nodeId);
    inStack.add(nodeId);
    stack.push(nodeId);

    const scene = wiki.scenes.get(nodeId);
    const uniqueDeps = Array.from(new Set(scene?.frontmatter.dependsOn ?? []));
    for (const depId of uniqueDeps) {
      if (!wiki.scenes.has(depId) || depId === nodeId) {
        continue;
      }
      if (!visited.has(depId)) {
        dfs(depId);
      } else if (inStack.has(depId)) {
        const idx = stack.indexOf(depId);
        if (idx !== -1) {
          const cycle = [...stack.slice(idx), depId];
          const key = cycle.slice(0, -1).sort().join("|");
          if (!seenCycleKeys.has(key)) {
            seenCycleKeys.add(key);
            cycles.push(cycle);
          }
        }
      }
    }

    stack.pop();
    inStack.delete(nodeId);
  }

  for (const sceneId of sortedIds) {
    if (!visited.has(sceneId)) {
      dfs(sceneId);
    }
  }

  return cycles;
}

/**
 * Validates structural OKF contracts, frontmatter schemas, required Markdown sections,
 * dependency graph integrity, and optional live source anchors.
 */
export async function validateWiki(
  rootDirOrWiki: string | LoadedWiki,
  options: ValidateWikiOptions = {},
): Promise<ValidationResult> {
  const wiki =
    typeof rootDirOrWiki === "string"
      ? await loadWiki(rootDirOrWiki, { strict: false })
      : rootDirOrWiki;
  const strict = options.strict ?? false;
  const issues: ValidationIssue[] = [];
  const reportedMismatchPaths = new Set<string>();

  let rootDirExists = false;
  try {
    rootDirExists = fsSync.statSync(wiki.rootDir).isDirectory();
  } catch {
    rootDirExists = false;
  }

  if (!rootDirExists || !wiki.configExists) {
    const alreadyHasConfigParseError = wiki.parseErrors.some(
      (e) => e.relativePath === "wiki.config.yaml",
    );
    if (!alreadyHasConfigParseError) {
      issues.push({
        code: "MISSING_WIKI_CONFIG",
        severity: "error",
        message: !rootDirExists
          ? `Wiki root directory "${wiki.rootDir}" does not exist`
          : `Missing required "wiki.config.yaml" in "${wiki.rootDir}"`,
        path: "wiki.config.yaml",
      });
    }
  }

  for (const err of wiki.parseErrors) {
    if (err.code === "FOLDER_ID_MISMATCH") {
      reportedMismatchPaths.add(err.relativePath);
    }
    issues.push({
      code: err.code,
      severity: "error",
      message: err.message,
      path: err.relativePath,
      ...(err.entityId ? { entityId: err.entityId } : {}),
      ...(err.field ? { field: err.field } : {}),
    });
  }

  // Domain structural checks & duplicate domain alias checks
  const domainAliasOwners = new Map<string, string>();
  const sortedDomains = Array.from(wiki.domains.values()).sort((a, b) =>
    a.domainId.localeCompare(b.domainId),
  );

  for (const domain of sortedDomains) {
    if (!KEBAB_CASE_REGEX.test(domain.domainId)) {
      issues.push({
        code: "INVALID_DOMAIN_FOLDER",
        severity: "error",
        message: `Domain folder "${domain.domainId}" must be kebab-case`,
        path: domain.relativePath,
        entityId: domain.domainId,
      });
    }

    if (
      domain.frontmatter.domainId !== domain.domainId &&
      !reportedMismatchPaths.has(domain.relativePath)
    ) {
      issues.push({
        code: "FOLDER_ID_MISMATCH",
        severity: "error",
        message: `Frontmatter domainId "${domain.frontmatter.domainId}" does not match folder name "${domain.domainId}"`,
        path: domain.relativePath,
        entityId: domain.domainId,
        field: "domainId",
      });
    }

    const hasBoundarySection = domain.headings.some((h) => DOMAIN_BOUNDARY_HEADING_REGEX.test(h));
    if (!hasBoundarySection) {
      issues.push({
        code: "MISSING_DOMAIN_SECTION",
        severity: "error",
        message: `Domain "${domain.domainId}" is missing required section "域身份与边界" or "Domain Identity & Boundaries"`,
        path: domain.relativePath,
        entityId: domain.domainId,
        field: "markdown",
      });
    }

    for (const alias of domain.frontmatter.aliases) {
      const key = alias.trim().toLowerCase();
      if (!key) {
        continue;
      }
      const existing = domainAliasOwners.get(key);
      if (existing && existing !== domain.domainId) {
        issues.push({
          code: "DUPLICATE_DOMAIN_ALIAS",
          severity: "warning",
          message: `Alias "${alias}" is shared between domains "${existing}" and "${domain.domainId}"`,
          path: domain.relativePath,
          entityId: domain.domainId,
          field: "aliases",
        });
      } else if (!existing) {
        domainAliasOwners.set(key, domain.domainId);
      }
    }
  }

  // Scene structural, graph reference, alias, placeholder, and optional anchor checks
  const sceneAliasOwners = new Map<string, string>();
  const infraDomains = new Set(wiki.config.infrastructureDomains);
  const referencedRepoKeys = new Set<string>();
  const referencedGitUrlKeys = new Set<string>();
  let sceneCount = 0;
  let infrastructureCount = 0;

  const sortedScenes = Array.from(wiki.scenes.values()).sort((a, b) => a.id.localeCompare(b.id));
  const sha256Cache = new Map<string, string>();

  for (const scene of sortedScenes) {
    if (scene.kind === "infrastructure") {
      infrastructureCount += 1;
    } else {
      sceneCount += 1;
    }

    for (const repoRef of scene.frontmatter.repositories) {
      referencedRepoKeys.add(
        toPosixPath(repoRef.repo.trim())
          .replace(/\.git$/i, "")
          .toLowerCase(),
      );
      if (repoRef.gitUrl) {
        referencedGitUrlKeys.add(normalizeGitUrlKey(repoRef.gitUrl));
      }
    }
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (anchor.repo) {
        referencedRepoKeys.add(
          toPosixPath(anchor.repo.trim())
            .replace(/\.git$/i, "")
            .toLowerCase(),
        );
      }
    }

    const parentDomain = wiki.domains.get(scene.domainId);
    const isInfraDomain =
      infraDomains.has(scene.domainId) || Boolean(parentDomain?.isInfrastructureDomain);
    if (isInfraDomain && scene.frontmatter.schema !== "infrastructure-index/v1") {
      issues.push({
        code: "INFRA_DOMAIN_SCHEMA_MISMATCH",
        severity: "error",
        message: `Scene "${scene.id}" sits inside infrastructure domain "${scene.domainId}" with schema "${scene.frontmatter.schema}". Change schema to "infrastructure-index/v1"`,
        path: scene.relativePath,
        entityId: scene.id,
        field: "schema",
      });
    }

    if (!KEBAB_CASE_REGEX.test(scene.sceneId)) {
      issues.push({
        code: "INVALID_SCENE_FOLDER",
        severity: "error",
        message: `Scene folder "${scene.sceneId}" in "${scene.id}" must be kebab-case`,
        path: scene.relativePath,
        entityId: scene.id,
      });
    }

    if (
      scene.frontmatter.sceneId !== scene.sceneId &&
      !reportedMismatchPaths.has(scene.relativePath)
    ) {
      issues.push({
        code: "FOLDER_ID_MISMATCH",
        severity: "error",
        message: `Frontmatter sceneId "${scene.frontmatter.sceneId}" does not match folder name "${scene.sceneId}"`,
        path: scene.relativePath,
        entityId: scene.id,
        field: "sceneId",
      });
    }

    if (!wiki.domains.has(scene.domainId)) {
      issues.push({
        code: "MISSING_PARENT_DOMAIN",
        severity: "error",
        message: `Scene "${scene.id}" belongs to domain "${scene.domainId}", which has no valid domain index.md`,
        path: scene.relativePath,
        entityId: scene.id,
      });
    }

    if (scene.kind === "scene") {
      let hasChainSectionHeading = false;
      for (const reqSection of REQUIRED_SCENE_SECTIONS) {
        const found = scene.headings.some((h) => reqSection.regex.test(h));
        if (found && reqSection.label.startsWith("3.")) {
          hasChainSectionHeading = true;
        }
        if (!found) {
          issues.push({
            code: "MISSING_SCENE_SECTION",
            severity: "error",
            message: `Scene "${scene.id}" is missing required Markdown heading "${reqSection.label}"`,
            path: scene.relativePath,
            entityId: scene.id,
            field: "markdown",
          });
        }
      }

      if (hasChainSectionHeading && !hasExplicitChainSubheadings(scene.content)) {
        issues.push({
          code: "MISSING_CHAIN_SUBHEADINGS",
          severity: "warning",
          message: `Scene "${scene.id}" has no explicit "### <Chain Name>" subheadings under Section 3 (3. 链路详解 / 3. Chain Details); organize each interface chain under a "###" subheading`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "markdown",
        });
      }

      const pendingCheck = extractPendingConfirmations(scene.content);
      if (pendingCheck.sectionFound && pendingCheck.isEmptyBody) {
        issues.push({
          code: "EMPTY_PENDING_CONFIRMATIONS",
          severity: "error",
          message: `Scene "${scene.id}" has an empty "4. Pending Confirmations" section (HTML comments and code blocks do not count); explicitly write "None" / "无" or list unresolved items`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "markdown",
        });
      }

      const contentPlaceholders = detectSceneContentPlaceholders(scene.content);
      const zeroShaRepos = scene.frontmatter.repositories.filter((r) =>
        /^0+$/.test(r.commitId.trim()),
      );
      if (contentPlaceholders.length > 0 || zeroShaRepos.length > 0) {
        const details: string[] = [
          ...contentPlaceholders.map((p) => `placeholder "${p}"`),
          ...zeroShaRepos.map((r) => `all-zero commitId "${r.commitId}" on "${r.repo}"`),
        ];
        issues.push({
          code: "PLACEHOLDER_CONTENT",
          severity: "warning",
          message: `Scene "${scene.id}" contains unverified scaffold placeholders (${details.join(", ")})`,
          path: scene.relativePath,
          entityId: scene.id,
          field:
            zeroShaRepos.length > 0 && contentPlaceholders.length === 0
              ? "repositories"
              : "markdown",
        });
      }
    }

    const seenDeps = new Set<string>();
    for (const depId of scene.frontmatter.dependsOn) {
      if (seenDeps.has(depId)) {
        issues.push({
          code: "DUPLICATE_DEPENDENCY",
          severity: "warning",
          message: `Scene "${scene.id}" lists duplicate dependency "${depId}" in dependsOn`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "dependsOn",
        });
        continue;
      }
      seenDeps.add(depId);

      if (depId === scene.id) {
        issues.push({
          code: "SELF_DEPENDENCY",
          severity: "error",
          message: `Scene "${scene.id}" cannot list itself in dependsOn`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "dependsOn",
        });
      } else if (!wiki.scenes.has(depId)) {
        issues.push({
          code: "DANGLING_DEPENDENCY",
          severity: "error",
          message: `Scene "${scene.id}" dependsOn "${depId}", which does not exist`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "dependsOn",
        });
      }
    }

    for (const alias of scene.frontmatter.aliases) {
      const key = alias.trim().toLowerCase();
      if (!key) {
        continue;
      }
      const existing = sceneAliasOwners.get(key);
      if (existing && existing !== scene.id) {
        issues.push({
          code: "DUPLICATE_SCENE_ALIAS",
          severity: "warning",
          message: `Alias "${alias}" is shared between "${existing}" and "${scene.id}"`,
          path: scene.relativePath,
          entityId: scene.id,
          field: "aliases",
        });
      } else if (!existing) {
        sceneAliasOwners.set(key, scene.id);
      }
    }

    if (options.checkAnchors) {
      if (scene.frontmatter.sources) {
        for (const sourceRef of scene.frontmatter.sources) {
          if (!sourceRef.path && !sourceRef.sha256) {
            continue;
          }
          const docAnchors = (scene.frontmatter.anchors ?? []).filter(
            (a) =>
              a.source &&
              toPosixPath(a.source.trim()).toLowerCase() ===
                toPosixPath(sourceRef.source.trim()).toLowerCase() &&
              a.kind === "document",
          );
          const fallbackDocFile = docAnchors.length === 1 ? docAnchors[0]?.file : undefined;
          const sourceDir = resolveLocalSourceDir(wiki, sourceRef.source, options);
          const srcCheck = await verifyCorpusSourceRefOnDisk(
            sourceDir,
            sourceRef,
            fallbackDocFile,
            sha256Cache,
          );
          if (!srcCheck.ok) {
            issues.push({
              code: srcCheck.code,
              severity: "error",
              message: srcCheck.message,
              path: scene.relativePath,
              entityId: scene.id,
              field: "sources",
            });
          }
        }
      }

      if (scene.frontmatter.anchors) {
        for (const anchor of scene.frontmatter.anchors) {
          if (anchor.repo) {
            const anchorNorm = toPosixPath(anchor.repo.trim())
              .replace(/\.git$/i, "")
              .toLowerCase();
            const matchingRepoRef = scene.frontmatter.repositories.find(
              (r) =>
                toPosixPath(r.repo.trim())
                  .replace(/\.git$/i, "")
                  .toLowerCase() === anchorNorm,
            );
            const repoDir = resolveLocalRepoDir(wiki, anchor.repo, {
              ...options,
              ...(matchingRepoRef?.gitUrl ? { gitUrl: matchingRepoRef.gitUrl } : {}),
            });
            const check = await verifyAnchorOnDisk(repoDir, anchor);
            if (!check.ok) {
              issues.push({
                code: check.code,
                severity: "error",
                message: check.message,
                path: scene.relativePath,
                entityId: scene.id,
                field: "anchors",
              });
            }
          } else if (anchor.source) {
            const sourceDir = resolveLocalSourceDir(wiki, anchor.source, options);
            const check = await verifySourceAnchorOnDisk(sourceDir, anchor);
            if (!check.ok) {
              issues.push({
                code: check.code,
                severity: "error",
                message: check.message,
                path: scene.relativePath,
                entityId: scene.id,
                field: "anchors",
              });
            }
          }
        }
      }
    }
  }

  // Orphan repositories in wiki.config.yaml when wiki has at least one scene/infrastructure doc
  if (wiki.scenes.size > 0 && wiki.config.repositories) {
    for (const cfgRepo of wiki.config.repositories) {
      const normKey = toPosixPath(cfgRepo.repo.trim())
        .replace(/\.git$/i, "")
        .toLowerCase();
      const normUrl = cfgRepo.gitUrl ? normalizeGitUrlKey(cfgRepo.gitUrl) : "";
      const isReferenced =
        referencedRepoKeys.has(normKey) || Boolean(normUrl && referencedGitUrlKeys.has(normUrl));
      if (!isReferenced) {
        issues.push({
          code: "ORPHAN_CONFIG_REPO",
          severity: "warning",
          message: `Repository '${cfgRepo.repo}' in wiki.config.yaml is not referenced by any scene`,
          path: "wiki.config.yaml",
          field: "repositories",
        });
      }
    }
  }

  // Dependency cycles: reported as warning by default, promoted to error when strict === true
  const cycles = detectDependencyCycles(wiki);
  for (const cycle of cycles) {
    const startScene = cycle[0] ? wiki.scenes.get(cycle[0]) : undefined;
    issues.push({
      code: "DEPENDENCY_CYCLE",
      severity: strict ? "error" : "warning",
      message: `Dependency cycle detected: ${cycle.join(" -> ")}`,
      ...(startScene ? { path: startScene.relativePath } : {}),
      ...(cycle[0] ? { entityId: cycle[0] } : {}),
      field: "dependsOn",
    });
  }

  let checkedDetails = 0;
  for (const scene of wiki.scenes.values()) {
    checkedDetails += scene.details.length;
  }

  const checkedFiles =
    (wiki.configExists ? 1 : 0) +
    wiki.domains.size +
    wiki.scenes.size +
    checkedDetails +
    wiki.parseErrors.length;
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;
  const valid = errorCount === 0 && (!strict || warningCount === 0);

  return {
    valid,
    strict,
    checkedFiles,
    domainCount: wiki.domains.size,
    sceneCount,
    infrastructureCount,
    errorCount,
    warningCount,
    issues,
  };
}
