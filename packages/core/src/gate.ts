import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseSafeYaml } from "./frontmatter.js";
import {
  assertSafeGitRef,
  inspectGitFileAtRef,
  listGitTreeEntriesAtRef,
  readGitBlobsBatch,
  resolveGitCommit,
  runGit,
} from "./git-utils.js";
import { isPathStrictlyInsideRoot, loadWiki } from "./loader.js";
import { WikiConfigSchema } from "./schemas.js";
import type {
  ChangedWikiFile,
  EvaluateGovernanceGateOptions,
  GitChangeStatus,
  GovernanceGateResult,
  LoadedWiki,
  SceneDoc,
  TouchedSceneGateInfo,
  WikiConfig,
  WikiLoadParseError,
} from "./types.js";
import {
  detectSceneContentPlaceholders,
  isSafeContainedRelativePath,
  toPosixPath,
} from "./utils.js";
import { validateWiki } from "./validator.js";

function mapGitStatusCode(rawStatus: string): GitChangeStatus {
  const code = rawStatus.trim()[0]?.toUpperCase() ?? "M";
  switch (code) {
    case "A":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "modified";
  }
}

function parseNameStatusZOutput(stdout: string): ChangedWikiFile[] {
  const changedByPath = new Map<string, ChangedWikiFile>();
  const tokens = stdout.split("\0");
  let i = 0;

  while (i < tokens.length) {
    const rawCodeToken = tokens[i] ?? "";
    if (!rawCodeToken) {
      i += 1;
      continue;
    }
    const rawCode = rawCodeToken.trim().toUpperCase();
    const status = mapGitStatusCode(rawCode);

    if (rawCode.startsWith("R")) {
      const oldPath = toPosixPath(tokens[i + 1] ?? "");
      const nextPath = toPosixPath(tokens[i + 2] ?? "");
      i += 3;
      if (nextPath) {
        changedByPath.set(nextPath, {
          previousPath: oldPath,
          path: nextPath,
          status: "renamed",
        });
      }
      continue;
    }

    if (rawCode.startsWith("C")) {
      const oldPath = toPosixPath(tokens[i + 1] ?? "");
      const nextPath = toPosixPath(tokens[i + 2] ?? "");
      i += 3;
      if (nextPath) {
        changedByPath.set(nextPath, {
          previousPath: oldPath,
          path: nextPath,
          status: "added",
        });
      }
      continue;
    }

    const nextPath = toPosixPath(tokens[i + 1] ?? "");
    i += 2;
    if (nextPath) {
      changedByPath.set(nextPath, {
        path: nextPath,
        status,
      });
    }
  }

  return Array.from(changedByPath.values());
}

async function getWorkingTreeChanges(
  rootDir: string,
  baseCommit?: string,
): Promise<ChangedWikiFile[]> {
  const byPath = new Map<string, ChangedWikiFile>();

  if (baseCommit) {
    assertSafeGitRef(baseCommit, "baseCommit");
    const tracked = await runGit(
      [
        "diff",
        "--relative",
        "--name-status",
        "--find-renames",
        "-z",
        "--end-of-options",
        baseCommit,
      ],
      { cwd: rootDir },
    );
    for (const item of parseNameStatusZOutput(tracked.stdout)) {
      byPath.set(item.path, item);
    }
  } else {
    const staged = await runGit(["ls-files", "--cached", "--exclude-standard", "-z"], {
      cwd: rootDir,
    });
    for (const raw of staged.stdout.split("\0")) {
      if (!raw) {
        continue;
      }
      const p = toPosixPath(raw);
      byPath.set(p, { path: p, status: "added" });
    }
  }

  const untracked = await runGit(["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd: rootDir,
  });
  for (const raw of untracked.stdout.split("\0")) {
    if (!raw) {
      continue;
    }
    const p = toPosixPath(raw);
    if (!byPath.has(p)) {
      byPath.set(p, { path: p, status: "added" });
    }
  }

  return Array.from(byPath.values());
}

interface ResolvedGatePlan {
  rawChangedFiles: ChangedWikiFile[];
  /** Defined when auditing an immutable Git commit tree; `undefined` when auditing `WORKTREE` / local disk */
  snapshotCommitSha?: string;
}

