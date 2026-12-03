import { getRelations, loadWiki, type RelationsDirection } from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

export interface RelationsCommandOptions {
  direction?: string;
  depth?: string | number;
  wiki?: string;
  json?: boolean;
}

const VALID_DIRECTIONS = new Set<RelationsDirection>(["both", "deps", "dependents", "undirected"]);

export async function runRelationsCommand(
  sceneId: string,
  options: RelationsCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const direction = (options.direction ?? "both") as RelationsDirection;
  if (!VALID_DIRECTIONS.has(direction)) {
    const msg = `Invalid --direction "${options.direction}". Expected one of: both, deps, dependents, undirected.`;
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: msg });
    } else {
      writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
    }
    ctx.exitCode = 1;
    return;
  }

  const parsedDepth =
    typeof options.depth === "number"
      ? options.depth
      : options.depth !== undefined
        ? Number.parseInt(options.depth, 10)
        : 1;
  if (!Number.isInteger(parsedDepth) || parsedDepth < 1) {
    const msg = `Invalid --depth "${options.depth}". Expected a positive integer.`;
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: msg });
    } else {
      writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
    }
    ctx.exitCode = 1;
    return;
  }

  const { wikiDir } = await resolveCliWikiAndRepos({ wiki: options.wiki });
  const wiki = await loadWiki(wikiDir, { strict: false });
  const result = getRelations(wiki, sceneId, { direction, depth: parsedDepth });

  if (!result.exists) {
    ctx.exitCode = 1;
    if (options.json) {
      writeJson(ctx.io, result);
    } else {
      writeErrorLine(ctx.io, pc.red(`Scene "${result.target}" not found in ${wikiDir}.`));
    }
    return;
  }

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  writeLine(
    ctx.io,
    pc.bold(
      `Relations for ${result.target} ${pc.dim(`(direction=${result.direction}, depth=${result.maxDepth})`)}`,
    ),
  );
  writeLine(ctx.io, "");

  writeLine(ctx.io, pc.cyan(`Dependencies (${result.dependencies.length}):`));
  if (result.dependencies.length === 0) {
    writeLine(ctx.io, pc.dim("  (none)"));
  } else {
    for (const dep of result.dependencies) {
      writeLine(ctx.io, `  -> ${pc.bold(dep.id)} [${dep.kind}] — ${dep.title}`);
    }
  }

  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.green(`Dependents (${result.dependents.length}):`));
  if (result.dependents.length === 0) {
    writeLine(ctx.io, pc.dim("  (none)"));
  } else {
    for (const rev of result.dependents) {
      writeLine(ctx.io, `  <- ${pc.bold(rev.id)} [${rev.kind}] — ${rev.title}`);
    }
  }

  if (result.cycles.length > 0) {
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.yellow(`Cycles detected: ${result.cycles.join("; ")}`));
  }

  if (result.danglingTargets.length > 0) {
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.red(`Dangling targets: ${result.danglingTargets.join(", ")}`));
  }
}
