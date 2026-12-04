import {
  catalogEntry,
  catalogLine,
  discoverDomains,
  discoverScenes,
  loadWiki,
  type MatchedAnchorSummary,
  type SceneDiscoveryItem,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, type CliIo, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

export interface DiscoverCommandOptions {
  catalog?: boolean;
  domain?: string;
  query?: string;
  queries?: string[];
  limit?: string | number;
  kind?: string;
  wiki?: string;
  expandRelations?: true | string;
  json?: boolean;
}

const VALID_KINDS = new Set(["scene", "infrastructure", "all"]);

export function formatPageRangeLabel(pageRange?: [number, number]): string | undefined {
  if (!pageRange) {
    return undefined;
  }
  return pageRange[0] === pageRange[1] ? `p.${pageRange[0]}` : `pp.${pageRange[0]}-${pageRange[1]}`;
}

export function formatAnchorCitation(a: {
  handle?: string;
  repo?: string;
  source?: string;
  file: string;
  symbol?: string;
  kind?: string;
  pageRange?: [number, number];
  caption?: string;
  sectionTitle?: string;
  assetId?: string;
  scopeNote?: string;
}): string {
  const parts: string[] = [];
  if (a.kind) {
    parts.push(`kind=${a.kind}`);
  }
  const pages = formatPageRangeLabel(a.pageRange);
  if (pages) {
    parts.push(pages);
  }
  if (a.caption) parts.push(`caption="${a.caption}"`);
  if (a.sectionTitle) {
    parts.push(`section="${a.sectionTitle}"`);
  }
  if (a.assetId) {
    parts.push(`assetId=${a.assetId}`);
  }
  if (a.scopeNote) {
    parts.push(`scopeNote="${a.scopeNote}"`);
  }
  const handle = a.handle ? `[${a.handle}] ` : "";
  const owner = a.source ?? a.repo ?? "anchor";
  const symbol = a.symbol ? `#${a.symbol}` : "";
  return `${handle}${owner}:${a.file}${symbol}${parts.length > 0 ? ` | ${parts.join(" | ")}` : ""}`;
}

function writeSceneLines(io: CliIo, s: SceneDiscoveryItem): void {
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
    io,
    `  ${kindBadge} ${pc.bold(s.id)} — ${s.title}${aliasesText} ${confText}${pendingBadge}${matchedText}`,
  );
  writeLine(io, `    ${s.summary}`);
  if (s.matchSnippet) {
    writeLine(io, `    ${pc.dim(`snippet: "${s.matchSnippet}"`)}`);
  }
  if (s.sources && s.sources.length > 0) {
    writeLine(io, `    ${pc.dim(`sources: ${s.sources.join(", ")}`)}`);
  }
  if (s.matchedChains && s.matchedChains.length > 0) {
    writeLine(io, `    ${pc.green("matchedChains:")} ${s.matchedChains.join("; ")}`);
  }
  if (s.matchedDetails && s.matchedDetails.length > 0) {
    writeLine(io, `    ${pc.green("matchedDetails:")} ${s.matchedDetails.join(", ")}`);
  }
  if (s.missingContinuationSceneIds?.length)
    writeLine(io, `    missingContinuationSceneIds: ${s.missingContinuationSceneIds.join(", ")}`);
  if (s.matchedAnchors && s.matchedAnchors.length > 0) {
    writeLine(io, `    ${pc.green(`matchedAnchors (${s.matchedAnchors.length}):`)}`);
    for (const a of s.matchedAnchors as MatchedAnchorSummary[]) {
      writeLine(io, `      - ${formatAnchorCitation(a)}`);
    }
  }
}

function fail(ctx: CliContext, json: boolean | undefined, msg: string): void {
  if (json) {
    writeJson(ctx.io, { ok: false, error: msg });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
  }
  ctx.exitCode = 1;
}

export function parsePositiveIntOption(
  raw: string | number | undefined,
  label: string,
  max: number,
): number | undefined | Error {
  if (raw === undefined) {
    return undefined;
  }
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    return new Error(`Invalid ${label} "${raw}". Expected an integer between 1 and ${max}.`);
  }
  return n;
}

export function normalizeQueryList(raw?: string[]): string[] | undefined {
  const cleaned = (raw ?? []).map((q) => q.trim()).filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

export async function runDiscoverCommand(
  options: DiscoverCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const { wikiDir } = await resolveCliWikiAndRepos({ wiki: options.wiki });
  if (options.kind && !VALID_KINDS.has(options.kind)) {
    fail(
      ctx,
      options.json,
      `Invalid --kind "${options.kind}". Expected one of: scene, infrastructure, all.`,
    );
    return;
  }
  const limit = parsePositiveIntOption(
    options.limit ?? (options.catalog ? 500 : undefined),
    "--limit",
    options.catalog ? 500 : 100,
  );
  if (limit instanceof Error) {
    fail(ctx, options.json, limit.message);
    return;
  }
  const depth = parsePositiveIntOption(
    options.expandRelations === true ? 2 : options.expandRelations,
    "--expand-relations",
    5,
  );
  if (depth instanceof Error) return fail(ctx, options.json, depth.message);
  const queries = normalizeQueryList(options.queries);
  if (queries && queries.length > 12) {
    fail(ctx, options.json, `Too many --queries (${queries.length}). Maximum is 12.`);
    return;
  }

  const wiki = await loadWiki(wikiDir, { strict: false });
  const isSceneMode = Boolean(options.catalog || options.domain || options.kind);

  if (isSceneMode) {
    const kind = (options.kind ?? "all") as "scene" | "infrastructure" | "all";
    const scenes = discoverScenes(wiki, {
      expandRelations: depth ? { depth } : undefined,
      domainId: options.domain,
      query: options.query,
      ...(queries ? { queries } : {}),
      ...(limit !== undefined ? { limit } : {}),
      kind,
    });

    const catalog = options.catalog
      ? scenes.map((s) => catalogEntry(wiki.scenes.get(s.id)!))
      : undefined;
    if (options.json) {
      writeJson(ctx.io, {
        ...(catalog ? { view: "catalog", catalog } : {}),
        mode: "scenes",
        wikiName: wiki.config.name,
        domainId: options.domain ?? null,
        query: options.query ?? null,
        queries: queries ?? null,
        limit: limit ?? null,
        kind,
        count: scenes.length,
        scenes,
      });
      return;
    }

    if (catalog) {
      for (const entry of catalog) writeLine(ctx.io, catalogLine(entry));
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
      writeSceneLines(ctx.io, s);
    }
    return;
  }

  const domains = discoverDomains(wiki, {
    query: options.query,
    ...(queries ? { queries } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  const hasQuery = Boolean(options.query?.trim()) || Boolean(queries);
  const matchedScenes = hasQuery
    ? discoverScenes(wiki, {
        expandRelations: depth ? { depth } : undefined,
        query: options.query,
        ...(queries ? { queries } : {}),
        ...(limit !== undefined ? { limit } : {}),
      })
    : undefined;

  if (options.json) {
    writeJson(ctx.io, {
      mode: "domains",
      wikiName: wiki.config.name,
      query: options.query ?? null,
      queries: queries ?? null,
      limit: limit ?? null,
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
        writeSceneLines(ctx.io, s);
      }
    }
  }

  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.dim("Next: olw discover --domain <domainId> to list scenes."));
}
