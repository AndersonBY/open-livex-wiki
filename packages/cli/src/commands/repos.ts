import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import {
  type DiffImpactResult,
  loadWiki,
  sanitizeGitRemoteUrl,
  toPosixPath,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeJson, writeLine } from "../io.js";
import { assertTargetWithinRoot, resolveCliWikiAndRepos } from "../repo-utils.js";

const execFileAsync = promisify(execFile);

export interface DeclaredWikiRepository {
  repo: string;
  gitUrl?: string;
  branch?: string;
  localPath?: string;
  sources: string[];
}

export interface ReposListResult {
  ok: true;
  wikiDir: string;
  domainsDir: string;
  parseErrorCount: number;
  repositories: DeclaredWikiRepository[];
}

export interface SyncedRepoItem {
  repo: string;
  gitUrl?: string;
  branch?: string;
  targetDir?: string;
  status: "cloned" | "fetched" | "skipped";
  reason?: string;
}

export interface ReposSyncResult {
  ok: true;
  wikiDir: string;
  reposDir: string;
  parseErrorCount: number;
  totalDeclared: number;
  clonedCount: number;
  fetchedCount: number;
  skippedCount: number;
  repositories: SyncedRepoItem[];
}

function normalizeRepoKey(raw: string): string {
  return toPosixPath(raw.trim()).replace(/\.git$/i, "");
}

/**
 * Enumerates all repositories declared across `wiki.config.yaml` and `<domainsDir>/**\/index.md`
 * using `@open-livex-wiki/core`'s authoritative YAML/Markdown loader (respecting custom `domainsDir`
 * and flow-style YAML).
 */
export async function listDeclaredWikiRepositories(wikiDir: string): Promise<ReposListResult> {
  const resolvedWikiDir = path.resolve(wikiDir);
  const wiki = await loadWiki(resolvedWikiDir, { strict: false });
  const byKey = new Map<string, DeclaredWikiRepository>();

  for (const cfgRepo of wiki.config.repositories ?? []) {
    const cleanRepo = normalizeRepoKey(cfgRepo.repo);
    const key = cleanRepo.toLowerCase();
    const safeUrl = cfgRepo.gitUrl ? sanitizeGitRemoteUrl(cfgRepo.gitUrl) : undefined;
    byKey.set(key, {
      repo: cleanRepo,
      ...(safeUrl ? { gitUrl: safeUrl } : {}),
      ...(cfgRepo.branch ? { branch: cfgRepo.branch } : {}),
      ...(cfgRepo.localPath ? { localPath: toPosixPath(cfgRepo.localPath) } : {}),
      sources: ["wiki.config.yaml"],
    });
  }

  const sortedScenes = Array.from(wiki.scenes.values()).sort((a, b) => a.id.localeCompare(b.id));
  for (const scene of sortedScenes) {
    for (const repoRef of scene.frontmatter.repositories) {
      const cleanRepo = normalizeRepoKey(repoRef.repo);
      const key = cleanRepo.toLowerCase();
      const safeUrl = repoRef.gitUrl ? sanitizeGitRemoteUrl(repoRef.gitUrl) : undefined;
      const existing = byKey.get(key);
      if (existing) {
        if (!existing.gitUrl && safeUrl) {
          existing.gitUrl = safeUrl;
        }
        if (!existing.branch && repoRef.branch) {
          existing.branch = repoRef.branch;
        }
        if (!existing.sources.includes(scene.id)) {
          existing.sources.push(scene.id);
        }
      } else {
        byKey.set(key, {
          repo: cleanRepo,
          ...(safeUrl ? { gitUrl: safeUrl } : {}),
          ...(repoRef.branch ? { branch: repoRef.branch } : {}),
          sources: [scene.id],
        });
      }
    }
  }

  const repositories = Array.from(byKey.values()).sort((a, b) => a.repo.localeCompare(b.repo));
  return {
    ok: true,
    wikiDir: toPosixPath(resolvedWikiDir),
    domainsDir: wiki.config.domainsDir,
    parseErrorCount: wiki.parseErrors.length,
    repositories,
  };
}

