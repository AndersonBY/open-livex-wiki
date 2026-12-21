import type { DiffImpactResult, RelationsResult, ValidationResult } from "@open-livex-wiki/core";
import {
  scenesByReviewPriority,
  catalogEntry,
  catalogLine,
  verbatimSourceDoc,
  type Anchor,
  type ChainSummary,
  type DomainDiscoveryItem,
  type EvidenceHandleItem,
  type LoadedWiki,
  indexAnchorHandles,
  type MatchedAnchorSummary,
  type RouteCoverageResult,
  type SceneDiscoveryItem,
  type SceneDoc,
  type RepositoryDrift,
  toPosixPath,
} from "@open-livex-wiki/core";
import {
  BACKGROUND_SECTION_REGEX,
  CHAINS_SECTION_REGEX,
  escapeUntrustedBoundaryTags,
  extractMarkdownSection,
  PENDING_SECTION_REGEX,
  wrapUntrustedWikiContent,
} from "./content-safety.js";

export function formatWikiHealthWarning(wiki: LoadedWiki): string | undefined {
  const configMissing = !wiki.configExists;
  const parseErrCount = wiki.parseErrors.length;
  if (!configMissing && parseErrCount === 0) {
    return undefined;
  }
  const details: string[] = [];
  if (configMissing) {
    details.push("wiki.config.yaml is missing in Wiki Root");
  }
  if (parseErrCount > 0) {
    const preview = wiki.parseErrors
      .slice(0, 5)
      .map((e) => escapeUntrustedBoundaryTags(e.relativePath))
      .join(", ");
    details.push(
      `${parseErrCount} wiki Markdown file(s) failed to parse (${preview}${parseErrCount > 5 ? ", ..." : ""})`,
    );
  }
  return `WARNING [INCOMPLETE WIKI]: ${details.join("; ")}. Call validate_wiki to inspect errors and NEVER infer "no impact" or complete coverage from partial wiki loads.`;
}

export function formatDomainDiscoveryLine(d: DomainDiscoveryItem): string {
  const kindTag = d.isInfrastructureDomain ? "infra" : "domain";
  const aliasesStr = d.aliases.length > 0 ? d.aliases.join(", ") : "none";
  const scoreStr = d.score !== undefined ? ` | score: ${d.score}` : "";
  const matchedStr =
    d.matchedFields && d.matchedFields.length > 0 ? ` | matched: ${d.matchedFields.join(",")}` : "";
  const snippetStr = d.matchSnippet ? ` | snippet: "${d.matchSnippet}"` : "";
  return `- ${d.domainId} [${kindTag}] | ${d.title} | aliases: ${aliasesStr} | scenes: ${d.sceneCount}${scoreStr}${matchedStr} | ${d.summary}${snippetStr}`;
}

const MAX_INLINE_CODE_ANCHORS_PER_SCENE = 8;
const MAX_INLINE_DEPS_PER_SCENE = 6;

function collectInlineCodeAnchors(
  sceneDoc: SceneDoc | undefined,
  excludeLocations?: ReadonlySet<string>,
): { items: string[]; remaining: number } {
  const codeAnchors = (sceneDoc?.frontmatter.anchors ?? []).filter((a) => Boolean(a.repo));
  if (codeAnchors.length === 0) {
    return { items: [], remaining: 0 };
  }
  const unique: string[] = [];
  const seen = new Set<string>(excludeLocations);
  for (const a of codeAnchors) {
    const loc = formatAnchorLocation(a);
    if (!seen.has(loc)) {
      seen.add(loc);
      unique.push(loc);
    }
  }
  const capped = unique.slice(0, MAX_INLINE_CODE_ANCHORS_PER_SCENE);
  return { items: capped, remaining: Math.max(0, unique.length - capped.length) };
}

