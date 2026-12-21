import { mapWithConcurrency } from "./utils/concurrency.js";
import { compareSymbol } from "./symbol-impact.js";
import {
  type SymbolEvidence,
  canonicalSymbol,
  createSymbolInspector,
  symbolProblem,
  supportsSymbolAnalysis,
} from "./validator/code-symbols.js";
import fs from "node:fs/promises";
import {
  changedGitFiles,
  inspectGitFilesAtRefBatch,
  isGitRepoRoot,
  isSafeGitRef,
  resolveGitCommit,
  runGit,
} from "./git-utils.js";
import { loadWiki } from "./loader.js";
import type {
  Anchor,
  SymbolImpact,
  AnalyzeDiffImpactOptions,
  BrokenAnchor,
  DiffImpactResult,
  ImpactedScene,
  LoadedWiki,
  RepoDiffStatus,
} from "./types.js";
import { refsForAnchor, sceneChangedFiles } from "./scene-drift.js";
import { toPosixPath } from "./utils.js";
import {
  resolveLocalRepoDir,
  resolveLocalSourceDir,
  verifyCorpusSourceRefOnDisk,
  verifySourceAnchorOnDisk,
} from "./validator.js";

function getDirectDependents(wiki: LoadedWiki, sceneId: string): string[] {
  const incoming = wiki.reverseDependencies.get(sceneId);
  if (!incoming || incoming.length === 0) {
    return [];
  }
  return incoming.filter((id) => id !== sceneId && wiki.scenes.has(id));
}

async function detectRemoteTrackingDrift(
  localPath: string,
  headCommitId: string,
  targetRef: string,
  preferredBranch?: string,
): Promise<{ remoteHeadCommitId: string; behindRemote: true } | undefined> {
  const [upstreamSha, symBranch, remoteRefsRaw] = await Promise.all([
    targetRef === "HEAD" ? resolveGitCommit(localPath, "@{u}") : Promise.resolve(undefined),
    runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: localPath })
      .then((res) => res.stdout.trim() || undefined)
      .catch(() => undefined),
    runGit(["for-each-ref", "--format=%(refname) %(objectname)", "refs/remotes/origin"], {
      cwd: localPath,
    })
      .then((res) => res.stdout)
      .catch(() => ""),
  ]);

  const remoteRefMap = new Map<string, string>();
  for (const line of remoteRefsRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.indexOf(" ");
    if (spaceIdx <= 0) continue;
    const refName = trimmed.slice(0, spaceIdx);
    const sha = trimmed.slice(spaceIdx + 1).trim();
    if (refName && sha) {
      remoteRefMap.set(refName, sha);
    }
  }

  const candidateShas: string[] = [];
  if (upstreamSha) {
    candidateShas.push(upstreamSha);
  }
  const refLookupOrder: string[] = [];
  if (preferredBranch && isSafeGitRef(preferredBranch)) {
    refLookupOrder.push(`refs/remotes/origin/${preferredBranch}`);
  }
  if (symBranch && isSafeGitRef(symBranch)) {
    refLookupOrder.push(`refs/remotes/origin/${symBranch}`);
  }
  refLookupOrder.push(
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/main",
    "refs/remotes/origin/master",
  );
  for (const ref of new Set(refLookupOrder)) {
    const sha = remoteRefMap.get(ref);
    if (sha) {
      candidateShas.push(sha);
    }
  }

  for (const remoteSha of candidateShas) {
    if (remoteSha.toLowerCase() === headCommitId.toLowerCase()) {
      return undefined;
    }
    try {
      await runGit(["merge-base", "--is-ancestor", "--end-of-options", headCommitId, remoteSha], {
        cwd: localPath,
      });
      return {
        remoteHeadCommitId: remoteSha,
        behindRemote: true,
      };
    } catch {
      return undefined;
    }
  }

  return undefined;
}

