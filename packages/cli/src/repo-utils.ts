import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import {
  COMMIT_SHA_REGEX,
  parseSafeYaml,
  sanitizeGitRemoteUrl,
  stringifySafeYaml,
  toPosixPath,
  type WikiConfig,
  WikiConfigSchema,
  type WikiRepoConfig,
} from "@open-livex-wiki/core";

const execFileAsync = promisify(execFile);

export interface InspectedLocalGitRepo {
  repo: string;
  gitUrl: string;
  branch: string;
  commitId?: string;
  localPath: string;
  absPath: string;
}

export function resolveReposDirOption(reposDir?: string): string | undefined {
  const raw = reposDir?.trim() || process.env.OLW_REPOS_DIR?.trim();
  return raw ? path.resolve(raw) : undefined;
}

export interface ResolvedCliWikiEnv {
  wikiDir: string;
  reposDir?: string;
}

async function readLinkedMcpEnvFromDir(
  dir: string,
): Promise<{ wikiDir?: string; reposDir?: string }> {
  try {
    const raw = await fs.readFile(path.join(dir, ".mcp.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      mcpServers?: Record<string, { env?: Record<string, string> }>;
    };
    const env = parsed?.mcpServers?.["open-livex-wiki"]?.env;
    if (!env || typeof env !== "object") {
      return {};
    }
    const wikiDir = typeof env.OLW_WIKI_DIR === "string" ? env.OLW_WIKI_DIR.trim() : undefined;
    const reposDir = typeof env.OLW_REPOS_DIR === "string" ? env.OLW_REPOS_DIR.trim() : undefined;
    return {
      ...(wikiDir ? { wikiDir: path.resolve(dir, wikiDir) } : {}),
      ...(reposDir ? { reposDir: path.resolve(dir, reposDir) } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Resolves effective `wikiDir` and `reposDir` for CLI read/validation commands.
 * Precedence for `wikiDir`: explicit `--wiki` -> `OLW_WIKI_DIR` -> `cwd` (if `wiki.config.yaml` exists) -> linked `.mcp.json` (`olw link`) -> `cwd`.
 * Precedence for `reposDir`: explicit `--repos-dir` -> `OLW_REPOS_DIR` -> linked `.mcp.json` (`olw link`).
 */
export async function resolveCliWikiAndRepos(options: {
  wiki?: string;
  reposDir?: string;
  cwd?: string;
}): Promise<ResolvedCliWikiEnv> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const explicitRepos = resolveReposDirOption(options.reposDir);

  if (options.wiki?.trim()) {
    return {
      wikiDir: path.resolve(options.wiki.trim()),
      reposDir: explicitRepos,
    };
  }

  const envWiki = process.env.OLW_WIKI_DIR?.trim();
  if (envWiki) {
    return {
      wikiDir: path.resolve(envWiki),
      reposDir: explicitRepos,
    };
  }

  try {
    const stat = await fs.stat(path.join(cwd, "wiki.config.yaml"));
    if (stat.isFile()) {
      return {
        wikiDir: cwd,
        reposDir: explicitRepos,
      };
    }
  } catch {
    // Check linked .mcp.json below
  }

  const linked = await readLinkedMcpEnvFromDir(cwd);
  return {
    wikiDir: linked.wikiDir ?? cwd,
    reposDir: explicitRepos ?? linked.reposDir,
  };
}

const YAML_RESERVED_SCALARS_REGEX = /^(?:true|false|null|yes|no|on|off|y|n|inf|nan|~)$/i;

/**
 * Safely quotes YAML scalar strings so numbers, scientific notation (`"1e3"`), hex/octal (`"0x10"`),
 * booleans (`"true"`, `"yes"`, `"off"`), `null`, leading dots/dashes, and special characters
 * always round-trip losslessly as YAML strings.
 */
export function yamlQuote(value: string): string {
  if (
    value.length > 0 &&
    /^[A-Za-z][A-Za-z0-9._/-]*$/.test(value) &&
    !YAML_RESERVED_SCALARS_REGEX.test(value)
  ) {
    return value;
  }
  return JSON.stringify(value);
}

/**
 * Strips embedded credentials (`username` and `password`) from `http://`, `https://`,
 * `ssh://`, `git://` URLs and strips `:password` from SCP-style `user:secret@host:path`
 * remotes while preserving standard `git@host:path` SSH remotes.
 * Delegates to `@open-livex-wiki/core`'s `sanitizeGitRemoteUrl`.
 */
export function sanitizeRemoteUrl(rawUrl: string): string {
  return sanitizeGitRemoteUrl(rawUrl);
}

function resolveCanonicalTargetOrAncestor(absPath: string, rejectDanglingSymlink: boolean): string {
  const resolvedAbs = path.resolve(absPath);
  let cur = resolvedAbs;

  while (true) {
    try {
      const lstat = fsSync.lstatSync(cur);
      let realCur: string;
      try {
        realCur = fsSync.realpathSync(cur);
      } catch {
        if (rejectDanglingSymlink && lstat.isSymbolicLink()) {
          throw new Error(`Refusing to write through dangling symbolic link "${cur}".`);
        }
        realCur = cur;
      }
      const tail = path.relative(cur, resolvedAbs);
      return tail ? path.resolve(realCur, tail) : realCur;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code && code !== "ENOENT" && code !== "ENOTDIR") {
        throw err;
      }
      const parent = path.dirname(cur);
      if (parent === cur) {
        return resolvedAbs;
      }
      cur = parent;
    }
  }
}

/**
 * Verifies that `targetPath` (resolved through `fs.realpathSync` on its deepest existing
 * ancestor, plus rejecting dangling symlinks) stays strictly inside `rootDir` (or equals
 * `rootDir` when `allowEqual === true`). Prevents symlink/junction escapes on write commands.
 */
export function assertTargetWithinRoot(
  rootDir: string,
  targetPath: string,
  allowEqual = false,
): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  const canonicalRoot = resolveCanonicalTargetOrAncestor(resolvedRoot, true);
  const canonicalTarget = resolveCanonicalTargetOrAncestor(resolvedTarget, true);

  const normRoot = process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot;
  const normTarget = process.platform === "win32" ? canonicalTarget.toLowerCase() : canonicalTarget;

  const rel = path.relative(normRoot, normTarget);
  if (rel === "") {
    if (!allowEqual) {
      throw new Error(
        `Target path "${resolvedTarget}" must be a descendant inside root directory "${resolvedRoot}".`,
      );
    }
    return;
  }

  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(
      `Refusing to write outside root directory "${resolvedRoot}": "${resolvedTarget}" resolves outside root via symlink or junction ("${canonicalTarget}").`,
    );
  }
}

/**
 * Writes UTF-8 content atomically via a temporary sibling file followed by `fs.rename`,
 * after enforcing `assertTargetWithinRoot` when `rootDir` is provided.
 */
export async function writeFileAtomic(
  targetPath: string,
  content: string | Uint8Array,
  rootDir?: string,
): Promise<void> {
  const resolvedTarget = path.resolve(targetPath);
  if (rootDir) {
    assertTargetWithinRoot(rootDir, resolvedTarget);
  }
  const parentDir = path.dirname(resolvedTarget);
  await fs.mkdir(parentDir, { recursive: true });
  if (rootDir) {
    assertTargetWithinRoot(rootDir, resolvedTarget);
  }

  const tmpPath = path.join(parentDir, `.olw-tmp-${process.pid}-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(tmpPath, content, "utf8");
    await fs.rename(tmpPath, resolvedTarget);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export function computeWikiRelativeOrAbsPosixPath(wikiDir: string, targetAbsDir: string): string {
  const resolvedWiki = path.resolve(wikiDir);
  const resolvedTarget = path.resolve(targetAbsDir);
  const rel = path.relative(resolvedWiki, resolvedTarget);
  if (rel === "") {
    return ".";
  }
  if (path.isAbsolute(rel)) {
    return toPosixPath(resolvedTarget);
  }
  return toPosixPath(rel);
}

export function extractRepoSlugFromGitUrl(gitUrl: string, fallbackFolder = "repo"): string {
  const cleaned = sanitizeRemoteUrl(gitUrl);
  const cleanFallback = fallbackFolder.replace(/\.git$/i, "").trim() || "repo";

  if (/^(?:git\+)?(?:https?|ssh|git):\/\//i.test(cleaned)) {
    const parseTarget = /^git\+/i.test(cleaned) ? cleaned.slice(4) : cleaned;
    try {
      const parsed = new URL(parseTarget);
      const segments = parsed.pathname
        .replace(/\.git$/i, "")
        .split("/")
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s !== "." && s !== "..");
      if (segments.length >= 1) {
        return segments.join("/");
      }
    } catch {
      // Fall through
    }
  }

  const scpMatch = /^[^@:\s]+@[^:\s]+:(.+)$/.exec(cleaned);
  if (scpMatch?.[1]) {
    const segments = scpMatch[1]
      .replace(/\.git$/i, "")
      .split("/")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== "." && s !== "..");
    if (segments.length >= 1) {
      return segments.join("/");
    }
  }

  return cleanFallback;
}

export const extractRepoSlug = extractRepoSlugFromGitUrl;

async function runGitSafe(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      windowsHide: true,
    });
    const out = stdout.trim();
    return out.length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

export async function isDirectoryOnDisk(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function inspectLocalGitRepo(
  rawRepoDir: string,
  wikiDir: string,
): Promise<InspectedLocalGitRepo> {
  const absPath = path.resolve(rawRepoDir);
  if (!(await isDirectoryOnDisk(absPath))) {
    throw new Error(`Local repository directory does not exist: ${absPath}`);
  }

  const insideGit = await runGitSafe(absPath, ["rev-parse", "--git-dir"]);
  if (!insideGit) {
    throw new Error(`Directory is not a Git repository: ${absPath}`);
  }

  const folderName = path.basename(absPath).replace(/\.git$/i, "") || "repository";
  const rawRemoteUrl = await runGitSafe(absPath, ["config", "--get", "remote.origin.url"]);
  const sanitizedRemote = rawRemoteUrl ? sanitizeRemoteUrl(rawRemoteUrl) : undefined;
  const gitUrl = sanitizedRemote || `https://example.com/${folderName}.git`;
  const repo = sanitizedRemote
    ? extractRepoSlugFromGitUrl(sanitizedRemote, folderName)
    : folderName;

  const symbolicBranch = await runGitSafe(absPath, ["symbolic-ref", "--short", "HEAD"]);
  let branch = symbolicBranch;
  if (!branch) {
    const abbrev = await runGitSafe(absPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    branch = abbrev && abbrev !== "HEAD" ? abbrev : "main";
  }

  const headSha = await runGitSafe(absPath, ["rev-parse", "HEAD"]);
  const commitId = headSha && COMMIT_SHA_REGEX.test(headSha) ? headSha : undefined;
  const localPath = computeWikiRelativeOrAbsPosixPath(wikiDir, absPath);

  return {
    repo,
    gitUrl,
    branch,
    ...(commitId ? { commitId } : {}),
    localPath,
    absPath,
  };
}

export function serializeWikiConfigYaml(config: WikiConfig): string {
  const gov = config.governance ?? {
    autoMergeMinConfidence: 0.9,
    requireZeroPendingForAutoMerge: true,
    protectedSchemas: ["domain-index/v1", "infrastructure-index/v1"],
  };

  const normalized: Record<string, unknown> = {
    version: config.version,
    name: config.name,
    ...(config.description !== undefined ? { description: config.description } : {}),
    domainsDir: config.domainsDir || "domains",
    infrastructureDomains: config.infrastructureDomains ?? ["business-infrastructure"],
    ...(config.repositories !== undefined
      ? {
          repositories: config.repositories.map((entry) => ({
            repo: entry.repo,
            ...(entry.gitUrl ? { gitUrl: sanitizeGitRemoteUrl(entry.gitUrl) } : {}),
            ...(entry.branch ? { branch: entry.branch } : {}),
            ...(entry.localPath ? { localPath: toPosixPath(entry.localPath) } : {}),
          })),
        }
      : {}),
    ...(config.sources !== undefined
      ? {
          sources: config.sources.map((entry) => ({
            source: entry.source,
            ...(entry.localPath ? { localPath: toPosixPath(entry.localPath) } : {}),
            ...(entry.description !== undefined ? { description: entry.description } : {}),
          })),
        }
      : {}),
    governance: {
      autoMergeMinConfidence: gov.autoMergeMinConfidence,
      requireZeroPendingForAutoMerge: gov.requireZeroPendingForAutoMerge,
      protectedSchemas: gov.protectedSchemas,
    },
  };

  return stringifySafeYaml(normalized);
}

export async function readWikiConfigFile(wikiDir: string): Promise<WikiConfig> {
  const configPath = path.join(path.resolve(wikiDir), "wiki.config.yaml");
  let raw: string;
  try {
    raw = await fs.readFile(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new Error(
        `Missing wiki.config.yaml in "${path.resolve(wikiDir)}". Run "olw init <dir> --bare" first.`,
      );
    }
    throw err;
  }
  const parsed = parseSafeYaml(raw);
  return WikiConfigSchema.parse(parsed);
}

export async function writeWikiConfigFile(wikiDir: string, config: WikiConfig): Promise<void> {
  const resolvedWikiDir = path.resolve(wikiDir);
  const validated = WikiConfigSchema.parse(config);
  const serialized = serializeWikiConfigYaml(validated);
  const configPath = path.join(resolvedWikiDir, "wiki.config.yaml");
  await writeFileAtomic(configPath, serialized, resolvedWikiDir);
}

export function upsertWikiConfigRepositories(
  config: WikiConfig,
  incoming: WikiRepoConfig[],
): WikiConfig {
  if (incoming.length === 0) {
    return config;
  }
  const existing = [...(config.repositories ?? [])];
  for (const item of incoming) {
    const normIncoming = toPosixPath(item.repo.trim()).replace(/\.git$/i, "");
    const idx = existing.findIndex(
      (r) => toPosixPath(r.repo.trim()).replace(/\.git$/i, "") === normIncoming,
    );
    const sanitizedGitUrl = item.gitUrl ? sanitizeRemoteUrl(item.gitUrl) : undefined;
    const cleaned: WikiRepoConfig = {
      repo: item.repo,
      ...(sanitizedGitUrl ? { gitUrl: sanitizedGitUrl } : {}),
      ...(item.branch ? { branch: item.branch } : {}),
      ...(item.localPath ? { localPath: toPosixPath(item.localPath) } : {}),
    };
    if (idx >= 0) {
      const prev = existing[idx]!;
      const prevSanitizedUrl = prev.gitUrl ? sanitizeRemoteUrl(prev.gitUrl) : undefined;
      existing[idx] = {
        ...prev,
        ...(prevSanitizedUrl ? { gitUrl: prevSanitizedUrl } : {}),
        ...cleaned,
      };
    } else {
      existing.push(cleaned);
    }
  }
  return {
    ...config,
    repositories: existing,
  };
}

export function splitCsvList(raw?: string | string[]): string[] {
  if (!raw) {
    return [];
  }
  const list = Array.isArray(raw) ? raw : [raw];
  return Array.from(
    new Set(
      list
        .flatMap((entry) => entry.split(/[,，]+/))
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}