function formatInlineDeps(dependsOn: readonly string[]): string | undefined {
  if (dependsOn.length === 0) return undefined;
  const shown = dependsOn.slice(0, MAX_INLINE_DEPS_PER_SCENE);
  const extra = dependsOn.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} (+${extra} more)` : shown.join(", ");
}

export interface FormatSceneDiscoveryOptions {
  sceneDoc?: SceneDoc;
  includeAnchors?: boolean;
}

export function formatSceneCatalogLine(sceneDoc: SceneDoc, includeAnchors = false): string {
  const base = catalogLine(catalogEntry(sceneDoc));
  if (!includeAnchors) {
    return base;
  }
  const extras: string[] = [];
  const { items, remaining } = collectInlineCodeAnchors(sceneDoc);
  if (items.length > 0) {
    const suffix = remaining > 0 ? ` (+${remaining} more)` : "";
    extras.push(`anchors=${items.join(", ")}${suffix}`);
  }
  const deps = formatInlineDeps(sceneDoc.frontmatter.dependsOn);
  if (deps) {
    extras.push(`deps=${deps}`);
  }
  return extras.length > 0 ? `${base} | ${extras.join(" | ")}` : base;
}

export function formatSceneDiscoveryLine(
  s: SceneDiscoveryItem,
  options?: FormatSceneDiscoveryOptions,
): string {
  const confStr = s.confidence !== undefined ? `conf=${s.confidence.toFixed(2)}` : "conf=n/a";
  const pendingStr = s.hasPendingConfirmations ? " [PENDING_ITEMS]" : "";
  const aliasesStr = s.aliases.length > 0 ? s.aliases.join(", ") : "none";
  const chainsStr = s.chainNames.length > 0 ? s.chainNames.join("; ") : "none";
  const scoreStr = s.score !== undefined ? ` | score: ${s.score}` : "";
  const matchedStr =
    s.matchedFields && s.matchedFields.length > 0 ? ` | matched: ${s.matchedFields.join(",")}` : "";
  const snippetStr = s.matchSnippet ? ` | snippet: "${s.matchSnippet}"` : "";
  const includeAnchors = options?.includeAnchors ?? false;
  const depsSummary =
    includeAnchors && s.dependsOn.length > 0
      ? formatInlineDeps(s.dependsOn)!
      : String(s.dependsOn.length);
  const lines = [
    `- ${s.id} [${s.kind}] | ${s.title} | ${confStr}${pendingStr}${scoreStr}${matchedStr} | deps: ${depsSummary} | aliases: ${aliasesStr} | chains: ${chainsStr} | ${s.summary}${snippetStr}`,
  ];
  if (s.missingContinuationSceneIds?.length)
    lines.push(`    missingContinuationSceneIds: ${s.missingContinuationSceneIds.join(", ")}`);
  if (s.sources && s.sources.length > 0) {
    lines.push(`    sources: ${s.sources.join(", ")}`);
  }
  if (s.matchedChains && s.matchedChains.length > 0) {
    lines.push(`    matchedChains: ${s.matchedChains.join("; ")}`);
  }
  if (s.matchedDetails && s.matchedDetails.length > 0) {
    lines.push(
      `    matchedDetails: ${s.matchedDetails.join(", ")} (read via read_scene detailName)`,
    );
  }
  if (s.matchedAnchors && s.matchedAnchors.length > 0) {
    lines.push(`    matchedAnchors (${s.matchedAnchors.length}):`);
    for (const a of s.matchedAnchors.slice(0, MAX_DISCOVERY_ANCHORS_PER_SCENE)) {
      lines.push(`      - ${formatMatchedAnchor(a)}`);
    }
    if (s.matchedAnchors.length > MAX_DISCOVERY_ANCHORS_PER_SCENE) {
      lines.push(
        `      - ... ${s.matchedAnchors.length - MAX_DISCOVERY_ANCHORS_PER_SCENE} more (see read_scene)`,
      );
    }
  }
  if (includeAnchors) {
    const matchedLocs = new Set((s.matchedAnchors ?? []).map((a) => formatAnchorLocation(a)));
    const { items, remaining } = collectInlineCodeAnchors(options?.sceneDoc, matchedLocs);
    if (items.length > 0) {
      const suffix = remaining > 0 ? `, ... (+${remaining} more)` : "";
      lines.push(`    anchors: ${items.join(", ")}${suffix}`);
    }
  }
  return lines.join("\n");
}

const MAX_DISCOVERY_ANCHORS_PER_SCENE = 6;

const MAX_COVERAGE_EVIDENCE_HANDLES = 30;

type AnchorQualifierFields = Pick<
  Anchor,
  "caption" | "kind" | "pageRange" | "sectionTitle" | "assetId" | "scopeNote"
>;

function formatPageRange(pageRange?: [number, number]): string | undefined {
  if (!pageRange) {
    return undefined;
  }
  return pageRange[0] === pageRange[1] ? `p.${pageRange[0]}` : `pp.${pageRange[0]}-${pageRange[1]}`;
}

function formatAnchorQualifiers(a: AnchorQualifierFields, includeKind = true): string {
  const parts: string[] = [];
  if (includeKind && a.kind) {
    parts.push(`kind=${a.kind}`);
  }
  const pages = formatPageRange(a.pageRange);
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
  return parts.length > 0 ? ` | ${parts.join(" | ")}` : "";
}

function formatAnchorLocation(a: Pick<Anchor, "repo" | "source" | "file" | "symbol">): string {
  const owner = a.source ?? a.repo ?? "anchor";
  return `${owner}:${toPosixPath(a.file)}${a.symbol ? `#${a.symbol}` : ""}`;
}

function formatMatchedAnchor(a: MatchedAnchorSummary): string {
  const handle = a.handle ? `[${a.handle}] ` : "";
  return `${handle}${formatAnchorLocation(a)}${formatAnchorQualifiers(a)}`;
}

export { allocateSceneAnchorHandles } from "@open-livex-wiki/core";

function formatEvidenceHandle(e: EvidenceHandleItem): string {
  return `[${e.handle}] ${e.sceneId}${e.sceneTitle ? ` (${e.sceneTitle})` : ""} | ${formatAnchorLocation(e)}${formatAnchorQualifiers(e)}`;
}

export function formatRouteCoverageReport(
  result: RouteCoverageResult,
  requestCount?: number,
  compact = false,
  hasFullTextCorpus = false,
): string {
  const totalTargets =
    requestCount ||
    result.coveredTargets.length +
      result.missingTargets.length +
      Object.keys(result.ambiguousSources ?? {}).length;
  const lines: string[] = [
    `Decision: ${result.decision}`,
    `Coverage: ${result.coveredTargets.length}/${totalTargets} target(s) (ratio=${result.coverageRatio}) | matchedScenes=${result.matchedScenes.length} | evidenceHandles=${result.evidenceHandles.length}`,
    ...(compact ? [] : [`Resolution Mode: ${result.resolutionMode}`]),
    "Reasons:",
    ...result.reasons.map((r) => `  - ${escapeUntrustedBoundaryTags(r)}`),
    `Covered Targets (${result.coveredTargets.length}): ${
      result.coveredTargets.map((t) => escapeUntrustedBoundaryTags(t)).join(", ") || "none"
    }`,
    `Missing Targets (${result.missingTargets.length}): ${
      result.missingTargets.map((t) => escapeUntrustedBoundaryTags(t)).join(", ") || "none"
    }`,
  ];
  if (!compact || result.requiredModalities.length > 0 || result.missingModalities.length > 0) {
    lines.push(
      `Modalities: required=[${result.requiredModalities.join(", ")}] satisfied=[${result.satisfiedModalities.join(", ")}] missing=[${result.missingModalities.join(", ")}]`,
    );
  }
  if (result.ambiguousSources) {
    lines.push("Ambiguous Sources:");
    for (const [source, paths] of Object.entries(result.ambiguousSources))
      lines.push(
        `  - ${escapeUntrustedBoundaryTags(source)}: ${paths.map((p) => escapeUntrustedBoundaryTags(p)).join(", ")}`,
      );
  }
  if (result.ambiguousVisualSceneIds?.length)
    lines.push(`Ambiguous Visual Candidates: ${result.ambiguousVisualSceneIds.join(", ")}`);
  if (result.lowConfidenceScenes.length > 0) {
    lines.push(`Low-Confidence Scenes: ${result.lowConfidenceScenes.join(", ")}`);
  }
  if (result.pendingConfirmationScenes.length > 0) {
    lines.push(
      `Pending-Confirmation Scenes (UNVERIFIED items): ${result.pendingConfirmationScenes.join(", ")}`,
    );
  }

  const untrusted: string[] = [`Matched Scenes (${result.matchedScenes.length}):`];
  if (result.matchedScenes.length === 0) {
    untrusted.push("  - (none)");
  }
  for (const s of result.matchedScenes) {
    const conf = s.confidence !== undefined ? `conf=${s.confidence.toFixed(2)}` : "conf=n/a";
    const pending = s.hasPendingConfirmations ? " [PENDING_ITEMS]" : "";
    const pin: string[] = [];
    if (s.missingContinuationSceneIds?.length)
      pin.push(`missingContinuationSceneIds: ${s.missingContinuationSceneIds.join(", ")}`);
    if (s.matchedChains && s.matchedChains.length > 0) {
      pin.push(`chains: ${s.matchedChains.join("; ")}`);
    }
    if (s.matchedDetails && s.matchedDetails.length > 0) {
      pin.push(`details: ${s.matchedDetails.join(", ")}`);
    }
    untrusted.push(
      `  - ${s.id} | ${s.title} | ${conf}${pending}${pin.length > 0 ? ` | ${pin.join(" | ")}` : ""}`,
    );
  }
  if (!compact || result.evidenceHandles.length > 0) {
    untrusted.push("");
    untrusted.push(`Evidence Handles (${result.evidenceHandles.length}):`);
    if (result.evidenceHandles.length === 0) {
      untrusted.push("  - (none)");
    }
    for (const e of result.evidenceHandles.slice(0, MAX_COVERAGE_EVIDENCE_HANDLES)) {
      untrusted.push(`  - ${formatEvidenceHandle(e)}`);
    }
    if (result.evidenceHandles.length > MAX_COVERAGE_EVIDENCE_HANDLES) {
      untrusted.push(
        `  - ... ${result.evidenceHandles.length - MAX_COVERAGE_EVIDENCE_HANDLES} more (narrow with domainId/topK)`,
      );
    }
  }

  lines.push("");
  lines.push(wrapUntrustedWikiContent(untrusted.join("\n")));
  if (compact) {
    if (result.decision === "escalate_to_agent" && hasFullTextCorpus) {
      lines.push(
        "Note: evaluate_route_coverage inspects scene metadata/anchors only; search pages/table_rows via query_wiki_sql before concluding a target is absent.",
      );
    }
  } else {
    lines.push("");
    lines.push("---");
    if (result.decision === "fast_path") {
      lines.push(
        "Action (fast_path): Answer from the matched scenes; call read_scene(sceneId, { chainId | detailName }) only for exact wording. Cite [handle] labels, assetId, pageRange, and scopeNote verbatim; retain verbatim source figures and units alongside any unit conversion (e.g. $250 million (2.5 亿美元)) and never broaden a claim beyond its scopeNote.",
      );
    } else {
      lines.push(
        hasFullTextCorpus
          ? "Action (escalate_to_agent): Coverage checks scene metadata/anchors only — search verbatim pages/table_rows via query_wiki_sql and verify low-confidence/pending scenes or live sources BEFORE concluding Missing Targets are absent; still cite covered [handle] labels, verbatim source figures/units, and scopeNote qualifiers."
          : "Action (escalate_to_agent): Do NOT answer from the wiki alone. Treat Missing Targets/Modalities as knowledge gaps, verify low-confidence or pending scenes against live sources, and still cite covered [handle] labels, verbatim source figures/units, and scopeNote qualifiers.",
      );
    }
  }
  return lines.join("\n");
}

export function buildSceneUntrustedLines(options: {
  scene: SceneDoc;
  wiki: LoadedWiki;
  effectiveDetailLevel: "frontmatter" | "chains" | "full";
  includeDetails?: boolean;
  rowsContent?: string;
  sourceContent?: string;
  matchedChains?: ChainSummary[];
  trimmedChainId?: string;
  resolvedRepoPaths: Record<string, string>;
  resolvedSourcePaths: Record<string, string>;
}): string[] {
  const {
    scene,
    effectiveDetailLevel,
    includeDetails,
    matchedChains,
    trimmedChainId,
    resolvedRepoPaths,
    resolvedSourcePaths,
  } = options;
  const fm = scene.frontmatter;
  const untrustedLines: string[] = [
    `Title: ${fm.title}`,
    `Summary: ${fm.summary}`,
    `Aliases: ${fm.aliases.join(", ") || "none"}`,
    `Maintainers: ${fm.maintainers.join(", ")}`,
    `Repositories (${fm.repositories.length}):`,
  ];

  if (fm.repositories.length === 0) {
    untrustedLines.push("  - (none)");
  } else {
    for (const repo of fm.repositories) {
      const branch = repo.branch ? `@${repo.branch}` : "";
      const paths = repo.paths?.length ? ` paths=[${repo.paths.join(", ")}]` : "";
      const resolvedLocal = resolvedRepoPaths[repo.repo];
      const localSuffix = resolvedLocal ? ` | localPath: ${resolvedLocal}` : "";
      untrustedLines.push(
        `  - ${repo.repo}${branch} commit=${repo.commitId} (${repo.gitUrl})${paths}${localSuffix}`,
      );
    }
  }

  if (fm.sources && fm.sources.length > 0) {
    untrustedLines.push(`Sources (${fm.sources.length}):`);
    for (const src of fm.sources) {
      const filePart = src.path ? `:${toPosixPath(src.path)}` : "";
      const shaPart = src.sha256 ? ` sha256=${src.sha256}` : "";
      const pagesPart = src.pageCount !== undefined ? ` pages=${src.pageCount}` : "";
      const resolvedLocal = resolvedSourcePaths[src.source];
      const localSuffix = resolvedLocal ? ` | localPath: ${resolvedLocal}` : "";
      untrustedLines.push(`  - ${src.source}${filePart}${shaPart}${pagesPart}${localSuffix}`);
    }
  }

  if (fm.anchors && fm.anchors.length > 0) {
    const handles = indexAnchorHandles(options.wiki).handles.get(scene.id)!;
    untrustedLines.push(`Anchors (${fm.anchors.length}):`);
    fm.anchors.forEach((anchor, idx) => {
      untrustedLines.push(
        `  - [${handles[idx]}] ${formatAnchorLocation(anchor)}${formatAnchorQualifiers(anchor)}`,
      );
    });
  }

  if (scene.chains.length > 0) {
    untrustedLines.push(`Chains (${scene.chains.length}):`);
    for (const chain of scene.chains) {
      const entry = chain.entryPoint ? ` (entry: ${chain.entryPoint})` : "";
      untrustedLines.push(`  - [${chain.id}] ${chain.title}${entry}`);
    }
  }

  if (scene.details.length > 0) {
    untrustedLines.push(
      `Sibling Detail Docs (${scene.details.length}): ${scene.details.map((d) => `${d.name}.md`).join(", ")}${
        includeDetails
          ? ""
          : " (pass includeDetails=true to read them, or detailName=<name> for one)"
      }`,
    );
  } else {
    untrustedLines.push("Sibling Detail Docs: none");
  }

  if (scene.hasPendingConfirmations) {
    untrustedLines.push("Pending Items (UNVERIFIED):");
    for (const item of scene.pendingItems) {
      untrustedLines.push(`  - [UNVERIFIED] ${item}`);
    }
  }

  if (matchedChains) {
    const bodyLines: string[] = [];
    if (effectiveDetailLevel === "chains") {
      const bgSection = extractMarkdownSection(scene.content, BACKGROUND_SECTION_REGEX);
      if (bgSection) {
        bodyLines.push(bgSection);
        bodyLines.push("");
      }
    }
    bodyLines.push(
      `## Matched Chain${matchedChains.length > 1 ? "s" : ""} (filter: "${trimmedChainId ?? ""}")`,
    );
    for (const chain of matchedChains) {
      bodyLines.push("");
      bodyLines.push(chain.markdown);
    }
    if (effectiveDetailLevel === "chains") {
      const pendingSection = extractMarkdownSection(scene.content, PENDING_SECTION_REGEX);
      if (pendingSection) {
        bodyLines.push("");
        bodyLines.push(pendingSection);
      }
    }
    untrustedLines.push("");
    untrustedLines.push(bodyLines.join("\n").trim());
  } else if (effectiveDetailLevel === "chains") {
    const bgSection = extractMarkdownSection(scene.content, BACKGROUND_SECTION_REGEX);
    const chainsSection = extractMarkdownSection(scene.content, CHAINS_SECTION_REGEX);
    const pendingSection = extractMarkdownSection(scene.content, PENDING_SECTION_REGEX);

    const bodyLines: string[] = [];
    if (scene.kind === "infrastructure" && !bgSection && !chainsSection) {
      bodyLines.push("## Document Content");
      bodyLines.push(scene.content.trim());
    } else {
      if (bgSection) {
        bodyLines.push(bgSection);
      } else {
        bodyLines.push("## 1. Business Background");
        bodyLines.push(fm.summary);
      }

      if (chainsSection) {
        bodyLines.push("");
        bodyLines.push(chainsSection);
      } else if (scene.chains.length > 0) {
        bodyLines.push("");
        bodyLines.push("## 3. Chain Details");
        for (const chain of scene.chains) {
          bodyLines.push("");
          bodyLines.push(chain.markdown);
        }
      }

      if (pendingSection) {
        bodyLines.push("");
        bodyLines.push(pendingSection);
      } else {
        bodyLines.push("");
        bodyLines.push("## 4. Pending Confirmations");
        bodyLines.push(
          scene.hasPendingConfirmations
            ? scene.pendingItems.map((item) => `- ${item}`).join("\n")
            : "None",
        );
      }
    }

    untrustedLines.push("");
    untrustedLines.push(bodyLines.join("\n"));
  } else if (effectiveDetailLevel === "full") {
    const bodyLines: string[] = ["## Document Content", scene.content.trim()];

    untrustedLines.push("");
    untrustedLines.push(bodyLines.join("\n"));
  }

  if (!matchedChains && effectiveDetailLevel !== "frontmatter" && includeDetails !== false) {
    const verbatim = verbatimSourceDoc(scene);
    if (verbatim) {
      const label =
        [verbatim.file, verbatim.sha256 && "sha256=" + verbatim.sha256]
          .filter(Boolean)
          .join(", ") || "source.md";
      untrustedLines.push(
        "",
        "## Verbatim Source (" + label + ")",
        options.sourceContent ?? verbatim.text,
      );
    }
    const details = includeDetails
      ? scene.details.filter((d) => !(verbatim && d.name === "source"))
      : [];
    if (details.length) {
      untrustedLines.push("", "## Sibling Detail Docs");
      for (const d of details)
        untrustedLines.push(
          "",
          "### " + d.title + " (" + d.relativePath + ")",
          (d.name === "rows" ? options.rowsContent : undefined) ?? d.content.trim(),
        );
    }
  }

  return untrustedLines;
}