async function resolveGatePlan(
  rootDir: string,
  baseRef: string,
  headRef: string,
  hasExplicitBaseRef: boolean,
  hasExplicitHeadRef: boolean,
  syntheticChangedFiles?: ChangedWikiFile[],
): Promise<ResolvedGatePlan> {
  assertSafeGitRef(baseRef, "baseRef");
  if (headRef.toUpperCase() !== "WORKTREE") {
    assertSafeGitRef(headRef, "headRef");
  }

  if (syntheticChangedFiles !== undefined) {
    if (hasExplicitHeadRef && headRef.toUpperCase() !== "WORKTREE") {
      const maybeHeadSha = await resolveGitCommit(rootDir, headRef);
      return {
        rawChangedFiles: syntheticChangedFiles,
        ...(maybeHeadSha ? { snapshotCommitSha: maybeHeadSha } : {}),
      };
    }
    return { rawChangedFiles: syntheticChangedFiles };
  }

  if (headRef.toUpperCase() === "WORKTREE") {
    const baseSha = await resolveGitCommit(rootDir, baseRef);
    if (!baseSha && hasExplicitBaseRef) {
      throw new Error(`Unable to resolve baseRef "${baseRef}" in Git repository "${rootDir}"`);
    }
    return {
      rawChangedFiles: await getWorkingTreeChanges(rootDir, baseSha),
    };
  }

  const headSha = await resolveGitCommit(rootDir, headRef);
  const baseSha = await resolveGitCommit(rootDir, baseRef);

  if (baseSha && headSha) {
    if (baseSha.toLowerCase() === headSha.toLowerCase()) {
      if (hasExplicitBaseRef && hasExplicitHeadRef) {
        return {
          rawChangedFiles: [],
          snapshotCommitSha: headSha,
        };
      }
      if (!hasExplicitHeadRef) {
        // Only baseRef was passed (e.g. `{ baseRef: "HEAD" }` without headRef): inspect working tree
        return {
          rawChangedFiles: await getWorkingTreeChanges(rootDir, baseSha),
        };
      }
    }

    const res = await runGit(
      [
        "diff",
        "--relative",
        "--name-status",
        "--find-renames",
        "-z",
        "--end-of-options",
        `${baseSha}..${headSha}`,
      ],
      { cwd: rootDir },
    );
    return {
      rawChangedFiles: parseNameStatusZOutput(res.stdout),
      snapshotCommitSha: headSha,
    };
  }

  // Graceful handling for single-commit repositories where default `HEAD~1` does not exist yet
  if (!baseSha && headSha && !hasExplicitBaseRef) {
    if (!hasExplicitHeadRef) {
      const dirtyChanges = await getWorkingTreeChanges(rootDir, headSha);
      if (dirtyChanges.length > 0) {
        return {
          rawChangedFiles: dirtyChanges,
        };
      }
    }

    const rootTreeRes = await runGit(
      [
        "diff-tree",
        "--root",
        "--relative",
        "--no-commit-id",
        "--name-status",
        "--find-renames",
        "-r",
        "-z",
        "--end-of-options",
        headSha,
      ],
      { cwd: rootDir },
    );
    return {
      rawChangedFiles: parseNameStatusZOutput(rootTreeRes.stdout),
      snapshotCommitSha: headSha,
    };
  }

  // Unborn repository with zero commits yet: inspect staged & untracked working tree files
  if (!headSha && !hasExplicitBaseRef && !hasExplicitHeadRef) {
    return {
      rawChangedFiles: await getWorkingTreeChanges(rootDir, undefined),
    };
  }

  throw new Error(
    `Unable to resolve Git revision range: baseRef="${baseRef}" (${baseSha ?? "unresolved"}), headRef="${headRef}" (${headSha ?? "unresolved"})`,
  );
}

async function getGitPrefix(resolvedRoot: string): Promise<string> {
  try {
    const prefixRes = await runGit(["rev-parse", "--show-prefix"], { cwd: resolvedRoot });
    return toPosixPath(prefixRes.stdout.trim()).replace(/^\/+|\/+$/g, "");
  } catch {
    return "";
  }
}