async function inspectRepoDiff(
  repo: string,
  gitUrl: string,
  localPath: string | undefined,
  pinnedCommitId: string,
  targetRef: string,
  resolveTarget: (dir: string) => Promise<string | undefined>,
  preferredBranch?: string,
): Promise<RepoDiffStatus> {
  if (!localPath) {
    return {
      repo,
      gitUrl,
      pinnedCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: `No local checkout path configured for repository "${repo}"`,
    };
  }

  try {
    await fs.access(localPath);
  } catch {
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: `Local repository path does not exist: ${localPath}`,
    };
  }

  if (!isGitRepoRoot(localPath)) {
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: `Directory is not a valid Git repository (working tree or bare): ${localPath}`,
    };
  }

  if (!isSafeGitRef(targetRef)) {
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: `Unsafe or malformed targetRef "${targetRef}"`,
    };
  }

  const [headCommitId, pinnedFull] = await Promise.all([
    resolveTarget(localPath),
    resolveGitCommit(localPath, pinnedCommitId),
  ]);
  if (!headCommitId) {
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: `Target ref "${targetRef}" could not be resolved in repository "${repo}"`,
    };
  }

  if (!pinnedFull) {
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      headCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: `Pinned commit "${pinnedCommitId}" does not exist in repository "${repo}"`,
    };
  }

  if (headCommitId.toLowerCase() === pinnedFull.toLowerCase()) {
    const remoteDrift = await detectRemoteTrackingDrift(
      localPath,
      headCommitId,
      targetRef,
      preferredBranch,
    );
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      headCommitId,
      resolvedPinnedCommitId: pinnedFull,
      ...(remoteDrift ?? {}),
      reachable: true,
      upToDate: true,
      changedFiles: [],
      commitCount: 0,
    };
  }

  try {
    const [remoteDrift, changedFiles, forwardCountRes] = await Promise.all([
      detectRemoteTrackingDrift(localPath, headCommitId, targetRef, preferredBranch),
      changedGitFiles(localPath, pinnedFull, headCommitId),
      runGit(["rev-list", "--count", "--end-of-options", `${pinnedFull}..${headCommitId}`], {
        cwd: localPath,
      }),
    ]);
    let commitCount = Number.parseInt(forwardCountRes.stdout.trim(), 10) || 0;
    if (commitCount === 0) {
      const symmetricCountRes = await runGit(
        ["rev-list", "--count", "--end-of-options", `${pinnedFull}...${headCommitId}`],
        { cwd: localPath },
      );
      commitCount = Number.parseInt(symmetricCountRes.stdout.trim(), 10) || 0;
    }

    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      headCommitId,
      resolvedPinnedCommitId: pinnedFull,
      ...(remoteDrift ?? {}),
      reachable: true,
      upToDate: changedFiles.length === 0 && commitCount === 0,
      changedFiles,
      commitCount,
    };
  } catch (err) {
    return {
      repo,
      gitUrl,
      localPath,
      pinnedCommitId,
      headCommitId,
      reachable: false,
      upToDate: false,
      changedFiles: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Compares pinned `commitId` values in scene frontmatter against `targetRef` (default `HEAD`)
 * in local working-tree or bare repository checkouts, mapping file diffs and broken anchors
 * to impacted scenes and 1-hop downstream dependents.
 */
export async function analyzeDiffImpact(
  rootDirOrWiki: string | LoadedWiki,
  options: AnalyzeDiffImpactOptions = {},
): Promise<DiffImpactResult> {
  const wiki =
    typeof rootDirOrWiki === "string"
      ? await loadWiki(rootDirOrWiki, { strict: false })
      : rootDirOrWiki;
  const targetRef = options.targetRef ?? "HEAD";
  const includeDependents = options.includeDependents ?? true;

  const sortedScenes = Array.from(wiki.scenes.values()).sort((a, b) => a.id.localeCompare(b.id));

  const statusCache = new Map<string, RepoDiffStatus>();
  const uniqueRepoJobs: Array<{
    cacheKey: string;
    repo: string;
    gitUrl: string;
    localDir: string | undefined;
    commitId: string;
    branch?: string;
  }> = [];
  const seenRepoJobs = new Set<string>();
  for (const scene of sortedScenes) {
    for (const repoRef of scene.frontmatter.repositories) {
      const cacheKey = `${repoRef.repo}@${repoRef.commitId.toLowerCase()}`;
      if (seenRepoJobs.has(cacheKey)) continue;
      seenRepoJobs.add(cacheKey);
      const localDir = resolveLocalRepoDir(wiki, repoRef.repo, {
        ...options,
        gitUrl: repoRef.gitUrl,
      });
      const configuredBranch = wiki.config.repositories?.find(
        (r) =>
          toPosixPath(r.repo.trim())
            .replace(/\.git$/i, "")
            .toLowerCase() ===
          toPosixPath(repoRef.repo.trim())
            .replace(/\.git$/i, "")
            .toLowerCase(),
      )?.branch;
      uniqueRepoJobs.push({
        cacheKey,
        repo: repoRef.repo,
        gitUrl: repoRef.gitUrl,
        localDir,
        commitId: repoRef.commitId,
        branch: repoRef.branch ?? configuredBranch,
      });
    }
  }

  const targets = new Map<string, Promise<string | undefined>>();
  function resolveTarget(dir: string) {
    const target = targets.get(dir) ?? resolveGitCommit(dir, targetRef);
    targets.set(dir, target);
    return target;
  }

  const repoResults = await mapWithConcurrency(uniqueRepoJobs, 4, async (job) => ({
    cacheKey: job.cacheKey,
    status: await inspectRepoDiff(
      job.repo,
      job.gitUrl,
      job.localDir,
      job.commitId,
      targetRef,
      resolveTarget,
      job.branch,
    ),
  }));
  for (const { cacheKey, status } of repoResults) {
    statusCache.set(cacheKey, status);
  }

  const anchorRepoReachabilityCache = new Map<
    string,
    { reachable: true; localDir: string; targetSha: string } | { reachable: false; message: string }
  >();
  // Pre-seed anchor repo cache from already-resolved repo statuses to avoid redundant `git rev-parse`
  for (const status of statusCache.values()) {
    if (status.reachable && status.localPath && status.headCommitId) {
      anchorRepoReachabilityCache.set(status.repo, {
        reachable: true,
        localDir: status.localPath,
        targetSha: status.headCommitId,
      });
    }
  }

  async function resolveAnchorRepo(
    repoName: string,
  ): Promise<
    { reachable: true; localDir: string; targetSha: string } | { reachable: false; message: string }
  > {
    const cached = anchorRepoReachabilityCache.get(repoName);
    if (cached) {
      return cached;
    }

    const localDir = resolveLocalRepoDir(wiki, repoName, options);
    if (!localDir) {
      const res = {
        reachable: false as const,
        message: `Anchor repository "${repoName}" has no local checkout path configured`,
      };
      anchorRepoReachabilityCache.set(repoName, res);
      return res;
    }

    try {
      await fs.access(localDir);
    } catch {
      const res = {
        reachable: false as const,
        message: `Anchor repository path "${localDir}" does not exist`,
      };
      anchorRepoReachabilityCache.set(repoName, res);
      return res;
    }

    if (!isGitRepoRoot(localDir)) {
      const res = {
        reachable: false as const,
        message: `Anchor repository path "${localDir}" is not a valid Git repository`,
      };
      anchorRepoReachabilityCache.set(repoName, res);
      return res;
    }

    const targetSha = await resolveTarget(localDir);
    if (!targetSha) {
      const res = {
        reachable: false as const,
        message: `Target ref "${targetRef}" could not be resolved in anchor repository "${repoName}"`,
      };
      anchorRepoReachabilityCache.set(repoName, res);
      return res;
    }

    const res = { reachable: true as const, localDir, targetSha };
    anchorRepoReachabilityCache.set(repoName, res);
    return res;
  }

  // Deduplicate and pre-fetch all unique git anchor blobs in parallel so multi-symbol files spawn git once
  const uniqueAnchorRepos = new Set<string>();
  for (const scene of sortedScenes) {
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (anchor.repo) uniqueAnchorRepos.add(anchor.repo);
    }
  }
  await mapWithConcurrency([...uniqueAnchorRepos], 4, resolveAnchorRepo);

  const groups = new Map<string, { dir: string; sha: string; files: Map<string, boolean> }>();
  const baselines = new Map<Anchor, Map<string, string>>();
  const changed = new Map(
    [...statusCache].map(([key, status]) => [key, new Set(status.changedFiles)]),
  );
  const queueBlob = (dir: string, sha: string, file: string, readContent: boolean) => {
    const key = `${dir}\0${sha}`;
    const group = groups.get(key) ?? { dir, sha, files: new Map<string, boolean>() };
    group.files.set(file, readContent || group.files.get(file) === true);
    groups.set(key, group);
    return `${key}\0${file}`;
  };
  for (const scene of sortedScenes) {
    for (const anchor of scene.frontmatter.anchors ?? []) {
      if (!anchor.repo) continue;
      const check = anchorRepoReachabilityCache.get(anchor.repo);
      if (!check?.reachable) continue;
      const file = toPosixPath(anchor.file).replace(/^(?:\.\/|\/)+/, "");
      queueBlob(check.localDir, check.targetSha, file, Boolean(anchor.symbol));
      if (!anchor.symbol || !supportsSymbolAnalysis(file)) continue;
      for (const ref of refsForAnchor(scene, anchor.repo, file)) {
        const key = `${ref.repo}@${ref.commitId.toLowerCase()}`;
        const status = statusCache.get(key);
        if (!status?.resolvedPinnedCommitId || !status.localPath || !changed.get(key)?.has(file))
          continue;
        const versions = baselines.get(anchor) ?? new Map<string, string>();
        const sha = status.resolvedPinnedCommitId;
        versions.set(sha, queueBlob(status.localPath, sha, file, true));
        baselines.set(anchor, versions);
      }
    }
  }
  const blobs = new Map<string, { exists: boolean; content?: string }>();
  await mapWithConcurrency([...groups.values()], 4, async ({ dir, sha, files }) => {
    const batch = await inspectGitFilesAtRefBatch(
      dir,
      sha,
      Array.from(files, ([file, readContent]) => ({ file, readContent })),
    );
    for (const [file, blob] of batch) blobs.set(`${dir}\0${sha}\0${file}`, blob);
  });
  function getBlob(key: string) {
    const blob = blobs.get(key);
    if (!blob) throw new Error("Missing Git batch response for an anchor");
    return blob;
  }
  const inspectBaseline = createSymbolInspector();
  const inspectSymbol = createSymbolInspector();
  const impactedMap = new Map<string, ImpactedScene>();
  const allBrokenAnchors: BrokenAnchor[] = [];
  const sha256Cache = new Map<string, string>();

  for (const scene of sortedScenes) {
    const reasons: string[] = [];
    const matchedRepos = new Set<string>();
    const matchedFiles = new Set<string>();
    const sceneBrokenAnchors: BrokenAnchor[] = [];
    const symbolImpacts: SymbolImpact[] = [];
    const reportedSymbols = new Set<string>();
    let hasDirectDiff = false;
    let hasUnreachable = false;

    for (const repoRef of scene.frontmatter.repositories) {
      const cacheKey = `${repoRef.repo}@${repoRef.commitId.toLowerCase()}`;
      const status = statusCache.get(cacheKey)!;

      if (!status.reachable) {
        hasUnreachable = true;
        matchedRepos.add(repoRef.repo);
        reasons.push(
          `Repository "${repoRef.repo}" is unreachable or unverified (${status.error ?? "unknown error"}); cannot infer zero impact`,
        );
        continue;
      }

      const relevantFiles = sceneChangedFiles(scene, repoRef, status.changedFiles);
      if (relevantFiles.length > 0) {
        hasDirectDiff = true;
        matchedRepos.add(repoRef.repo);
        for (const f of relevantFiles) {
          matchedFiles.add(`${repoRef.repo}:${f}`);
        }
        reasons.push(
          `Repository "${repoRef.repo}" advanced from ${repoRef.commitId.slice(0, 8)} to ${(status.headCommitId ?? targetRef).slice(0, 8)} (${relevantFiles.length} relevant file(s) changed)`,
        );
      }
    }

    for (const sourceRef of scene.frontmatter.sources ?? []) {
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
        if (srcCheck.code === "SOURCE_UNREACHABLE") {
          hasUnreachable = true;
          matchedRepos.add(sourceRef.source);
          reasons.push(`${srcCheck.message}; cannot infer zero impact`);
        } else {
          hasDirectDiff = true;
          matchedRepos.add(sourceRef.source);
          if (srcCheck.normPath) {
            matchedFiles.add(`${sourceRef.source}:${srcCheck.normPath}`);
          }
          reasons.push(srcCheck.message);
        }
      }
    }

    for (const anchor of scene.frontmatter.anchors ?? []) {
      const normAnchorFile = toPosixPath(anchor.file).replace(/^(?:\.\/|\/)+/, "");

      if (anchor.repo) {
        const repoCheck = await resolveAnchorRepo(anchor.repo);

        if (!repoCheck.reachable) {
          const broken: BrokenAnchor = {
            sceneId: scene.id,
            anchor,
            reason: "repo_unreachable",
            message: repoCheck.message,
          };
          sceneBrokenAnchors.push(broken);
          allBrokenAnchors.push(broken);
          hasUnreachable = true;
          matchedRepos.add(anchor.repo);
          if (!reasons.some((r) => r.includes(`"${anchor.repo}"`))) {
            reasons.push(`${repoCheck.message}; cannot infer zero impact`);
          }
          continue;
        }

        const blobKey = `${repoCheck.localDir}\0${repoCheck.targetSha}\0${normAnchorFile}`;
        const blob = getBlob(blobKey);
        const inspect = async (
          candidate: typeof blob,
          parser: typeof inspectSymbol,
        ): Promise<SymbolEvidence> => {
          if (!candidate.exists) return { status: "missing" };
          if (candidate.content === undefined)
            throw new Error(`Missing blob content for ${normAnchorFile}`);
          return parser(normAnchorFile, candidate.content, anchor.symbol!);
        };
        const evidence = anchor.symbol ? await inspect(blob, inspectSymbol) : undefined;
        if (anchor.symbol && evidence) {
          for (const [baselineCommitId, baseKey] of baselines.get(anchor) ?? []) {
            const key = `${baseKey}\0${canonicalSymbol(anchor.symbol)}`;
            if (reportedSymbols.has(key)) continue;
            reportedSymbols.add(key);
            const base = getBlob(baseKey);
            const before = await inspect(base, inspectBaseline);
            symbolImpacts.push({
              baselineCommitId,
              ...compareSymbol(
                anchor.repo,
                normAnchorFile,
                anchor.symbol,
                { source: base.content ?? "", evidence: before },
                { source: blob.content ?? "", evidence },
              ),
            });
          }
        }
        if (!blob.exists) {
          const broken: BrokenAnchor = {
            sceneId: scene.id,
            anchor,
            reason: "file_missing",
            message: `Anchor file "${normAnchorFile}" missing at ${targetRef} in "${anchor.repo}"`,
          };
          sceneBrokenAnchors.push(broken);
          allBrokenAnchors.push(broken);
          hasDirectDiff = true;
          matchedRepos.add(anchor.repo);
          matchedFiles.add(`${anchor.repo}:${normAnchorFile}`);
          reasons.push(broken.message);
        } else if (evidence) {
          const problem = symbolProblem(anchor, evidence);
          if (!problem) continue;
          const broken: BrokenAnchor = {
            sceneId: scene.id,
            anchor,
            reason: problem.reason,
            message: `${problem.message} at ${targetRef}`,
          };
          sceneBrokenAnchors.push(broken);
          allBrokenAnchors.push(broken);
          if (problem.reason === "symbol_unverified") hasUnreachable = true;
          else hasDirectDiff = true;
          matchedRepos.add(anchor.repo);
          matchedFiles.add(`${anchor.repo}:${normAnchorFile}`);
          reasons.push(broken.message);
        }
      } else if (anchor.source) {
        const sourceDir = resolveLocalSourceDir(wiki, anchor.source, options);
        const srcAnchorCheck = await verifySourceAnchorOnDisk(sourceDir, anchor);
        if (!srcAnchorCheck.ok) {
          if (srcAnchorCheck.code === "ANCHOR_SOURCE_UNREACHABLE") {
            const broken: BrokenAnchor = {
              sceneId: scene.id,
              anchor,
              reason: "source_unreachable",
              message: srcAnchorCheck.message,
            };
            sceneBrokenAnchors.push(broken);
            allBrokenAnchors.push(broken);
            hasUnreachable = true;
            matchedRepos.add(anchor.source);
            if (!reasons.some((r) => r.includes(`"${anchor.source}"`))) {
              reasons.push(`${srcAnchorCheck.message}; cannot infer zero impact`);
            }
          } else {
            const reason =
              srcAnchorCheck.code === "BROKEN_ANCHOR_SYMBOL" ? "symbol_missing" : "file_missing";
            const broken: BrokenAnchor = {
              sceneId: scene.id,
              anchor,
              reason,
              message: srcAnchorCheck.message,
            };
            sceneBrokenAnchors.push(broken);
            allBrokenAnchors.push(broken);
            hasDirectDiff = true;
            matchedRepos.add(anchor.source);
            matchedFiles.add(`${anchor.source}:${normAnchorFile}`);
            reasons.push(broken.message);
          }
        }
      }
    }

    if (hasDirectDiff || hasUnreachable) {
      const directDependents = getDirectDependents(wiki, scene.id);
      impactedMap.set(scene.id, {
        sceneId: scene.id,
        title: scene.frontmatter.title,
        kind: scene.kind,
        impactType: hasDirectDiff ? "direct" : "unverified_source",
        reasons,
        matchedRepos: Array.from(matchedRepos).sort((a, b) => a.localeCompare(b)),
        matchedFiles: Array.from(matchedFiles).sort((a, b) => a.localeCompare(b)),
        symbolImpacts,
        reviewPriority:
          hasUnreachable ||
          sceneBrokenAnchors.length ||
          symbolImpacts.some((i) => i.change === "unverified")
            ? "verify"
            : symbolImpacts.some((i) => i.change !== "unchanged")
              ? "symbol"
              : "file",
        brokenAnchors: sceneBrokenAnchors,
        directDependents,
      });
    }
  }

  // Propagate 1-hop reverse dependents for directly impacted or unverified scenes
  if (includeDependents) {
    const initialImpacted = Array.from(impactedMap.values());
    const initialIds = new Set(initialImpacted.map((s) => s.sceneId));

    for (const upstream of initialImpacted) {
      for (const depSceneId of upstream.directDependents) {
        if (initialIds.has(depSceneId)) {
          continue;
        }
        const depScene = wiki.scenes.get(depSceneId);
        if (!depScene) {
          continue;
        }

        const existingDependent = impactedMap.get(depSceneId);
        const reasonMsg = `Depends directly on ${upstream.impactType === "unverified_source" ? "unverified" : "impacted"} entry "${upstream.sceneId}"`;

        if (existingDependent) {
          if (!existingDependent.reasons.includes(reasonMsg)) {
            existingDependent.reasons.push(reasonMsg);
          }
          const mergedRepos = new Set([
            ...existingDependent.matchedRepos,
            ...upstream.matchedRepos,
          ]);
          existingDependent.matchedRepos = Array.from(mergedRepos).sort((a, b) =>
            a.localeCompare(b),
          );
        } else {
          impactedMap.set(depSceneId, {
            sceneId: depScene.id,
            title: depScene.frontmatter.title,
            kind: depScene.kind,
            impactType: "dependent",
            reviewPriority: "dependent",
            symbolImpacts: [],
            reasons: [reasonMsg],
            matchedRepos: [...upstream.matchedRepos],
            matchedFiles: [],
            brokenAnchors: [],
            directDependents: getDirectDependents(wiki, depScene.id),
          });
        }
      }
    }
  }

  const repoStatuses = Array.from(statusCache.values());
  const impactedScenes = Array.from(impactedMap.values()).sort((a, b) =>
    a.sceneId.localeCompare(b.sceneId),
  );
  const unreachableRepoCount = repoStatuses.filter((s) => !s.reachable).length;
  const directImpactedCount = impactedScenes.filter((s) => s.impactType === "direct").length;
  const dependentImpactedCount = impactedScenes.filter((s) => s.impactType === "dependent").length;
  const hasUnreachableSources =
    unreachableRepoCount > 0 ||
    impactedScenes.some((s) => s.impactType === "unverified_source") ||
    allBrokenAnchors.some(
      (a) =>
        a.reason === "repo_unreachable" ||
        a.reason === "source_unreachable" ||
        a.reason === "symbol_unverified",
    );

  const hasIncompleteWiki = !wiki.configExists || wiki.parseErrors.length > 0;

  return {
    analyzedAt: new Date().toISOString(),
    targetRef,
    repoStatuses,
    impactedScenes,
    brokenAnchors: allBrokenAnchors,
    hasUnreachableSources,
    hasIncompleteWiki,
    parseErrorCount: wiki.parseErrors.length,
    summary: {
      totalReposChecked: repoStatuses.length,
      unreachableRepoCount,
      directImpactedCount,
      dependentImpactedCount,
      brokenAnchorCount: allBrokenAnchors.length,
    },
  };
}

/** Keep JSON in stable scene-id order; present actionable reviews first in CLI and MCP. */
export function scenesByReviewPriority(result: DiffImpactResult): ImpactedScene[] {
  const priority = { verify: 0, symbol: 1, file: 2, dependent: 3 };
  return [...result.impactedScenes].sort(
    (a, b) => priority[a.reviewPriority] - priority[b.reviewPriority],
  );
}