export function validateSyncGitUrl(
  rawUrl: string | undefined,
): { ok: true; url: string; parsed: URL | null } | { ok: false; reason: string } {
  if (!rawUrl || typeof rawUrl !== "string") {
    return { ok: false, reason: "empty gitUrl" };
  }
  const url = rawUrl.trim();
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional ASCII control-char rejection for Git argument safety
  if (!url || url.startsWith("-") || /[\s\x00-\x1f\x7f]/.test(url)) {
    return { ok: false, reason: "unsafe leading dash or control/whitespace character" };
  }
  if (/^[a-zA-Z0-9+.-]+::/.test(url) || /^file:/i.test(url)) {
    return { ok: false, reason: "disallowed Git transport protocol" };
  }
  if (/^https:\/\//i.test(url) || /^ssh:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "ssh:") {
        return { ok: false, reason: `disallowed URL protocol ${parsed.protocol}` };
      }
      if (!parsed.hostname || parsed.hostname.startsWith("-")) {
        return { ok: false, reason: "invalid hostname" };
      }
      if (parsed.username || parsed.password) {
        return { ok: false, reason: "embedded URL credentials are not permitted" };
      }
      return { ok: true, url: parsed.toString(), parsed };
    } catch {
      return { ok: false, reason: "malformed URL" };
    }
  }

  const scpMatch = /^([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+):([a-zA-Z0-9._/-]+)$/.exec(url);
  if (scpMatch) {
    const [, user, host, repoPath] = scpMatch;
    if (
      user &&
      host &&
      repoPath &&
      !user.startsWith("-") &&
      !host.startsWith("-") &&
      !repoPath.startsWith("-") &&
      !repoPath.split("/").includes("..")
    ) {
      return { ok: true, url, parsed: null };
    }
  }

  return { ok: false, reason: "only https://, ssh://, or git@host:path URLs are allowed" };
}

