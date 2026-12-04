import {
  evaluateRouteCoverage,
  loadWiki,
  MAX_ROUTE_EVIDENCE_REQUESTS,
  RouteEvidenceRequestSchema,
  type RouteEvidenceRequest,
  type RouteModality,
} from "@open-livex-wiki/core";
import pc from "picocolors";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";
import { formatAnchorCitation, normalizeQueryList, parsePositiveIntOption } from "./discover.js";

export interface CoverageCommandOptions {
  wiki?: string;
  expandRelations?: true | string;
  domain?: string;
  queries?: string[];
  targets?: string[];
  requests?: string;
  modality?: string[];
  topK?: string | number;
  minConfidence?: string | number;
  json?: boolean;
}

const VALID_MODALITIES: ReadonlySet<string> = new Set(["figure", "table", "section", "code"]);

function fail(ctx: CliContext, json: boolean | undefined, msg: string): void {
  if (json) {
    writeJson(ctx.io, { ok: false, error: msg });
  } else {
    writeErrorLine(ctx.io, pc.red(`Error: ${msg}`));
  }
  ctx.exitCode = 1;
}

/**
 * `olw coverage [query]` — deterministic Tier-0 route coverage gate (`fast_path` vs `escalate_to_agent`).
 * Exit code is always 0 on a successful evaluation; the decision is reported in output / JSON.
 */
