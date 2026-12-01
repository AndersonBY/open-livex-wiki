import { discoverDomains, discoverScenes, loadWiki } from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

export interface DiscoverCommandOptions {
  domain?: string;
  query?: string;
  kind?: string;
  wiki?: string;
  json?: boolean;
}

const VALID_KINDS = new Set(["scene", "infrastructure", "all"]);

export async function runDiscoverCommand(
  options: DiscoverCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const { wikiDir } = await resolveCliWikiAndRepos({ wiki: options.wiki });
  if (options.kind && !VALID_KINDS.has(options.kind)) {
    const msg = `Invalid --kind "${options.kind}". Expected one of: scene, infrastructure, all.`;
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: msg });
    } else {
      writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
    }
    ctx.exitCode = 1;
    return;
  }

  const wiki = await loadWiki(wikiDir, { strict: false });
  const isSceneMode = Boolean(options.domain || options.kind);

  if (isSceneMode) {
    const kind = (options.kind ?? "all") as "scene" | "infrastructure" | "all";
    const scenes = discoverScenes(wiki, {
      domainId: options.domain,
      query: options.query,
      kind,
    });

    if (options.json) {
      writeJson(ctx.io, {
        mode: "scenes",
        wikiName: wiki.config.name,
        domainId: options.domain ?? null,
        query: options.query ?? null,
        kind,
        count: scenes.length,
        scenes,
      });
      return;
    }

    writeLine(
      ctx.io,
      pc.bold(
        `Scenes (${scenes.length}/${wiki.scenes.size}) — ${wiki.config.name}${options.domain ? ` [${options.domain}]` : ""}`,
      ),
    );
    if (scenes.length === 0) {
      writeLine(ctx.io, pc.yellow("No matching scenes found."));
      return;
    }
    writeLine(ctx.io, "");
    for (const s of scenes) {
      const kindBadge = s.kind === "infrastructure" ? pc.magenta("[infra]") : pc.cyan("[scene]");
      const confText =
        s.confidence !== undefined ? pc.dim(`conf=${s.confidence.toFixed(2)}`) : pc.dim("conf=n/a");
      const pendingBadge = s.hasPendingConfirmations ? ` ${pc.yellow("[pending]")}` : "";
      const aliasesText = s.aliases.length > 0 ? pc.dim(` (${s.aliases.join(", ")})`) : "";
      const matchedText =
        s.matchedFields && s.matchedFields.length > 0
          ? ` ${pc.dim(`[matched: ${s.matchedFields.join(",")}]`)}`
          : "";
      writeLine(
        ctx.io,
        `  ${kindBadge} ${pc.bold(s.id)} — ${s.title}${aliasesText} ${confText}${pendingBadge}${matchedText}`,
      );
      writeLine(ctx.io, `    ${s.summary}`);
      if (s.matchSnippet) {
        writeLine(ctx.io, `    ${pc.dim(`snippet: "${s.matchSnippet}"`)}`);
      }
    }
    return;
  }

  const domains = discoverDomains(wiki, { query: options.query });
  const hasQuery = Boolean(options.query?.trim());
  const matchedScenes = hasQuery ? discoverScenes(wiki, { query: options.query }) : undefined;

  if (options.json) {
    writeJson(ctx.io, {
      mode: "domains",
      wikiName: wiki.config.name,
      query: options.query ?? null,
      count: domains.length,
      domains,
      ...(matchedScenes ? { sceneCount: matchedScenes.length, scenes: matchedScenes } : {}),
    });
    return;
  }

  writeLine(
    ctx.io,
    pc.bold(`Domains (${domains.length}/${wiki.domains.size}) — ${wiki.config.name}`),
  );
  if (domains.length === 0) {
    writeLine(ctx.io, pc.yellow("No matching domains found."));
  } else {
    writeLine(ctx.io, "");
    for (const d of domains) {
      const badge = d.isInfrastructureDomain ? pc.magenta("[infra]") : pc.blue("[domain]");
      const aliasesText = d.aliases.length > 0 ? pc.dim(` aliases: ${d.aliases.join(", ")}`) : "";
      const matchedText =
        d.matchedFields && d.matchedFields.length > 0
          ? ` ${pc.dim(`[matched: ${d.matchedFields.join(",")}]`)}`
          : "";
      writeLine(
        ctx.io,
        `  ${badge} ${pc.bold(d.domainId)} — ${d.title} ${pc.dim(`(${d.sceneCount} scenes)`)}${aliasesText}${matchedText}`,
      );
      writeLine(ctx.io, `    ${d.summary}`);
      if (d.matchSnippet) {
        writeLine(ctx.io, `    ${pc.dim(`snippet: "${d.matchSnippet}"`)}`);
      }
    }
  }

  if (matchedScenes) {
    writeLine(ctx.io, "");
    writeLine(
      ctx.io,
      pc.bold(
        `Matching Scenes (${matchedScenes.length}/${wiki.scenes.size}) — ${wiki.config.name}`,
      ),
    );
    if (matchedScenes.length === 0) {
      writeLine(ctx.io, pc.yellow("No matching scenes found."));
    } else {
      writeLine(ctx.io, "");
      for (const s of matchedScenes) {
        const kindBadge = s.kind === "infrastructure" ? pc.magenta("[infra]") : pc.cyan("[scene]");
        const confText =
          s.confidence !== undefined
            ? pc.dim(`conf=${s.confidence.toFixed(2)}`)
            : pc.dim("conf=n/a");
        const pendingBadge = s.hasPendingConfirmations ? ` ${pc.yellow("[pending]")}` : "";
        const aliasesText = s.aliases.length > 0 ? pc.dim(` (${s.aliases.join(", ")})`) : "";
        const matchedText =
          s.matchedFields && s.matchedFields.length > 0
            ? ` ${pc.dim(`[matched: ${s.matchedFields.join(",")}]`)}`
            : "";
        writeLine(
          ctx.io,
          `  ${kindBadge} ${pc.bold(s.id)} — ${s.title}${aliasesText} ${confText}${pendingBadge}${matchedText}`,
        );
        writeLine(ctx.io, `    ${s.summary}`);
        if (s.matchSnippet) {
          writeLine(ctx.io, `    ${pc.dim(`snippet: "${s.matchSnippet}"`)}`);
        }
      }
    }
  }

  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.dim("Next: olw discover --domain <domainId> to list scenes."));
}