export function isSafeGitBranchName(branch?: string): boolean {
  if (branch === undefined || branch === null || branch === "") {
    return true;
  }
  if (branch.startsWith("-") || branch.endsWith("/") || branch.endsWith(".lock")) {
    return false;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional Git ref validation
  if (/[\s\x00-\x1f\x7f~^:?*[\\]/.test(branch) || branch.includes("..") || branch.includes("@{")) {
    return false;
  }
  return true;
}

export interface SyncWikiRepositoriesOptions {
  wikiDir: string;
  reposDir: string;
  token?: string;
  allowedHosts?: string;
  githubServerUrl?: string;
}

export async function syncWikiRepositories(
  options: SyncWikiRepositoriesOptions,
): Promise<ReposSyncResult> {
  const resolvedWikiDir = path.resolve(options.wikiDir);
  const resolvedReposDir = path.resolve(options.reposDir);
  const token = (options.token ?? process.env.SOURCE_REPO_TOKEN ?? "").trim();

  const defaultServerHost = (() => {
    try {
      return new URL(
        options.githubServerUrl || process.env.GITHUB_SERVER_URL || "https://github.com",
      ).hostname.toLowerCase();
    } catch {
      return "github.com";
    }
  })();

  const allowedHostsRaw =
    options.allowedHosts ??
    process.env.SOURCE_REPO_ALLOWED_HOSTS ??
    `${defaultServerHost},github.com`;
  const allowedHosts = new Set(
    allowedHostsRaw
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );

  const listed = await listDeclaredWikiRepositories(resolvedWikiDir);
  await fs.mkdir(resolvedReposDir, { recursive: true });

  const baseChildEnv: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete baseChildEnv.SOURCE_REPO_TOKEN;
  for (const envKey of Object.keys(baseChildEnv)) {
    if (
      envKey === "GIT_CONFIG_COUNT" ||
      envKey.startsWith("GIT_CONFIG_KEY_") ||
      envKey.startsWith("GIT_CONFIG_VALUE_")
    ) {
      delete baseChildEnv[envKey];
    }
  }

  let clonedCount = 0;
  let fetchedCount = 0;
  let skippedCount = 0;
  const results: SyncedRepoItem[] = [];

  for (const entry of listed.repositories) {
    const urlCheck = validateSyncGitUrl(entry.gitUrl);
    if (!urlCheck.ok) {
      skippedCount += 1;
      results.push({
        repo: entry.repo,
        gitUrl: entry.gitUrl,
        branch: entry.branch,
        status: "skipped",
        reason: `rejected gitUrl (${urlCheck.reason})`,
      });
      continue;
    }

    if (!isSafeGitBranchName(entry.branch)) {
      skippedCount += 1;
      results.push({
        repo: entry.repo,
        gitUrl: entry.gitUrl,
        branch: entry.branch,
        status: "skipped",
        reason: "rejected unsafe branch name",
      });
      continue;
    }

    const safeSegments = entry.repo
      .split("/")
      .filter((s) => s.length > 0 && s !== "." && s !== ".." && !s.startsWith("-"));
    if (
      safeSegments.length === 0 ||
      safeSegments.length !== entry.repo.split("/").filter(Boolean).length
    ) {
      skippedCount += 1;
      results.push({
        repo: entry.repo,
        gitUrl: entry.gitUrl,
        branch: entry.branch,
        status: "skipped",
        reason: "invalid repository path segments",
      });
      continue;
    }

    const targetDir = path.resolve(resolvedReposDir, ...safeSegments);
    try {
      assertTargetWithinRoot(resolvedReposDir, targetDir);
    } catch (err) {
      skippedCount += 1;
      results.push({
        repo: entry.repo,
        gitUrl: entry.gitUrl,
        branch: entry.branch,
        status: "skipped",
        reason: err instanceof Error ? err.message : "target escapes reposDir",
      });
      continue;
    }

    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    assertTargetWithinRoot(resolvedReposDir, targetDir);

    const gitPrefixArgs = ["-c", "protocol.file.allow=never", "-c", "protocol.ext.allow=never"];
    const callEnv: NodeJS.ProcessEnv = { ...baseChildEnv };
    if (
      token &&
      urlCheck.parsed &&
      urlCheck.parsed.protocol === "https:" &&
      allowedHosts.has(urlCheck.parsed.hostname.toLowerCase())
    ) {
      const basic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
      callEnv.GIT_CONFIG_COUNT = "1";
      callEnv.GIT_CONFIG_KEY_0 = `http.${urlCheck.parsed.origin}/.extraheader`;
      callEnv.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
    }

    const hasExistingGitDir = await fs
      .stat(path.join(targetDir, ".git"))
      .then(() => true)
      .catch(() => false);

    try {
      if (hasExistingGitDir) {
        await execFileAsync(
          "git",
          [...gitPrefixArgs, "-C", targetDir, "fetch", "--prune", "--", "origin"],
          { env: callEnv, windowsHide: true },
        );
        fetchedCount += 1;
        results.push({
          repo: entry.repo,
          gitUrl: urlCheck.url,
          branch: entry.branch,
          targetDir: toPosixPath(targetDir),
          status: "fetched",
        });
      } else {
        const cloneArgs = [
          ...gitPrefixArgs,
          "clone",
          "--no-tags",
          ...(entry.branch ? ["--branch", entry.branch] : []),
          "--",
          urlCheck.url,
          targetDir,
        ];
        await execFileAsync("git", cloneArgs, { env: callEnv, windowsHide: true });
        clonedCount += 1;
        results.push({
          repo: entry.repo,
          gitUrl: urlCheck.url,
          branch: entry.branch,
          targetDir: toPosixPath(targetDir),
          status: "cloned",
        });
      }
    } catch {
      skippedCount += 1;
      results.push({
        repo: entry.repo,
        gitUrl: urlCheck.url,
        branch: entry.branch,
        targetDir: toPosixPath(targetDir),
        status: "skipped",
        reason: "clone or fetch failed (check SOURCE_REPO_TOKEN / gitUrl reachability)",
      });
    }
  }

  return {
    ok: true,
    wikiDir: toPosixPath(resolvedWikiDir),
    reposDir: toPosixPath(resolvedReposDir),
    parseErrorCount: listed.parseErrorCount,
    totalDeclared: listed.repositories.length,
    clonedCount,
    fetchedCount,
    skippedCount,
    repositories: results,
  };
}

export interface DailySyncIssueReport {
  needsIssue: boolean;
  title: string;
  body: string;
  directCount: number;
  dependentCount: number;
  brokenAnchorCount: number;
  unreachableRepoCount: number;
  parseErrorCount: number;
}

/**
 * Formats a deterministic `[Wiki Sync]` GitHub issue title and Markdown body from
 * `@open-livex-wiki/core`'s `DiffImpactResult` (properly reading `b.anchor.repo`,
 * `b.anchor.file`, `b.anchor.symbol`, and `parseErrorCount` / `hasIncompleteWiki`).
 */
export function formatDailySyncIssueReport(result: DiffImpactResult): DailySyncIssueReport {
  const s = result.summary;
  const directCount = s?.directImpactedCount ?? 0;
  const dependentCount = s?.dependentImpactedCount ?? 0;
  const brokenAnchorCount = s?.brokenAnchorCount ?? result.brokenAnchors?.length ?? 0;
  const unreachableRepoCount = s?.unreachableRepoCount ?? 0;
  const parseErrorCount = result.parseErrorCount ?? 0;
  const hasIncompleteWiki = Boolean(result.hasIncompleteWiki) || parseErrorCount > 0;

  const needsIssue =
    directCount > 0 || brokenAnchorCount > 0 || unreachableRepoCount > 0 || hasIncompleteWiki;

  const lines: string[] = [
    "### Daily Diff-Impact Sync Report",
    "",
    `- **Direct Impacted Scenes**: ${directCount}`,
    `- **1-Hop Dependent Scenes**: ${dependentCount}`,
    `- **Broken Code Anchors**: ${brokenAnchorCount}`,
    `- **Unreachable Repositories**: ${unreachableRepoCount}`,
    ...(hasIncompleteWiki ? [`- **Wiki Parse Errors**: ${parseErrorCount}`] : []),
    "",
  ];

  if (hasIncompleteWiki) {
    lines.push("#### Incomplete Wiki Warning");
    lines.push(
      `- Wiki loaded with ${parseErrorCount} parse error(s) or missing \`wiki.config.yaml\`; run \`olw validate --strict\` to repair broken Markdown files.`,
    );
    lines.push("");
  }

  if (Array.isArray(result.impactedScenes) && result.impactedScenes.length > 0) {
    lines.push("#### Impacted Scenes");
    for (const item of result.impactedScenes) {
      lines.push(
        `- **\`${item.sceneId}\`** (\`${item.impactType}\`): ${(item.reasons ?? []).join("; ")}`,
      );
    }
    lines.push("");
  }

  if (Array.isArray(result.brokenAnchors) && result.brokenAnchors.length > 0) {
    lines.push("#### Broken Code Anchors");
    for (const b of result.brokenAnchors) {
      const owner = b.anchor.repo ?? b.anchor.source ?? "anchor";
      const file = b.anchor.file;
      const symbol = b.anchor.symbol;
      const msgSuffix = b.message ? ` — ${b.message}` : "";
      lines.push(
        `- \`${b.sceneId}\` -> \`${owner}:${file}${symbol ? `#${symbol}` : ""}\` (\`${b.reason}\`)${msgSuffix}`,
      );
    }
    lines.push("");
  }

  const unreachableRepos = (result.repoStatuses ?? []).filter((x) => !x.reachable);
  if (unreachableRepos.length > 0) {
    lines.push("#### Unreachable Repositories (Verify `SOURCE_REPO_TOKEN` or `gitUrl`)");
    for (const u of unreachableRepos) {
      lines.push(
        `- \`${u.repo}\` (\`${sanitizeGitRemoteUrl(u.gitUrl)}\`): ${u.error ?? "unreachable"}`,
      );
    }
    lines.push("");
  }

  lines.push("#### Next Step");
  lines.push(
    "Run the `wiki-incremental-update` skill against fresh source checkouts to re-verify impacted chains and open a gated PR.",
  );

  const titleParts = [
    `${directCount} direct`,
    `${brokenAnchorCount} broken anchors`,
    `${unreachableRepoCount} unreachable repos`,
    ...(hasIncompleteWiki ? [`${parseErrorCount} parse errors`] : []),
  ];

  return {
    needsIssue,
    title: `[Wiki Sync] ${titleParts.join(", ")}`,
    body: `${lines.join("\n")}\n`,
    directCount,
    dependentCount,
    brokenAnchorCount,
    unreachableRepoCount,
    parseErrorCount,
  };
}

export async function runReposListCommand(
  options: { wiki?: string; json?: boolean },
  ctx: CliContext,
): Promise<void> {
  const { wikiDir } = await resolveCliWikiAndRepos({ wiki: options.wiki });
  const result = await listDeclaredWikiRepositories(wikiDir);

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  writeLine(
    ctx.io,
    `${pc.bold("Declared Wiki Repositories")} ${pc.dim(`(count=${result.repositories.length}, domainsDir=${result.domainsDir})`)}`,
  );
  for (const r of result.repositories) {
    writeLine(
      ctx.io,
      `  - ${pc.bold(r.repo)} ${pc.dim(`(${r.gitUrl ?? "no gitUrl"}${r.branch ? `@${r.branch}` : ""})`)}`,
    );
  }
}

export async function runReposSyncCommand(
  options: { wiki?: string; reposDir?: string; json?: boolean },
  ctx: CliContext,
): Promise<void> {
  const { wikiDir, reposDir } = await resolveCliWikiAndRepos({
    wiki: options.wiki,
    reposDir: options.reposDir,
  });
  const effectiveReposDir = path.resolve(reposDir ?? ".repos");
  const result = await syncWikiRepositories({
    wikiDir,
    reposDir: effectiveReposDir,
  });

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  writeLine(
    ctx.io,
    `${pc.bold("Repository Sync:")} cloned=${result.clonedCount}, fetched=${result.fetchedCount}, skipped=${result.skippedCount} ${pc.dim(`(${result.reposDir})`)}`,
  );
  for (const r of result.repositories) {
    const badge =
      r.status === "cloned"
        ? pc.green("[CLONED]")
        : r.status === "fetched"
          ? pc.cyan("[FETCHED]")
          : pc.yellow("[SKIPPED]");
    writeLine(ctx.io, `  ${badge} ${r.repo}${r.reason ? ` — ${r.reason}` : ""}`);
  }
}
