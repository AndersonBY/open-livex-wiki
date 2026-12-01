import { validateWiki } from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

export interface ValidateCommandOptions {
  strict?: boolean;
  checkAnchors?: boolean;
  reposDir?: string;
  wiki?: string;
  json?: boolean;
}

export async function runValidateCommand(
  options: ValidateCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const { wikiDir, reposDir } = await resolveCliWikiAndRepos({
    wiki: options.wiki,
    reposDir: options.reposDir,
  });

  const result = await validateWiki(wikiDir, {
    strict: Boolean(options.strict),
    checkAnchors: Boolean(options.checkAnchors),
    reposDir,
  });

  if (!result.valid) {
    ctx.exitCode = 1;
  }

  if (options.json) {
    writeJson(ctx.io, result);
    return;
  }

  const statusBadge = result.valid ? pc.green("PASS") : pc.red("FAIL");
  writeLine(
    ctx.io,
    `${pc.bold("Wiki Validation:")} ${statusBadge} ${pc.dim(`(strict=${result.strict})`)}`,
  );
  writeLine(
    ctx.io,
    pc.dim(
      `Checked ${result.checkedFiles} file(s) | Domains: ${result.domainCount} | Scenes: ${result.sceneCount} | Infra: ${result.infrastructureCount} | Errors: ${result.errorCount} | Warnings: ${result.warningCount}`,
    ),
  );

  if (result.issues.length > 0) {
    writeLine(ctx.io, "");
    for (const issue of result.issues) {
      const sev = issue.severity === "error" ? pc.red("ERROR") : pc.yellow("WARN ");
      const loc = issue.path ?? issue.entityId ?? "wiki";
      writeLine(ctx.io, `  ${sev} ${pc.bold(issue.code)} ${pc.dim(`(${loc})`)}: ${issue.message}`);
    }
  }
}
