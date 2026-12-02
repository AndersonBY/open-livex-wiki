import fsSync from "node:fs";
import path from "node:path";
import { isGitRepoRoot } from "../git-utils.js";
import { isPathStrictlyInsideRoot } from "../loader/paths.js";
import { normalizeGitUrlKey } from "../utils.js";

export function isNetworkGitUrl(rawUrl: string): boolean {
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

export function isDirectorySync(dirPath: string): boolean {
  try {
    return fsSync.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function resolveCandidateInReposDirSync(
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

export function hasConflictingOriginRemote(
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

export function scanReposDirByRemoteUrl(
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
