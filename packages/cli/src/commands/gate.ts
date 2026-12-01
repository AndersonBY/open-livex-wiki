import path from "node:path";
import { evaluateGovernanceGate } from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeJson, writeLine } from "../io.js";
import { resolveReposDirOption } from "../repo-utils.js";

export interface GateCommandOptions {
  base?: string;
  head?: string;
  strict?: boolean;
  checkAnchors?: boolean;
  reposDir?: string;
  wiki?: string;
  json?: boolean;
}

export async function runGateCommand(options: GateCommandOptions, ctx: CliContext): Promise<void> {
  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  const result = await evaluateGovernanceGate(wikiDir, {
    baseRef: options.base,
    headRef: options.head,
    strict: Boolean(options.strict),
    checkAnchors: Boolean(options.checkAnchors),
    reposDir: resolveReposDirOption(options.reposDir),
  });

  if (result.decision === "blocked") {
    ctx.exitCode = 1;
  }

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  const badge =
    result.decision === "auto_merge"
      ? pc.green("AUTO_MERGE")
      : result.decision === "maintainer_review"
        ? pc.yellow("MAINTAINER_REVIEW")
        : pc.red("BLOCKED");

  writeLine(
    ctx.io,
    `${pc.bold("Governance Gate:")} ${badge} ${pc.dim(`(${result.baseRef}..${result.headRef})`)}`,
  );
  writeLine(
    ctx.io,
    pc.dim(
      `Changed files: ${result.changedFiles.length} | Touched scenes: ${result.touchedScenes.length} | Validation: ${result.validation.valid ? "valid" : "invalid"}`,
    ),
  );

  if (result.reasons.length > 0) {
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.bold("Reasons:"));
    for (const reason of result.reasons) {
      writeLine(ctx.io, `  - ${reason}`);
    }
  }

  if (result.changedFiles.length > 0) {
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.bold("Changed Files:"));
    for (const file of result.changedFiles) {
      writeLine(
        ctx.io,
        `  - [${file.status}] ${file.path}${file.schema ? pc.dim(` (${file.schema})`) : ""}`,
      );
    }
  }
}