export async function runCoverageCommand(
  query: string | undefined,
  options: CoverageCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const trimmedQuery = query?.trim();
  let requests: RouteEvidenceRequest[] | undefined;
  if (options.requests !== undefined) {
    try {
      requests = RouteEvidenceRequestSchema.array()
        .max(MAX_ROUTE_EVIDENCE_REQUESTS)
        .parse(JSON.parse(options.requests));
    } catch (error) {
      return fail(
        ctx,
        options.json,
        "Invalid --requests: " + (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  if (!trimmedQuery && !requests?.length) {
    fail(ctx, options.json, "Provide either query or a non-empty requests array.");
    return;
  }

  const modalities = (options.modality ?? [])
    .flatMap((m) => m.split(/[,，]+/))
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean);
  const invalidModality = modalities.find((m) => !VALID_MODALITIES.has(m));
  if (invalidModality) {
    fail(
      ctx,
      options.json,
      `Invalid --modality "${invalidModality}". Expected one of: figure, table, section, code.`,
    );
    return;
  }

  const topK = parsePositiveIntOption(options.topK, "--top-k", 50);
  if (topK instanceof Error) {
    fail(ctx, options.json, topK.message);
    return;
  }

  let minConfidence: number | undefined;
  if (options.minConfidence !== undefined) {
    minConfidence = Number(options.minConfidence);
    if (Number.isNaN(minConfidence) || minConfidence < 0 || minConfidence > 1) {
      fail(
        ctx,
        options.json,
        `Invalid --min-confidence "${options.minConfidence}". Expected a number between 0 and 1.`,
      );
      return;
    }
  }

  const { wikiDir } = await resolveCliWikiAndRepos({ wiki: options.wiki });
  const wiki = await loadWiki(wikiDir, { strict: false });
  const depth = parsePositiveIntOption(
    options.expandRelations === true ? 2 : options.expandRelations,
    "--expand-relations",
    5,
  );
  if (depth instanceof Error) return fail(ctx, options.json, depth.message);
  const queries = normalizeQueryList(options.queries);
  const targets = normalizeQueryList(options.targets);
  const domainId = options.domain?.trim();

  const result = evaluateRouteCoverage(wiki, {
    query: trimmedQuery,
    requests,
    expandRelations: depth ? { depth } : undefined,
    ...(queries ? { queries } : {}),
    ...(targets ? { targets } : {}),
    ...(modalities.length > 0
      ? { requireModality: Array.from(new Set(modalities)) as RouteModality[] }
      : {}),
    ...(domainId ? { domainId } : {}),
    ...(topK !== undefined ? { topK } : {}),
    ...(minConfidence !== undefined ? { minConfidence } : {}),
  });

  if (options.json) {
    writeJson(ctx.io, {
      ok: true,
      wikiName: wiki.config.name,
      query: trimmedQuery ?? null,
      queries: queries ?? null,
      targets: targets ?? null,
      domainId: domainId ?? null,
      parseErrorCount: wiki.parseErrors.length,
      ...result,
    });
    return;
  }

  const badge = (result.decision === "fast_path" ? pc.green : pc.yellow)(
    result.decision.toUpperCase(),
  );
  const totalTargets =
    requests?.length || result.coveredTargets.length + result.missingTargets.length;
  writeLine(ctx.io, `${pc.bold("Route Coverage:")} ${badge} ${pc.dim(`— ${wiki.config.name}`)}`);
  writeLine(ctx.io, "Resolution Mode: " + result.resolutionMode);
  writeLine(
    ctx.io,
    pc.dim(
      `Targets ${result.coveredTargets.length}/${totalTargets} (ratio=${result.coverageRatio}) | Matched scenes: ${result.matchedScenes.length} | Evidence handles: ${result.evidenceHandles.length}`,
    ),
  );
  if (wiki.parseErrors.length > 0) {
    writeLine(
      ctx.io,
      pc.yellow(
        `WARNING: ${wiki.parseErrors.length} wiki file(s) failed to parse; coverage may be incomplete (run olw validate).`,
      ),
    );
  }
  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.bold("Reasons:"));
  for (const r of result.reasons) {
    writeLine(ctx.io, `  - ${r}`);
  }
  writeLine(
    ctx.io,
    `${pc.bold("Covered Targets:")} ${result.coveredTargets.join(", ") || pc.dim("none")}`,
  );
  writeLine(
    ctx.io,
    `${pc.bold("Missing Targets:")} ${
      result.missingTargets.length > 0 ? pc.red(result.missingTargets.join(", ")) : pc.dim("none")
    }`,
  );
  writeLine(
    ctx.io,
    `${pc.bold("Modalities:")} required=[${result.requiredModalities.join(", ")}] satisfied=[${result.satisfiedModalities.join(", ")}] missing=[${result.missingModalities.join(", ")}]`,
  );
  if (result.ambiguousSources) {
    writeLine(ctx.io, "Ambiguous Sources:");
    for (const [source, paths] of Object.entries(result.ambiguousSources))
      writeLine(ctx.io, "  - " + source + ": " + paths.join(", "));
  }
  if (result.ambiguousVisualSceneIds?.length)
    writeLine(ctx.io, "Ambiguous Visual Candidates: " + result.ambiguousVisualSceneIds.join(", "));
  if (result.lowConfidenceScenes.length > 0) {
    writeLine(
      ctx.io,
      `${pc.bold("Low-Confidence Scenes:")} ${result.lowConfidenceScenes.join(", ")}`,
    );
  }
  if (result.pendingConfirmationScenes.length > 0) {
    writeLine(
      ctx.io,
      `${pc.bold("Pending-Confirmation Scenes:")} ${result.pendingConfirmationScenes.join(", ")}`,
    );
  }

  writeLine(ctx.io, "");
  writeLine(ctx.io, pc.bold(`Matched Scenes (${result.matchedScenes.length}):`));
  for (const s of result.matchedScenes) {
    const conf = s.confidence !== undefined ? `conf=${s.confidence.toFixed(2)}` : "conf=n/a";
    const pending = s.hasPendingConfirmations ? ` ${pc.yellow("[pending]")}` : "";
    writeLine(ctx.io, `  - ${pc.bold(s.id)} — ${s.title} ${pc.dim(conf)}${pending}`);
    if (s.matchedChains && s.matchedChains.length > 0) {
      writeLine(ctx.io, `      ${pc.dim(`chains: ${s.matchedChains.join("; ")}`)}`);
    }
    if (s.matchedDetails && s.matchedDetails.length > 0) {
      writeLine(ctx.io, `      ${pc.dim(`details: ${s.matchedDetails.join(", ")}`)}`);
    }
  }

  if (result.evidenceHandles.length > 0) {
    writeLine(ctx.io, "");
    writeLine(ctx.io, pc.bold(`Evidence Handles (${result.evidenceHandles.length}):`));
    for (const e of result.evidenceHandles) {
      writeLine(ctx.io, `  - ${formatAnchorCitation(e)} ${pc.dim(`(${e.sceneId})`)}`);
    }
  }

  writeLine(ctx.io, "");
  writeLine(
    ctx.io,
    pc.dim(
      result.decision === "fast_path"
        ? "Next: answer from the matched scenes and cite [handle] labels, assetId, pageRange, and scopeNote verbatim."
        : "Next: do NOT answer from the wiki alone — treat missing targets/modalities as knowledge gaps and investigate live sources.",
    ),
  );
}
