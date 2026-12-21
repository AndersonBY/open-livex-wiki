import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type ChainSummary,
  sceneTableSource,
  verbatimSourceDoc,
  type LoadedWiki,
  inspectSceneDrift,
  resolveSceneRepoLocalPaths,
  resolveSceneSourceLocalPaths,
  type SceneDoc,
  toPosixPath,
} from "@open-livex-wiki/core";
import { z } from "zod";
import {
  DEFAULT_READ_SCENE_MAX_CHARS,
  escapeUntrustedBoundaryTags,
  filterSceneChains,
  renderRowsWithinBudget,
  truncateAtLineBoundary,
  wrapUntrustedWikiContent,
} from "./content-safety.js";
import { buildSceneUntrustedLines, formatDrift, formatWikiHealthWarning } from "./formatters.js";
import type { McpToolRegistrationPlan } from "./profiles.js";
import { READ_ONLY_ANNOTATIONS, textResult } from "./tool-result.js";
import { renderSourceWithinBudget } from "./source-budget.js";
import { columnSchema, filteredRows, normalizeRowRange, rowRangeSchema } from "./table-tools.js";

function compactSource(scene: SceneDoc, body: string) {
  const source = verbatimSourceDoc(scene)!;
  return [
    "# Scene: " + scene.id,
    "## Verbatim Source (" +
      (source.file ?? "source.md") +
      (source.sha256 ? ", sha256=" + source.sha256 : "") +
      ")",
    body,
  ].join("\n");
}

