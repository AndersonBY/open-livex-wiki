import { analyzeDiffImpact, loadWiki, scenesByReviewPriority } from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

export interface DiffImpactCommandOptions {
  reposDir?: string;
  targetRef?: string;
  dependents?: boolean;
  wiki?: string;
  json?: boolean;
}

export async function runDiffImpactCommand(
  options: DiffImpactCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const { wikiDir, reposDir } = await resolveCliWikiAndRepos({
    wiki: options.wiki,
    reposDir: options.reposDir,
  });
  const wiki = await loadWiki(wikiDir, { strict: false });
  const result = await analyzeDiffImpact(wiki, {
    reposDir,
    targetRef: options.targetRef,
    includeDependents: options.dependents ?? true,
  });

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  writeLine(
    ctx.io,
    `${pc.bold("Diff Impact Analysis")} ${pc.dim(`(targetRef=${result.targetRef})`)}`,
  );
  writeLine(
    ctx.io,
    pc.dim(
      `Repos checked: ${result.summary.totalReposChecked} | Unreachable: ${result.summary.unreachableRepoCount} | Direct impacted: ${result.summary.directImpactedCount} | Dependent impacted: ${result.summary.dependentImpactedCount} | Broken anchors: ${result.summary.brokenAnchorCount}`,
    ),
  );

  const configMissing = !wiki.configExists;
  const parseErrCount = result.parseErrorCount ?? wiki.parseErrors.length;
  if (result.hasIncompleteWiki || configMissing || parseErrCount > 0) {
    writeLine(ctx.io, "");
    writeLine(
      ctx.io,
      pc.yellow(
        `Warning: Wiki loaded incompletely (${
          configMissing ? "missing wiki.config.yaml; " : ""
        }${parseErrCount} parse error(s)) — run "olw validate" before relying on diff-impact.`,
      ),
    );
  }

  if (result.hasUnreachableSources || result.brokenAnchors.length > 0) {
    writeLine(ctx.io, "");
    writeLine(
      ctx.io,
      pc.yellow(
        'Warning: Unreachable source repository or broken anchor detected — never infer "no impact" without verifying live sources.',
      ),
    );
  }

  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.bold(`Repositories (${result.repoStatuses.length}):`));
  if (result.repoStatuses.length === 0) {
    writeLine(ctx.io, pc.dim("  (none)"));
  } else {
    for (const repo of result.repoStatuses) {
      const remoteDriftBadge = repo.behindRemote
        ? ` ${pc.yellow(`[BEHIND_REMOTE remote=${(repo.remoteHeadCommitId ?? "").slice(0, 8)}]`)}`
        : "";
      if (!repo.reachable) {
        writeLine(
          ctx.io,
          `  ${pc.yellow("[UNREACHABLE]")} ${repo.repo} pinned=${repo.pinnedCommitId.slice(0, 8)} — ${repo.error ?? "unreachable"}`,
        );
      } else if (repo.upToDate) {
        writeLine(
          ctx.io,
          `  ${pc.green("[UP-TO-DATE]")}  ${repo.repo} ${repo.pinnedCommitId.slice(0, 8)}${remoteDriftBadge}`,
        );
      } else {
        writeLine(
          ctx.io,
          `  ${pc.red("[CHANGED]")}     ${repo.repo} ${repo.pinnedCommitId.slice(0, 8)}..${(repo.headCommitId ?? "").slice(0, 8)} (${repo.changedFiles.length} file(s))${remoteDriftBadge}`,
        );
      }
    }
  }

  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.bold(`Impacted Scenes (${result.impactedScenes.length}):`));
  if (result.impactedScenes.length === 0) {
    writeLine(ctx.io, pc.dim("  (none)"));
  } else {
    for (const scene of scenesByReviewPriority(result)) {
      const badge =
        scene.impactType === "direct"
          ? pc.red("[direct]")
          : scene.impactType === "dependent"
            ? pc.cyan("[dependent]")
            : pc.yellow("[unverified]");
      writeLine(ctx.io, `  ${badge} ${pc.bold(scene.sceneId)} — ${scene.title}`);
      for (const impact of scene.symbolImpacts) {
        writeLine(
          ctx.io,
          `    ${impact.change}  ${impact.repo}:${impact.file}#${impact.symbol} (${impact.baselineCommitId.slice(0, 8)} line ${impact.baselineLine ?? "?"} → ${impact.targetLine ?? "?"})`,
        );
      }
      for (const reason of scene.reasons) {
        writeLine(ctx.io, `    - ${reason}`);
      }
    }
  }
}