export function formatRelations(result: RelationsResult): string {
  const lines: string[] = [
    `Relations for ${result.target} (direction=${result.direction}, maxDepth=${result.maxDepth})`,
    "",
  ];

  const untrustedRelLines: string[] = [`Dependencies (${result.dependencies.length}):`];
  if (result.dependencies.length === 0) {
    untrustedRelLines.push("  - (none)");
  } else {
    for (const dep of result.dependencies) {
      const conf = dep.confidence !== undefined ? ` conf=${dep.confidence.toFixed(2)}` : "";
      untrustedRelLines.push(`  - ${dep.id} [${dep.kind}]${conf} | ${dep.title} — ${dep.summary}`);
    }
  }

  untrustedRelLines.push("");
  untrustedRelLines.push(`Dependents (${result.dependents.length}):`);
  if (result.dependents.length === 0) {
    untrustedRelLines.push("  - (none)");
  } else {
    for (const rev of result.dependents) {
      const conf = rev.confidence !== undefined ? ` conf=${rev.confidence.toFixed(2)}` : "";
      untrustedRelLines.push(`  - ${rev.id} [${rev.kind}]${conf} | ${rev.title} — ${rev.summary}`);
    }
  }

  lines.push(wrapUntrustedWikiContent(untrustedRelLines.join("\n")));

  if (result.edges.length > 0) {
    lines.push("");
    lines.push(`Edges (${result.edges.length}):`);
    for (const edge of result.edges) {
      const missingTag = edge.missingTarget ? " [MISSING_TARGET]" : "";
      lines.push(
        `  - [depth=${edge.depth}, ${edge.direction}] ${edge.from} -> ${edge.to}${missingTag}`,
      );
    }
  }

  if (result.cycles.length > 0) {
    lines.push("");
    lines.push(`WARNING [CYCLES DETECTED]: ${result.cycles.join("; ")}`);
    lines.push("Stop rule: Do not re-traverse cyclic nodes.");
  }

  if (result.danglingTargets.length > 0) {
    lines.push("");
    lines.push(`WARNING [DANGLING TARGETS]: ${result.danglingTargets.join(", ")}`);
    lines.push("Stop rule: Report missing dependency target(s) as a knowledge gap.");
  }

  lines.push("");
  lines.push(`Visited (${result.visited.length}): ${result.visited.join(", ")}`);
  lines.push("---");
  lines.push(
    "Stop rules (Step 4-5/5): Pass the updated visited list on any further expansion; stop once evidence is sufficient or on cycle/miss. Proceed to Step 5 and verify key assertions against live source repositories (Assertion -> Live Evidence -> Verdict).",
  );

  return lines.join("\n");
}