async function loadSnapshotWikiAtCommit(
  resolvedRoot: string,
  commitSha: string,
  tempSnapDir: string,
): Promise<LoadedWiki> {
  const prefix = await getGitPrefix(resolvedRoot);
  const treeSpec = prefix ? `${commitSha}:${prefix}` : commitSha;
  const entries = await listGitTreeEntriesAtRef(resolvedRoot, treeSpec);

  const blobOids = entries
    .filter(
      (e) =>
        e.type === "blob" && (e.mode === "100644" || e.mode === "100755" || e.mode === "120000"),
    )
    .map((e) => e.oid);
  const blobMap = await readGitBlobsBatch(resolvedRoot, blobOids);

  const symlinkErrors: WikiLoadParseError[] = [];
  const regularEntries = entries.filter((e) => e.mode === "100644" || e.mode === "100755");
  const symlinkEntries = entries.filter((e) => e.mode === "120000");

  for (const entry of regularEntries) {
    if (!isSafeContainedRelativePath(entry.path)) {
      continue;
    }
    const content = blobMap.get(entry.oid);
    if (!content) {
      continue;
    }
    const destPath = path.resolve(tempSnapDir, ...entry.path.split("/"));
    if (!isPathStrictlyInsideRoot(tempSnapDir, destPath)) {
      continue;
    }
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.writeFile(destPath, content);
  }

  for (const entry of symlinkEntries) {
    if (!isSafeContainedRelativePath(entry.path)) {
      continue;
    }
    const rawTargetBuf = blobMap.get(entry.oid);
    const linkTarget = rawTargetBuf ? rawTargetBuf.toString("utf8").trim() : "";
    const posixTarget = toPosixPath(linkTarget);
    const resolvedPosix = path.posix.normalize(
      path.posix.join(path.posix.dirname(entry.path), posixTarget),
    );
    const escapesRoot =
      !linkTarget ||
      posixTarget.startsWith("/") ||
      /^[a-zA-Z]:/.test(posixTarget) ||
      resolvedPosix === "." ||
      resolvedPosix === ".." ||
      resolvedPosix.startsWith("../");

    if (escapesRoot) {
      symlinkErrors.push({
        relativePath: entry.path,
        filePath: path.resolve(resolvedRoot, ...entry.path.split("/")),
        code: entry.path === "domains" ? "UNSAFE_DOMAINS_DIR" : "UNSAFE_SYMLINK_ESCAPE",
        message: `Git tree symlink "${entry.path}" -> "${linkTarget}" escapes wiki root`,
      });
      continue;
    }

    const destPath = path.resolve(tempSnapDir, ...entry.path.split("/"));
    const targetAbs = path.resolve(tempSnapDir, ...resolvedPosix.split("/"));
    if (
      !isPathStrictlyInsideRoot(tempSnapDir, destPath) ||
      !isPathStrictlyInsideRoot(tempSnapDir, targetAbs)
    ) {
      symlinkErrors.push({
        relativePath: entry.path,
        filePath: path.resolve(resolvedRoot, ...entry.path.split("/")),
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: `Git tree symlink "${entry.path}" escapes wiki root`,
      });
      continue;
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    try {
      await fs.symlink(targetAbs, destPath);
    } catch {
      // Fallback on Windows hosts without symlink privilege when internal target exists in snapshot
      try {
        await fs.cp(targetAbs, destPath, { recursive: true });
      } catch {
        // Ignore broken internal symlink (caught by loader if missing index.md)
      }
    }
  }

  const snapLoaded = await loadWiki(tempSnapDir, { strict: false });
  const fallbackWikiName = path.basename(resolvedRoot) || "wiki";
  const effectiveConfig =
    !snapLoaded.configExists && snapLoaded.config.name === path.basename(tempSnapDir)
      ? { ...snapLoaded.config, name: fallbackWikiName }
      : snapLoaded.config;

  return {
    ...snapLoaded,
    rootDir: resolvedRoot,
    config: effectiveConfig,
    parseErrors: [...symlinkErrors, ...snapLoaded.parseErrors],
  };
}

/**
 * Loads the authoritative governance configuration from `baseRef:wiki.config.yaml` when `baseRef`
 * resolves to a Git commit, preventing candidate PRs from lowering `autoMergeMinConfidence`
 * or relaxing governance rules for themselves.
 */
async function loadBaselineWikiConfig(
  resolvedRoot: string,
  baseRef: string,
  fallbackName: string,
): Promise<WikiConfig | undefined> {
  const baseSha = await resolveGitCommit(resolvedRoot, baseRef);
  if (!baseSha) {
    return undefined;
  }

  const prefix = await getGitPrefix(resolvedRoot);
  const configBlobPath = prefix ? `${prefix}/wiki.config.yaml` : "wiki.config.yaml";
  const blob = await inspectGitFileAtRef(resolvedRoot, baseSha, configBlobPath, true);
  if (!blob.exists || blob.content === undefined) {
    return WikiConfigSchema.parse({ name: fallbackName });
  }

  try {
    const parsedYaml = parseSafeYaml(blob.content) ?? {};
    const validated = WikiConfigSchema.safeParse(parsedYaml);
    if (validated.success) {
      return validated.data;
    }
    return WikiConfigSchema.parse({ name: fallbackName });
  } catch {
    return WikiConfigSchema.parse({ name: fallbackName });
  }
}

const GOVERNANCE_CONFIG_FILES = new Set([
  "wiki.config.yaml",
  "AGENTS.md",
  "MAINTENANCE.md",
  "CODEOWNERS",
]);

function isGovernanceOrWorkflowPath(posixPath: string): boolean {
  return (
    GOVERNANCE_CONFIG_FILES.has(posixPath) ||
    posixPath.startsWith(".github/") ||
    posixPath.startsWith(".agents/")
  );
}

function classifyChangedFile(
  wiki: LoadedWiki,
  file: ChangedWikiFile,
  authoritativeDomainsDir: string,
  authoritativeInfraDomains: ReadonlySet<string>,
): ChangedWikiFile {
  const domainsPrefix = `${toPosixPath(authoritativeDomainsDir).replace(/\/+$/, "")}/`;
  const normalizedPath = toPosixPath(file.path).replace(/^(?:\.\/|\/)+/, "");
  const normalizedPrev = file.previousPath
    ? toPosixPath(file.previousPath).replace(/^(?:\.\/|\/)+/, "")
    : undefined;

  const baseFile: ChangedWikiFile = {
    ...file,
    path: normalizedPath,
    ...(normalizedPrev ? { previousPath: normalizedPrev } : {}),
  };

  if (!normalizedPath.startsWith(domainsPrefix)) {
    return { ...baseFile, schema: "other" };
  }

  const rest = normalizedPath.slice(domainsPrefix.length);
  const segments = rest.split("/").filter(Boolean);

  // domains/<domainId>/index.md
  if (segments.length === 2 && segments[1] === "index.md") {
    return {
      ...baseFile,
      schema: "domain-index/v1",
      entityId: segments[0],
    };
  }

  // domains/<domainId>/<sceneId>/<file>.md
  if (segments.length === 3 && segments[2]?.endsWith(".md")) {
    const domainSegment = segments[0] ?? "";
    const sceneId = `${domainSegment}/${segments[1]}`;
    const loadedScene = wiki.scenes.get(sceneId);
    if (segments[2] === "index.md") {
      const schema = authoritativeInfraDomains.has(domainSegment)
        ? "infrastructure-index/v1"
        : (loadedScene?.frontmatter.schema ?? "scene-index/v1");
      return {
        ...baseFile,
        schema,
        entityId: sceneId,
      };
    }
    return {
      ...baseFile,
      schema: "detail",
      entityId: sceneId,
    };
  }

  return { ...baseFile, schema: "other" };
}

function detectUneditedDraftIssues(scene: SceneDoc): string[] {
  const findings: string[] = [];
  const placeholders = detectSceneContentPlaceholders(scene.content);
  for (const ph of placeholders) {
    findings.push(`unedited scaffold placeholder "${ph}"`);
  }
  for (const repoRef of scene.frontmatter.repositories) {
    if (/^0+$/.test(repoRef.commitId.trim())) {
      findings.push(
        `placeholder all-zero commitId "${repoRef.commitId}" for repository "${repoRef.repo}"`,
      );
    }
  }
  return findings;
}

/**
 * Evaluates tiered Git governance rules (`auto_merge` | `maintainer_review` | `blocked`)
 * across validation status and changed wiki files (`AGENTS.md` §4.4).
 */
export async function evaluateGovernanceGate(
  rootDir: string,
  options: EvaluateGovernanceGateOptions = {},
): Promise<GovernanceGateResult> {
  const resolvedRoot = path.resolve(rootDir);
  const hasExplicitBaseRef = options.baseRef !== undefined;
  const hasExplicitHeadRef = options.headRef !== undefined;
  const baseRef = options.baseRef ?? "HEAD~1";
  const headRef = options.headRef ?? "HEAD";
  assertSafeGitRef(baseRef, "baseRef");
  if (headRef.toUpperCase() !== "WORKTREE") {
    assertSafeGitRef(headRef, "headRef");
  }

  const plan = await resolveGatePlan(
    resolvedRoot,
    baseRef,
    headRef,
    hasExplicitBaseRef,
    hasExplicitHeadRef,
    options.changedFiles,
  );

  let tempSnapDir: string | undefined;
  try {
    let wiki: LoadedWiki;
    if (plan.snapshotCommitSha) {
      tempSnapDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-gate-head-"));
      wiki = await loadSnapshotWikiAtCommit(resolvedRoot, plan.snapshotCommitSha, tempSnapDir);
    } else {
      wiki = await loadWiki(resolvedRoot, { strict: false });
    }

    const baselineConfig = await loadBaselineWikiConfig(
      resolvedRoot,
      baseRef,
      path.basename(resolvedRoot) || "wiki",
    );
    const authoritativeConfig = baselineConfig ?? wiki.config;
    const authoritativeInfraDomains = new Set<string>([
      ...authoritativeConfig.infrastructureDomains,
      ...wiki.config.infrastructureDomains,
    ]);

    const validation = await validateWiki(wiki, {
      strict: options.strict ?? false,
      checkAnchors: options.checkAnchors ?? false,
      reposDir: options.reposDir,
      repoPaths: options.repoPaths,
      sourcesDir: options.sourcesDir,
      sourcePaths: options.sourcePaths,
    });

    const changedFiles = plan.rawChangedFiles.map((f) =>
      classifyChangedFile(wiki, f, authoritativeConfig.domainsDir, authoritativeInfraDomains),
    );

    const reasons: string[] = [];
    const touchedScenesMap = new Map<string, TouchedSceneGateInfo>();

    for (const file of changedFiles) {
      if (file.entityId && wiki.scenes.has(file.entityId)) {
        const scene = wiki.scenes.get(file.entityId)!;
        const effectiveSchema = authoritativeInfraDomains.has(scene.domainId)
          ? "infrastructure-index/v1"
          : scene.frontmatter.schema;
        touchedScenesMap.set(scene.id, {
          id: scene.id,
          schema: effectiveSchema,
          ...(scene.frontmatter.confidence !== undefined
            ? { confidence: scene.frontmatter.confidence }
            : {}),
          hasPendingConfirmations: scene.hasPendingConfirmations,
        });
      }
    }

    const sortedTouchedScenes = Array.from(touchedScenesMap.values()).sort((a, b) =>
      a.id.localeCompare(b.id),
    );

    const blockingIssues = validation.issues.filter(
      (iss) =>
        iss.severity === "error" ||
        (options.strict && iss.severity === "warning" && iss.code !== "PLACEHOLDER_CONTENT"),
    );

    if (blockingIssues.length > 0 || validation.errorCount > 0) {
      reasons.push(
        `Wiki validation failed with ${validation.errorCount} error(s) and ${validation.warningCount} warning(s)`,
      );
      for (const issue of blockingIssues.slice(0, 5)) {
        reasons.push(`[${issue.code}] ${issue.message}`);
      }
      return {
        decision: "blocked",
        baseRef,
        headRef,
        reasons,
        changedFiles,
        touchedScenes: sortedTouchedScenes,
        validation,
      };
    }

    if (changedFiles.length === 0) {
      return {
        decision: "auto_merge",
        baseRef,
        headRef,
        reasons: ["No wiki files changed between baseRef and headRef"],
        changedFiles,
        touchedScenes: sortedTouchedScenes,
        validation,
      };
    }

    const minConfidence = authoritativeConfig.governance?.autoMergeMinConfidence ?? 0.9;
    const requireZeroPending =
      authoritativeConfig.governance?.requireZeroPendingForAutoMerge ?? true;
    const protectedSchemas = new Set<string>([
      "domain-index/v1",
      "infrastructure-index/v1",
      ...(authoritativeConfig.governance?.protectedSchemas ?? []),
    ]);

    for (const file of changedFiles) {
      if (file.status === "deleted" || file.status === "renamed") {
        reasons.push(`File ${file.status} requires maintainer review: ${file.path}`);
      }

      if (file.schema === "domain-index/v1") {
        reasons.push(`Domain boundary change requires maintainer review: ${file.path}`);
      } else if (file.schema === "infrastructure-index/v1") {
        reasons.push(`Shared infrastructure index change requires maintainer review: ${file.path}`);
      } else if (file.schema === "scene-index/v1") {
        if (protectedSchemas.has("scene-index/v1")) {
          reasons.push(
            `Protected schema "scene-index/v1" requires maintainer review: ${file.path}`,
          );
        } else if (file.status === "added" || file.status === "modified") {
          const loadedScene = file.entityId ? wiki.scenes.get(file.entityId) : undefined;
          if (loadedScene?.frontmatter.schema !== "scene-index/v1") {
            reasons.push(
              `Changed scene index is not a verified scene-index/v1 document and requires maintainer review: ${file.path}`,
            );
          }
        }
      } else if (file.schema === "detail") {
        const parentScene = file.entityId ? wiki.scenes.get(file.entityId) : undefined;
        const parentDomain = file.entityId?.split("/")[0] ?? "";
        if (
          !parentScene ||
          parentScene.kind === "infrastructure" ||
          authoritativeInfraDomains.has(parentDomain)
        ) {
          reasons.push(
            `Shared infrastructure detail document change requires maintainer review: ${file.path}`,
          );
        } else {
          reasons.push(
            `Scene detail document change requires maintainer review (only scene-index/v1 qualifies for auto-merge): ${file.path}`,
          );
        }
      } else {
        if (isGovernanceOrWorkflowPath(file.path)) {
          reasons.push(
            `Governance/configuration file change requires maintainer review: ${file.path}`,
          );
        } else {
          reasons.push(`Repository-level file change requires maintainer review: ${file.path}`);
        }
      }
    }

    for (const sceneInfo of sortedTouchedScenes) {
      if (sceneInfo.schema === "infrastructure-index/v1") {
        continue;
      }
      const conf = sceneInfo.confidence ?? 0;
      if (conf < minConfidence) {
        reasons.push(
          `Scene "${sceneInfo.id}" confidence (${conf}) is below auto-merge threshold (${minConfidence})`,
        );
      }
      if (requireZeroPending && sceneInfo.hasPendingConfirmations) {
        reasons.push(
          `Scene "${sceneInfo.id}" contains unresolved Pending Confirmations (待确认项)`,
        );
      }
      const loadedScene = wiki.scenes.get(sceneInfo.id);
      if (loadedScene) {
        const draftIssues = detectUneditedDraftIssues(loadedScene);
        if (draftIssues.length > 0) {
          reasons.push(
            `Scene "${sceneInfo.id}" contains unverified draft placeholders (${draftIssues.join("; ")})`,
          );
        }
      }
    }

    // Explicit allowlist invariant: every changed file MUST be an added/modified scene-index/v1
    const allEligibleSceneIndexes = changedFiles.every(
      (f) =>
        (f.status === "added" || f.status === "modified") &&
        f.schema === "scene-index/v1" &&
        Boolean(f.entityId && wiki.scenes.get(f.entityId)?.frontmatter.schema === "scene-index/v1"),
    );
    if (!allEligibleSceneIndexes && reasons.length === 0) {
      reasons.push("Only added or modified scene-index/v1 files qualify for auto-merge");
    }

    if (reasons.length > 0) {
      return {
        decision: "maintainer_review",
        baseRef,
        headRef,
        reasons,
        changedFiles,
        touchedScenes: sortedTouchedScenes,
        validation,
      };
    }

    return {
      decision: "auto_merge",
      baseRef,
      headRef,
      reasons: [
        `All ${sortedTouchedScenes.length} touched scene(s) satisfy confidence >= ${minConfidence}, zero pending items, and clean validation`,
      ],
      changedFiles,
      touchedScenes: sortedTouchedScenes,
      validation,
    };
  } finally {
    if (tempSnapDir) {
      await fs.rm(tempSnapDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