export function registerReadTools(
  server: McpServer,
  resolveWiki: () => Promise<LoadedWiki>,
  resolveEffectiveReposDir: (reposDir?: string) => string | undefined,
  plan?: McpToolRegistrationPlan,
): void {
  const compact = plan?.compact ?? false;
  const includeRows = plan?.includeRowParamsOnReadScene ?? true;
  const wantReadDomain = !plan || plan.tools.has("read_domain");

  // 3. read_domain
  if (wantReadDomain) {
    server.registerTool(
      "read_domain",
      {
        title: "Read Domain Index",
        description:
          "Step 2 of 5 (Progressive Consumption): Read full domain index.md identity, boundaries, metadata, and member scene list.",
        inputSchema: {
          domainId: z.string().min(1).describe("Kebab-case domain ID, e.g. demo-growth"),
        },
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({ domainId }) => {
        const wiki = await resolveWiki();
        const normalizedId = domainId.trim();
        const domain = wiki.domains.get(normalizedId);

        if (!domain) {
          const available = Array.from(wiki.domains.keys()).sort();
          return textResult(
            [
              `Domain "${escapeUntrustedBoundaryTags(normalizedId)}" not found.`,
              `Available domains: ${available.length > 0 ? available.join(", ") : "(none)"}`,
              "Stop rule: Call discover_domains to check available domains, or report a knowledge gap if absent.",
            ].join("\n"),
            true,
          );
        }

        const memberLines = domain.sceneIds.map((sceneId) => {
          const scene = wiki.scenes.get(sceneId);
          if (!scene) {
            return `- ${sceneId}`;
          }
          const conf =
            scene.frontmatter.confidence !== undefined
              ? ` (conf=${scene.frontmatter.confidence.toFixed(2)})`
              : "";
          const pending = scene.hasPendingConfirmations ? " [PENDING_ITEMS]" : "";
          return `- ${scene.id} [${scene.kind}]${conf}${pending} — ${scene.frontmatter.title}: ${scene.frontmatter.summary}`;
        });

        const untrustedDomainPayload = [
          `Title: ${domain.frontmatter.title}`,
          `Aliases: ${domain.frontmatter.aliases.join(", ") || "none"}`,
          `Maintainers: ${domain.frontmatter.maintainers.join(", ")}`,
          `Summary: ${domain.frontmatter.summary}`,
          "",
          `## Member Scenes (${domain.sceneIds.length})`,
          memberLines.length > 0 ? memberLines.join("\n") : "(none)",
          "",
          "## Domain Index Markdown",
          domain.content.trim(),
        ].join("\n");

        const sections = [
          `# Domain: ${domain.domainId}`,
          `Path: ${domain.relativePath}`,
          `Kind: ${domain.isInfrastructureDomain ? "infrastructure-domain" : "business-domain"}`,
          "",
          wrapUntrustedWikiContent(untrustedDomainPayload),
          ...(compact
            ? []
            : [
                "",
                "---",
                "Next step (Step 2-3/5): Call read_scene('<domainId>/<sceneId>') or read_scenes ONLY on the 1-3 target scene(s).",
                "Stop rules: Respect domain boundaries; wiki access is strictly read-only.",
              ]),
        ];

        return textResult(sections.join("\n"));
      },
    );
  }

  // 4. read_scene
  const readSceneInputSchema = {
    sceneId: z
      .string()
      .min(1)
      .describe(
        compact ? "<domainId>/<sceneId>" : "Canonical scene ID in <domainId>/<sceneId> format",
      ),
    detailLevel: z
      .enum(["frontmatter", "chains", "full"])
      .optional()
      .describe(
        compact
          ? "'frontmatter' | 'chains' | 'full' (default: 'full')"
          : "Level of detail: 'frontmatter' (metadata + chain titles + pending status only), 'chains' (metadata + Section 1 background + Section 3 chains + Section 4 pending confirmations), or 'full' (complete scene Markdown; default: 'full')",
      ),
    chainId: z
      .string()
      .optional()
      .describe(
        compact
          ? "Filter Section 3 chain(s) (leave empty for all)"
          : "Optional chain ID or substring filter to return only matching chain(s) from Section 3 (leave empty for all)",
      ),
    maxChars: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        compact
          ? `Max chars (default: ${DEFAULT_READ_SCENE_MAX_CHARS})`
          : `Optional maximum character budget for the returned text (default: ${DEFAULT_READ_SCENE_MAX_CHARS}). Cleanly truncates at a line boundary with an explicit notice if exceeded.`,
      ),
    includeDetails: z
      .boolean()
      .optional()
      .describe(
        compact
          ? "Include sibling details (default: verbatim source on)"
          : "Include additional sibling Markdown files. Verbatim source is included by default and can be disabled with false.",
      ),
    ...(includeRows
      ? {
          rowColumn: compact
            ? z.union([z.string().min(1), z.number().int().positive()]).optional()
            : columnSchema,
          rowQuery: z.string().optional(),
          rowRange: rowRangeSchema.optional(),
        }
      : {}),
    detailName: z
      .string()
      .optional()
      .describe(
        compact
          ? "Read one sibling detail doc, e.g. 'pages.md' (leave empty for index.md)"
          : "Optional sibling detail doc name (e.g. 'initBiz' or 'initBiz.md', from matchedDetails) to read ONLY that detail document (leave empty to read index.md)",
      ),
  };

  server.registerTool(
    "read_scene",
    {
      title: "Read Scene / Infrastructure Index",
      description: compact
        ? "Read a scene/infrastructure index.md with detailLevel ('frontmatter'|'chains'|'full'), chainId, detailName, or maxChars."
        : "Step 2-3 of 5 (Progressive Consumption): Read a single scene or shared infrastructure index.md with progressive detailLevel ('frontmatter' | 'chains' | 'full'), optional chainId or detailName filter, local checkout paths, and maxChars truncation. Preserve verbatim source figures/units and scopeNote qualifiers when citing.",
      inputSchema: readSceneInputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({
      sceneId,
      detailLevel,
      chainId,
      maxChars,
      includeDetails,
      detailName,
      rowQuery,
      rowColumn,
      rowRange,
    }) => {
      const wiki = await resolveWiki();
      const normalizedId = toPosixPath(sceneId.trim());
      const scene = wiki.scenes.get(normalizedId);

      if (!scene) {
        return textResult(
          [
            `Scene "${escapeUntrustedBoundaryTags(normalizedId)}" not found.`,
            "Next step: Call discover_scenes to locate valid <domainId>/<sceneId> entries.",
            "Stop rule: On a miss, stop expanding and report the knowledge gap.",
          ].join("\n"),
          true,
        );
      }

      const effectiveDetailLevel = detailLevel ?? "full";
      const effectiveMaxChars = maxChars ?? DEFAULT_READ_SCENE_MAX_CHARS;
      const exampleChainId = scene.chains[0]?.id ?? "<id>";
      const driftLines = async () =>
        formatDrift(
          (await inspectSceneDrift(wiki, [scene.id], { reposDir: resolveEffectiveReposDir() })).get(
            scene.id,
          ),
        );

      if (rowQuery !== undefined || rowRange !== undefined || rowColumn !== undefined) {
        const output = filteredRows(scene, {
          query: rowQuery,
          rowRange: normalizeRowRange(rowRange),
          column: rowColumn,
        });
        return output === undefined
          ? textResult("No generated rows detail found for this scene.", true)
          : textResult(
              truncateAtLineBoundary(
                [...(await driftLines()), output].join("\n"),
                effectiveMaxChars,
                exampleChainId,
              ),
            );
      }
      const trimmedDetailName = detailName?.trim();
      if (trimmedDetailName) {
        const cleanName = toPosixPath(trimmedDetailName).replace(/\.md$/i, "");
        const detail = scene.details.find((d) => d.name === cleanName);
        if (!detail) {
          const available = scene.details.map((d) => escapeUntrustedBoundaryTags(d.name));
          return textResult(
            [
              `Detail doc "${escapeUntrustedBoundaryTags(cleanName)}" not found in scene "${scene.id}".`,
              `Available detail docs (${available.length}): ${available.length > 0 ? available.join(", ") : "(none)"}`,
              "Stop rule: Pick a valid detailName from the list above, or call read_scene without detailName.",
            ].join("\n"),
            true,
          );
        }

        const drift = await driftLines();
        const sfm = scene.frontmatter;
        const detailLines: string[] = [
          `# Detail Doc: ${scene.id} > ${detail.name}`,
          `Path: ${detail.relativePath} | Parent Schema: ${sfm.schema} | Parent Confidence: ${sfm.confidence !== undefined ? sfm.confidence : "n/a"} | Parent Pending: ${scene.hasPendingConfirmations ? `ACTIVE (${scene.pendingItems.length})` : "clean (none)"}`,
        ];
        if (scene.hasPendingConfirmations) {
          detailLines.push(
            "WARNING [PENDING CONFIRMATIONS]: The parent scene has unresolved Pending Confirmations / 待确认项; NEVER treat them as verified facts.",
          );
        }
        detailLines.push("");
        const bodyIndex = detailLines.length;
        detailLines.push("");
        if (!compact) {
          detailLines.push("");
          detailLines.push("---");
          detailLines.push(
            `Next step: Verify key assertions against live sources (Assertion -> Live Evidence -> Verdict); call read_scene("${scene.id}", { detailLevel: "frontmatter" }) for parent Sources/Anchors/localPath.`,
          );
          detailLines.push(
            "Stop rules: Stop expanding once evidence is sufficient; retain verbatim source figures and units alongside any conversion (e.g. $250 million (2.5 亿美元)) and honor scopeNote qualifiers; wiki access is strictly read-only.",
          );
        }
        const render = (body: string) => {
          detailLines[bodyIndex] = wrapUntrustedWikiContent(
            [...drift, `Title: ${detail.title}`, "", body].join("\n"),
          );
          return detailLines.join("\n");
        };
        if (detail.name === "source" && verbatimSourceDoc(scene))
          return textResult(
            renderSourceWithinBudget(scene, effectiveMaxChars, exampleChainId, render, (body) =>
              wrapUntrustedWikiContent([...drift, compactSource(scene, body)].join("\n")),
            ),
          );
        return textResult(
          detail.name === "rows" && sceneTableSource(scene)
            ? renderRowsWithinBudget(scene, effectiveMaxChars, exampleChainId, render)
            : truncateAtLineBoundary(
                render(detail.content.trim()),
                effectiveMaxChars,
                exampleChainId,
              ),
        );
      }

      const trimmedChainId = chainId?.trim();
      let matchedChains: ChainSummary[] | undefined;

      if (trimmedChainId) {
        matchedChains = filterSceneChains(scene.chains, trimmedChainId);
        if (matchedChains.length === 0) {
          const available =
            scene.chains.length > 0
              ? scene.chains.map((c) => `- [${c.id}] ${c.title}`).join("\n")
              : "  - (none)";
          return textResult(
            [
              `Chain "${escapeUntrustedBoundaryTags(trimmedChainId)}" not found in scene "${scene.id}".`,
              "Available chains:",
              wrapUntrustedWikiContent(available),
              "Stop rule: Select a valid chainId from the list above, or call read_scene with detailLevel='chains'.",
            ].join("\n"),
            true,
          );
        }
      }

      const drift = await driftLines();
      const fm = scene.frontmatter;
      const lines: string[] = [
        `# ${scene.kind === "infrastructure" ? "Infrastructure" : "Scene"}: ${scene.id}`,
        `Schema: ${fm.schema} | Path: ${scene.relativePath} | DetailLevel: ${effectiveDetailLevel}`,
        `Confidence: ${fm.confidence !== undefined ? fm.confidence : "n/a"}${
          fm.confidenceBreakdown
            ? ` (architecture=${fm.confidenceBreakdown.architecture}, chain=${fm.confidenceBreakdown.chain}, config=${fm.confidenceBreakdown.config}, experiment=${fm.confidenceBreakdown.experiment})`
            : ""
        }`,
        `DependsOn (${fm.dependsOn.length}): ${fm.dependsOn.join(", ") || "none"}`,
        `Pending Confirmations Status: ${
          scene.hasPendingConfirmations ? `ACTIVE (${scene.pendingItems.length})` : "clean (none)"
        }`,
      ];

      if (scene.hasPendingConfirmations) {
        lines.push(
          "WARNING [PENDING CONFIRMATIONS]: NEVER treat items under Pending Confirmations / 待确认项 as verified facts. Verify every pending item directly against live code, config, or platform state before relying on it.",
        );
      }

      const resolvedRepoPaths = resolveSceneRepoLocalPaths(wiki, {
        reposDir: resolveEffectiveReposDir(),
      });
      const resolvedSourcePaths = resolveSceneSourceLocalPaths(wiki);
      const renderBody = (rowsContent?: string, sourceContent?: string) =>
        buildSceneUntrustedLines({
          rowsContent,
          sourceContent,
          wiki,
          scene,
          effectiveDetailLevel,
          includeDetails,
          matchedChains,
          trimmedChainId,
          resolvedRepoPaths,
          resolvedSourcePaths,
        });

      lines.push("");
      const bodyIndex = lines.length;
      lines.push("");

      if (!matchedChains && effectiveDetailLevel === "frontmatter") {
        lines.push("");
        lines.push(
          `[Frontmatter-only view — Markdown body omitted. Call read_scene("${scene.id}", { detailLevel: "chains" }) or pass chainId to inspect specific chains.]`,
        );
      }

      if (!compact) {
        lines.push("");
        lines.push("---");
        lines.push(
          `Next step (Step 3-5/5): Select only the task-relevant chain(s) from Section 3. If direct dependencies are needed, call get_relations("${scene.id}", { direction: "deps", depth: 1, visited: ["${scene.id}"] }). Then verify key assertions in the reported localPath repository checkouts (Assertion -> Live Evidence -> Verdict).`,
        );
        lines.push(
          "Stop rules: Stop expanding once evidence is sufficient; never treat Pending Confirmations as verified facts; retain verbatim source figures and units alongside any conversion (e.g. $250 million (2.5 亿美元)) and honor scopeNote qualifiers; wiki access is strictly read-only.",
        );
      }

      const render = (rows?: string, source?: string) => {
        lines[bodyIndex] = wrapUntrustedWikiContent(
          [...drift, ...renderBody(rows, source)].join("\n"),
        );
        return lines.join("\n");
      };
      if (
        !matchedChains &&
        includeDetails !== false &&
        effectiveDetailLevel !== "frontmatter" &&
        verbatimSourceDoc(scene)
      )
        return textResult(
          renderSourceWithinBudget(
            scene,
            effectiveMaxChars,
            exampleChainId,
            (source) => render(undefined, source),
            (body) => wrapUntrustedWikiContent([...drift, compactSource(scene, body)].join("\n")),
          ),
        );
      return textResult(
        includeDetails && effectiveDetailLevel !== "frontmatter" && sceneTableSource(scene)
          ? renderRowsWithinBudget(scene, effectiveMaxChars, exampleChainId, render)
          : truncateAtLineBoundary(render(), effectiveMaxChars, exampleChainId),
      );
    },
  );

  // 5. read_scenes (Batch Scene Reader — Single Envelope)
  server.registerTool(
    "read_scenes",
    {
      title: "Batch Read Scenes (Single Envelope)",
      description: compact
        ? "Batch-read 1-10 scenes in one envelope (default detailLevel='chains')."
        : "Step 2-3 of 5 (Progressive Consumption): Read 1 to 10 scenes/infrastructure entries in a SINGLE untrusted_wiki_content envelope without repeated wrapper overhead. Ideal when comparing 2-3 candidate scenes or reading a scene together with its direct dependencies.",
      inputSchema: {
        sceneIds: z
          .array(z.string().min(1))
          .min(1)
          .max(10)
          .describe(
            compact
              ? "1-10 <domainId>/<sceneId> IDs"
              : "1 to 10 canonical <domainId>/<sceneId> IDs to read in one batch",
          ),
        detailLevel: z
          .enum(["frontmatter", "chains", "full"])
          .optional()
          .describe(
            compact
              ? "'frontmatter' | 'chains' (default) | 'full'"
              : "Level of detail across batched scenes: 'frontmatter', 'chains' (default), or 'full'",
          ),
        maxChars: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            compact
              ? `Max combined chars (default: ${DEFAULT_READ_SCENE_MAX_CHARS})`
              : `Optional maximum character budget for the combined batch output (default: ${DEFAULT_READ_SCENE_MAX_CHARS})`,
          ),
        includeDetails: z
          .boolean()
          .optional()
          .describe(
            compact
              ? "Include sibling details"
              : "Include additional sibling Markdown files. Verbatim source is included by default and can be disabled with false.",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ sceneIds, detailLevel, maxChars, includeDetails }) => {
      const wiki = await resolveWiki();
      const effectiveDetailLevel = detailLevel ?? "chains";
      const effectiveMaxChars = maxChars ?? DEFAULT_READ_SCENE_MAX_CHARS;
      const effectiveReposDir = resolveEffectiveReposDir();

      const dedupedIds = Array.from(
        new Set(sceneIds.map((id) => toPosixPath(id.trim())).filter(Boolean)),
      );
      const foundScenes: SceneDoc[] = [];
      const missingIds: string[] = [];

      for (const id of dedupedIds) {
        const scene = wiki.scenes.get(id);
        if (scene) {
          foundScenes.push(scene);
        } else {
          missingIds.push(id);
        }
      }

      if (foundScenes.length === 0) {
        return textResult(
          [
            `None of the requested scenes were found: ${missingIds.map((m) => escapeUntrustedBoundaryTags(m)).join(", ")}.`,
            "Next step: Call discover_scenes to locate valid <domainId>/<sceneId> entries.",
            "Stop rule: On a miss, stop expanding and report the knowledge gap.",
          ].join("\n"),
          true,
        );
      }

      type BatchSceneStatus = "full" | "truncated" | "omitted_by_budget" | "not_found";
      const statusById = new Map<string, BatchSceneStatus>();
      for (const m of missingIds) {
        statusById.set(m, "not_found");
      }
      for (const s of foundScenes) {
        statusById.set(s.id, "omitted_by_budget");
      }

      const resolvedRepoPaths = resolveSceneRepoLocalPaths(wiki, {
        reposDir: effectiveReposDir,
      });
      const resolvedSourcePaths = resolveSceneSourceLocalPaths(wiki);

      const drift = await inspectSceneDrift(
        wiki,
        foundScenes.map((s) => s.id),
        { reposDir: effectiveReposDir },
      );
      const renderSceneBlock = (scene: SceneDoc, idx: number, sourceContent?: string) => {
        const fm = scene.frontmatter;
        const header = [
          `# [${idx + 1}/${foundScenes.length}] ${scene.kind === "infrastructure" ? "Infrastructure" : "Scene"}: ${scene.id}`,
          ...formatDrift(drift.get(scene.id)),
          `Schema: ${fm.schema} | Path: ${scene.relativePath} | Confidence: ${fm.confidence !== undefined ? fm.confidence : "n/a"} | DependsOn (${fm.dependsOn.length}): ${fm.dependsOn.join(", ") || "none"} | Pending: ${scene.hasPendingConfirmations ? `ACTIVE (${scene.pendingItems.length})` : "clean (none)"}`,
        ];
        const body = buildSceneUntrustedLines({
          sourceContent,
          wiki,
          scene,
          effectiveDetailLevel,
          includeDetails,
          resolvedRepoPaths,
          resolvedSourcePaths,
        });
        return [...header, ...body].join("\n");
      };

      const healthWarning = formatWikiHealthWarning(wiki);

      const renderBatchEnvelope = (
        statuses: Map<string, BatchSceneStatus>,
        blocks: string[],
        includedObjs: SceneDoc[],
      ): string => {
        const fullIds = foundScenes.filter((s) => statuses.get(s.id) === "full").map((s) => s.id);
        const truncatedIds = foundScenes
          .filter((s) => statuses.get(s.id) === "truncated")
          .map((s) => s.id);
        const omittedIds = foundScenes
          .filter((s) => statuses.get(s.id) === "omitted_by_budget")
          .map((s) => s.id);
        const includedCount = fullIds.length + truncatedIds.length;

        const envLines: string[] = [
          `Batch Scenes Included: ${includedCount}/${dedupedIds.length} (full=${fullIds.length}, truncated=${truncatedIds.length}, omitted_by_budget=${omittedIds.length}, not_found=${missingIds.length}) | DetailLevel: ${effectiveDetailLevel}`,
        ];
        if (healthWarning) {
          envLines.push(healthWarning);
        }
        envLines.push(`Scene Statuses (${dedupedIds.length}):`);
        for (const id of dedupedIds) {
          envLines.push(
            `  - ${escapeUntrustedBoundaryTags(id)}: status: ${statuses.get(id) ?? "not_found"}`,
          );
        }
        if (missingIds.length > 0) {
          envLines.push(
            `Missing Scenes (${missingIds.length}): ${missingIds.map((m) => escapeUntrustedBoundaryTags(m)).join(", ")}`,
          );
        }
        if (omittedIds.length > 0) {
          envLines.push(
            `Omitted by Budget (${omittedIds.length}): ${omittedIds.map((o) => escapeUntrustedBoundaryTags(o)).join(", ")} — call read_scene or read_scenes for omitted scene(s).`,
          );
        }
        if (includedObjs.some((s) => s.hasPendingConfirmations)) {
          envLines.push(
            "WARNING [PENDING CONFIRMATIONS]: One or more returned scenes contain active Pending Confirmations / 待确认项. NEVER treat those items as verified facts.",
          );
        }

        if (blocks.length > 0) {
          envLines.push("");
          envLines.push(wrapUntrustedWikiContent(blocks.join("\n\n================\n\n")));
        }

        const followUpHint =
          omittedIds.length > 0 || truncatedIds.length > 0
            ? `Remaining/truncated scenes due to maxChars=${effectiveMaxChars}: ${[...truncatedIds, ...omittedIds].map((x) => escapeUntrustedBoundaryTags(x)).join(", ")} — call read_scene (with detailLevel="chains" or chainId) on those IDs before assuming complete context.`
            : "";
        if (!compact) {
          envLines.push("");
          envLines.push("---");
          envLines.push(
            `Next step (Step 3-5/5): ${followUpHint ? `${followUpHint} ` : ""}Focus on the task-relevant chain(s), expand direct dependencies only if needed (visited: ${JSON.stringify(fullIds)}), and verify assertions directly in the reported localPath repository checkouts (Assertion -> Live Evidence -> Verdict).`,
          );
          envLines.push(
            "Stop rules: Stop expanding once evidence is sufficient; never treat Pending Confirmations as verified facts; wiki access is strictly read-only.",
          );
        } else if (followUpHint) {
          envLines.push("");
          envLines.push(followUpHint);
        }
        return envLines.join("\n");
      };

      if (
        includeDetails !== false &&
        effectiveDetailLevel !== "frontmatter" &&
        foundScenes.some((scene) => verbatimSourceDoc(scene))
      ) {
        const statuses = new Map(statusById);
        for (const scene of foundScenes) statuses.set(scene.id, "full");
        // Bound allocations when a batch contains multiple large source documents.
        const rawSize = foundScenes.reduce(
          (sum, scene) => sum + (verbatimSourceDoc(scene)?.text.length ?? 0),
          0,
        );
        if (rawSize <= effectiveMaxChars) {
          const full = renderBatchEnvelope(
            statuses,
            foundScenes.map((scene, i) => renderSceneBlock(scene, i)),
            foundScenes,
          );
          if (full.length <= effectiveMaxChars) return textResult(full);
        }
      }
      const includedBlocks: string[] = [];
      const includedSceneObjs: SceneDoc[] = [];

      for (let i = 0; i < foundScenes.length; i += 1) {
        const scene = foundScenes[i]!;
        const fullBlock = renderSceneBlock(scene, i);
        if (
          includeDetails !== false &&
          effectiveDetailLevel !== "frontmatter" &&
          verbatimSourceDoc(scene)
        ) {
          const statuses = new Map(statusById);
          const remaining = foundScenes.slice(i);
          // Reserve status lines, separators and follow-up instructions for all remaining scenes.
          for (const candidate of remaining) statuses.set(candidate.id, "truncated");
          const overhead = renderBatchEnvelope(
            statuses,
            [...includedBlocks, ...remaining.map(() => "")],
            [...includedSceneObjs, ...remaining],
          ).length;
          const share = Math.floor((effectiveMaxChars - overhead) / remaining.length);
          const escapedFull = escapeUntrustedBoundaryTags(fullBlock);
          if (escapedFull.length > share && share > 0) {
            const window = renderSourceWithinBudget(
              scene,
              share,
              scene.chains[0]?.id ?? "<id>",
              (source) => escapeUntrustedBoundaryTags(renderSceneBlock(scene, i, source)),
              (body) =>
                escapeUntrustedBoundaryTags(
                  [...formatDrift(drift.get(scene.id)), compactSource(scene, body)].join("\n"),
                ),
            );
            statusById.set(scene.id, "truncated");
            includedBlocks.push(window);
            includedSceneObjs.push(scene);
            continue;
          }
        }

        const trialFullStatuses = new Map(statusById);
        trialFullStatuses.set(scene.id, "full");
        const trialFullEnvelope = renderBatchEnvelope(
          trialFullStatuses,
          [...includedBlocks, fullBlock],
          [...includedSceneObjs, scene],
        );

        if (trialFullEnvelope.length <= effectiveMaxChars) {
          statusById.set(scene.id, "full");
          includedBlocks.push(fullBlock);
          includedSceneObjs.push(scene);
          continue;
        }

        // Cannot fit `fullBlock` completely — check whether a meaningful truncated prefix fits
        const truncNotice = `\n\n[TRUNCATED scene "${escapeUntrustedBoundaryTags(scene.id)}" at maxChars=${effectiveMaxChars} — call read_scene("${escapeUntrustedBoundaryTags(scene.id)}", { detailLevel: "chains" }) or pass chainId]`;
        const trialTruncStatuses = new Map(statusById);
        trialTruncStatuses.set(scene.id, "truncated");
        const baseTruncEnvelopeLen = renderBatchEnvelope(
          trialTruncStatuses,
          [...includedBlocks, truncNotice],
          [...includedSceneObjs, scene],
        ).length;

        const availChars = effectiveMaxChars - baseTruncEnvelopeLen;
        const minUsefulPrefix = includedBlocks.length === 0 ? 40 : 180;

        if (availChars >= minUsefulPrefix) {
          let lo = 0;
          let hi = Math.min(fullBlock.length, availChars);
          let bestPrefix = "";
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const rawSlice = fullBlock.slice(0, mid);
            const envCandidate = renderBatchEnvelope(
              trialTruncStatuses,
              [...includedBlocks, `${rawSlice}${truncNotice}`],
              [...includedSceneObjs, scene],
            );
            if (envCandidate.length <= effectiveMaxChars) {
              bestPrefix = rawSlice;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }

          const newlineIdx = bestPrefix.lastIndexOf("\n");
          const alignedPrefix =
            newlineIdx >= minUsefulPrefix
              ? bestPrefix.slice(0, newlineIdx).trimEnd()
              : bestPrefix.trimEnd();

          if (alignedPrefix.length >= minUsefulPrefix) {
            statusById.set(scene.id, "truncated");
            includedBlocks.push(`${alignedPrefix}${truncNotice}`);
            includedSceneObjs.push(scene);
          }
        }

        // Subsequent scenes remain `omitted_by_budget`
        break;
      }

      const rendered = renderBatchEnvelope(statusById, includedBlocks, includedSceneObjs);
      const exampleChainId = foundScenes[0]?.chains[0]?.id ?? "<id>";
      const finalText =
        rendered.length <= effectiveMaxChars
          ? rendered
          : truncateAtLineBoundary(rendered, effectiveMaxChars, exampleChainId);
      return textResult(finalText);
    },
  );
}
