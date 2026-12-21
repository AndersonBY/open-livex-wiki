import { mapWithConcurrency } from "./utils/concurrency.js";
import { evaluateCoverageScopes } from "./coverage.js";
import {
  changedGitFiles,
  isGitRepoRoot,
  resolveGitCommit,
  resolveHeadAndBaseline,
} from "./git-utils.js";
import type {
  FreshnessStatus,
  LoadedWiki,
  RepositoryRef,
  ResolveLocalRepoOptions,
  RouteCoverageOptions,
  RouteCoverageResult,
  SceneDoc,
} from "./types.js";
import { matchesWatchPaths, toPosixPath } from "./utils.js";
import { resolveLocalRepoDir } from "./validator/source-resolver.js";

export interface RepositoryDrift {
  repo: string;
  baseline: string;
  head?: string;
  status: FreshnessStatus;
  changedFiles: string[];
  error?: string;
}

export const repoKey = (repo: string) =>
  toPosixPath(repo.trim())
    .replace(/\.git$/i, "")
    .toLowerCase();

export function refsForAnchor(scene: SceneDoc, repo: string, file: string): RepositoryRef[] {
  const candidates = scene.frontmatter.repositories.filter(
    (ref) => repoKey(ref.repo) === repoKey(repo),
  );
  const scoped = candidates.filter((ref) => matchesWatchPaths(file, ref.paths));
  return scoped.length ? scoped : candidates;
}

export function sceneChangedFiles(scene: SceneDoc, ref: RepositoryRef, files: string[]): string[] {
  const anchors = new Set(
    (scene.frontmatter.anchors ?? [])
      .filter((a) => a.repo && repoKey(a.repo) === repoKey(ref.repo))
      .map((a) => toPosixPath(a.file).replace(/^(?:\.\/)+/, "")),
  );
  return files.filter(
    (f) =>
      matchesWatchPaths(f, ref.paths) ||
      (anchors.has(f) && refsForAnchor(scene, ref.repo, f).includes(ref)),
  );
}

/** One HEAD snapshot per checkout, even when scenes have different baselines. */
export async function inspectSceneDrift(
  wiki: LoadedWiki,
  sceneIds: Iterable<string>,
  options: ResolveLocalRepoOptions = {},
): Promise<Map<string, RepositoryDrift[]>> {
  const results = new Map<string, RepositoryDrift[]>();
  const jobs = new Map<
    string,
    {
      ref: RepositoryRef;
      consumers: { scene: SceneDoc; row: RepositoryDrift; reference: RepositoryRef }[];
    }
  >();
  for (const id of new Set(sceneIds)) {
    const scene = wiki.scenes.get(id);
    if (!scene) throw new Error(`Unknown scene: ${id}`);
    const rows: RepositoryDrift[] = [];
    for (const ref of scene.frontmatter.repositories) {
      const key = JSON.stringify([ref.repo, ref.gitUrl, ref.commitId]);
      const job = jobs.get(key) ?? { ref, consumers: [] };
      const row: RepositoryDrift = {
        repo: ref.repo,
        baseline: ref.commitId,
        status: "unverified",
        changedFiles: [],
      };
      rows.push(row);
      job.consumers.push({ scene, row, reference: ref });
      jobs.set(key, job);
    }
    for (const { repo } of scene.frontmatter.anchors ?? []) {
      if (repo && !rows.some((r) => repoKey(r.repo) === repoKey(repo))) {
        rows.push({
          repo,
          baseline: "",
          status: "unverified",
          changedFiles: [],
          error: "no pinned repository",
        });
      }
    }
    if (rows.length) results.set(id, rows);
  }
  const heads = new Map<string, ReturnType<typeof resolveHeadAndBaseline>>();
  await mapWithConcurrency([...jobs.values()], 4, async ({ ref, consumers }) => {
    const dir = resolveLocalRepoDir(wiki, ref.repo, { ...options, gitUrl: ref.gitUrl });
    const unavailable = (error: string) => {
      for (const { row } of consumers) row.error = error;
    };
    if (!dir || !isGitRepoRoot(dir)) return unavailable("checkout unavailable");
    let files: string[];
    try {
      const known = heads.get(dir);
      if (!known) heads.set(dir, resolveHeadAndBaseline(dir, ref.commitId));
      const snapshot = await heads.get(dir)!;
      const head = snapshot.head;
      const base = known ? await resolveGitCommit(dir, ref.commitId) : snapshot.base;
      if (!head || !base) return unavailable(head ? "baseline unavailable" : "HEAD unavailable");
      for (const { row } of consumers) row.head = head;
      files = await changedGitFiles(dir, base, head);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return unavailable("Git comparison failed");
    }
    for (const { scene, row, reference } of consumers) {
      row.changedFiles = sceneChangedFiles(scene, reference, files);
      row.status = row.changedFiles.length ? "stale" : "fresh";
    }
  });
  return results;
}

export async function evaluateLiveRouteCoverage(
  wiki: LoadedWiki,
  options: RouteCoverageOptions,
  repos: ResolveLocalRepoOptions = {},
): Promise<RouteCoverageResult> {
  const ids = new Set<string>();
  const result = evaluateCoverageScopes(wiki, options, ids);
  const drift = await inspectSceneDrift(wiki, ids, repos);
  const reasons: string[] = result.decision === "fast_path" ? [] : [...result.reasons];
  for (const [id, rows] of drift) {
    if (rows.some((r) => r.status === "stale"))
      reasons.push(`Committed files changed since the wiki baseline for ${id}. Verify live code.`);
    if (rows.some((r) => r.status === "unverified"))
      reasons.push(`Unverified repository baseline for ${id}. Verify live code.`);
  }
  return reasons.length ? { ...result, decision: "escalate_to_agent", reasons } : result;
}