export function formatValidation(result: ValidationResult, wiki: LoadedWiki): string {
  const lines: string[] = [
    `Validation Status: ${result.valid ? "VALID" : "INVALID"} (strict=${result.strict})`,
    `Checked Files: ${result.checkedFiles} | Domains: ${result.domainCount} | Scenes: ${result.sceneCount} | Infrastructure: ${result.infrastructureCount}`,
    `Errors: ${result.errorCount} | Warnings: ${result.warningCount} | ParseErrors: ${wiki.parseErrors.length}`,
  ];
  const healthWarning = formatWikiHealthWarning(wiki);
  if (healthWarning) {
    lines.push(healthWarning);
  }

  if (result.issues.length > 0) {
    const issueLines = result.issues.map((issue) => {
      const loc = issue.path ?? issue.entityId ?? "wiki";
      return `  - [${issue.severity.toUpperCase()}] ${issue.code} (${loc}): ${issue.message}`;
    });
    lines.push("");
    lines.push("Issues:");
    lines.push(wrapUntrustedWikiContent(issueLines.join("\n")));
  }

  return lines.join("\n");
}

export function formatDiffImpact(result: DiffImpactResult, wiki: LoadedWiki): string {
  const parseErrCount = result.parseErrorCount ?? wiki.parseErrors.length;
  const lines: string[] = [
    `Diff Impact Analysis (targetRef=${result.targetRef}, analyzedAt=${result.analyzedAt})`,
    `Summary: reposChecked=${result.summary.totalReposChecked}, unreachableRepos=${result.summary.unreachableRepoCount}, directImpacted=${result.summary.directImpactedCount}, dependentImpacted=${result.summary.dependentImpactedCount}, brokenAnchors=${result.summary.brokenAnchorCount}, incompleteWiki=${Boolean(result.hasIncompleteWiki)}, parseErrors=${parseErrCount}`,
  ];

  const healthWarning = formatWikiHealthWarning(wiki);
  if (result.hasIncompleteWiki || healthWarning) {
    lines.push("");
    lines.push(
      healthWarning ??
        `WARNING [INCOMPLETE WIKI]: ${parseErrCount} parse error(s) detected. Call validate_wiki to inspect errors.`,
    );
  }

  if (result.hasUnreachableSources || result.brokenAnchors.length > 0) {
    lines.push("");
    lines.push(
      'WARNING [UNVERIFIED SOURCES / BROKEN ANCHORS]: NEVER infer "no impact" when source repositories are unreachable or code anchors are broken. Inspect the affected sources directly before drawing conclusions.',
    );
  }

  const detailLines: string[] = [`Repository Statuses (${result.repoStatuses.length}):`];
  if (result.repoStatuses.length === 0) {
    detailLines.push("  - (none)");
  } else {
    for (const repo of result.repoStatuses) {
      const remoteDriftSuffix = repo.behindRemote
        ? ` [BEHIND_REMOTE remote=${(repo.remoteHeadCommitId ?? "").slice(0, 8)}]`
        : "";
      const localSuffix = repo.localPath ? ` | localPath=${toPosixPath(repo.localPath)}` : "";
      if (!repo.reachable) {
        detailLines.push(
          `  - ${repo.repo} [UNREACHABLE] pinned=${repo.pinnedCommitId.slice(0, 8)} error=${repo.error ?? "unknown"}${localSuffix}`,
        );
      } else if (repo.upToDate) {
        detailLines.push(
          `  - ${repo.repo} [UP_TO_DATE] pinned=${repo.pinnedCommitId.slice(0, 8)} head=${(repo.headCommitId ?? "").slice(0, 8)}${remoteDriftSuffix}${localSuffix}`,
        );
      } else {
        const changedPreview =
          repo.changedFiles.length > 0
            ? ` changedFiles=[${repo.changedFiles.slice(0, 15).join(", ")}${repo.changedFiles.length > 15 ? ", ..." : ""}]`
            : "";
        detailLines.push(
          `  - ${repo.repo} [CHANGED] pinned=${repo.pinnedCommitId.slice(0, 8)} -> head=${(repo.headCommitId ?? "").slice(0, 8)} commits=${repo.commitCount ?? 0} files=${repo.changedFiles.length}${changedPreview}${remoteDriftSuffix}${localSuffix}`,
        );
      }
    }
  }

  detailLines.push("");
  detailLines.push(`Impacted Scenes (${result.impactedScenes.length}):`);
  if (result.impactedScenes.length === 0) {
    detailLines.push("  - (none)");
  } else {
    for (const scene of scenesByReviewPriority(result)) {
      detailLines.push(
        `  - ${scene.sceneId} [${scene.impactType}] (${scene.title}): ${scene.reasons.join("; ")}`,
      );
      detailLines.push(`    review: ${scene.reviewPriority}`);
      for (const impact of scene.symbolImpacts) {
        detailLines.push(
          `    ${impact.change}: ${impact.repo}:${impact.file}#${impact.symbol} (${impact.baselineCommitId.slice(0, 8)} line ${impact.baselineLine ?? "?"} → ${impact.targetLine ?? "?"})`,
        );
      }
      if (scene.matchedFiles.length > 0) {
        detailLines.push(`    matchedFiles: ${scene.matchedFiles.join(", ")}`);
      }
      if (scene.directDependents.length > 0) {
        detailLines.push(`    directDependents: ${scene.directDependents.join(", ")}`);
      }
    }
  }

  if (result.brokenAnchors.length > 0) {
    detailLines.push("");
    detailLines.push(`Broken Anchors (${result.brokenAnchors.length}):`);
    for (const broken of result.brokenAnchors) {
      detailLines.push(`  - ${broken.sceneId} [${broken.reason}]: ${broken.message}`);
    }
  }

  lines.push("");
  lines.push(wrapUntrustedWikiContent(detailLines.join("\n")));

  return lines.join("\n");
}

export function formatDrift(rows: RepositoryDrift[] | undefined): string[] {
  if (!rows?.length) return [];
  const changes = rows.filter((r) => r.status === "stale");
  const unknown = rows.filter((r) => r.status === "unverified");
  if (!changes.length && !unknown.length)
    return ["Git baseline → HEAD: no committed drift in scope (worktree unchecked)."];
  const details = [...changes, ...unknown].slice(0, 3).map((r) => {
    const label = JSON.stringify(r.repo.slice(0, 100));
    if (r.status === "unverified") return `${label} unverified (${r.error})`;
    const file = JSON.stringify(r.changedFiles[0]!.slice(0, 150));
    return `${label} changed ${r.baseline.slice(0, 8)}→${r.head?.slice(0, 8)}: ${file}${r.changedFiles.length > 1 ? ` (+${r.changedFiles.length - 1})` : ""}`;
  });
  return [
    `Git baseline → HEAD: ${changes.length} changed, ${unknown.length} unverified. Verify live code. ${escapeUntrustedBoundaryTags(details.join(" | "))}`,
  ];
}
