import path from "node:path";
import process from "node:process";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  discoverDomains,
  discoverScenes,
  evaluateLiveRouteCoverage,
  inspectSceneDrift,
  loadWiki,
  MAX_ROUTE_EVIDENCE_REQUESTS,
  type LoadedWiki,
  type RelationsDirection,
  toPosixPath,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { createWikiCache, type WikiMcpCacheStats } from "./cache-fingerprint.js";
import { escapeUntrustedBoundaryTags, wrapUntrustedWikiContent } from "./content-safety.js";
import {
  formatDomainDiscoveryLine,
  formatDrift,
  formatRouteCoverageReport,
  formatSceneCatalogLine,
  formatSceneDiscoveryLine,
  formatWikiHealthWarning,
} from "./formatters.js";
import { registerInspectionTools } from "./inspection-tools.js";
import {
  detectWikiMcpCapabilities,
  type McpToolName,
  type McpToolProfile,
  parseMcpToolProfile,
  resolveMcpToolPlan,
  type WikiMcpCapabilities,
} from "./profiles.js";
import { registerReadTools } from "./read-tools.js";
import { registerPdfTools } from "./pdf-tools.js";
import { registerTableTools } from "./table-tools.js";
import { createSqlCache, registerSqlTool } from "./sql-tools.js";
import { READ_ONLY_ANNOTATIONS, textResult } from "./tool-result.js";

export { computeWikiFingerprint, type WikiMcpCacheStats } from "./cache-fingerprint.js";
export { DEFAULT_READ_SCENE_MAX_CHARS, wrapUntrustedWikiContent } from "./content-safety.js";
export { allocateSceneAnchorHandles, formatRouteCoverageReport } from "./formatters.js";

export const MCP_PACKAGE_VERSION = "0.8.2";

export interface WikiMcpServerOptions {
  wikiDir: string;
  wiki?: LoadedWiki;
  reposDir?: string;
  profile?: McpToolProfile;
  capabilities?: WikiMcpCapabilities;
}

export type WikiMcpServer = McpServer & {
  getCacheStats: () => WikiMcpCacheStats;
  invalidateCache: () => void;
  resolvedProfile: McpToolProfile;
  enabledTools: ReadonlySet<McpToolName>;
};

export const PROGRESSIVE_CONSUMPTION_INSTRUCTIONS = [
  "Open LiveX Wiki MCP Server (strictly read-only).",
  "Mandatory Consumption & Token-Efficiency Protocol:",
  "For large tabular scenes use query_table_rows or read_scene with rowQuery or rowRange.",
  "Use query_wiki_sql for multi-hop ledgers, multi-voucher counts and sums, cross-table CSV/TSV joins or differences, and global aggregation. Verify final quotes and pages with verify_citations.",
  "1. Query Wiki BEFORE Grepping Code: Always call discover_domains / discover_scenes FIRST before scanning codebases with rg, grep, or broad file searches.",
  '2. Short Keyword Queries & Claim Decomposition: Pass 1-3 core domain, feature, or code-symbol keywords to query (e.g. "高超音速", "settings_api", "check-in"), NEVER full natural-language sentences. For multi-claim or multi-report audits, pass one focused sub-query per required claim/entity in queries: [...] (e.g. ["AX-12 throughput", "AX-12 power draw", "BX-24 throughput"]) rather than concatenating unrelated claims into one string.',
  "3. Catalog Overview Fast-Path (Stop Early!): When the user asks what domains/scenes the wiki covers, discover_domains() + discover_scenes() ALREADY gives the complete catalog — summarize directly and DO NOT call read_scene on every scene!",
  "4. Tier-0 Route Gate: For factual/report questions, call evaluate_route_coverage once. Always parse file, report, page and modality references into requests: [...]. Attach pages, everyPage, modalities and visualHint to each item. Use queries for claim-decomposed discovery. Decision fast_path => answer from the listed scenes/evidence handles; escalate_to_agent => coverage checks scene metadata/anchors only, so search verbatim pages/table_rows via query_wiki_sql (when present) and verify live sources BEFORE concluding gaps are absent.",
  "5. Targeted Deep Read & Local Checkout Paths: Call read_scene (or batch read_scenes for 2-10 scenes) ONLY on the 1-3 task-relevant scenes; use chainId or detailName (sibling detail doc, from matchedChains/matchedDetails) to read just the pinpointed part. Expand direct dependsOn via get_relations (with a visited list and bounded depth), and use the reported localPath on Repositories/Sources to verify exact files (Assertion -> Live Evidence -> Verdict; never blind-crawl parent directories like '..' or drive roots!).",
  "6. Baseline Drift & Diff-Impact Fast-Path: Whenever checking what changed since the wiki's baseline commitIds, repository freshness, or direct/indirect scene blast radius, call analyze_diff_impact FIRST in 1 deterministic call instead of manually looping git rev-parse/git log across repositories.",
  "Citation & Verbatim Numeric/Unit Guardrail: Cite evidence with the exact [handle] labels (e.g. [FIG-1], [SEC-2]), assetId, and pageRange verbatim, and preserve every scopeNote qualifier — never broaden a figure/section claim beyond its scopeNote. Whenever citing financial, engineering, or statistical numbers across unit systems (e.g. million/billion -> 亿/万), ALWAYS retain the verbatim source figure and unit alongside any conversion (e.g. $250 million (2.5 亿美元); 1,000 million = 1 billion = 10 亿) so 10x unit slips never occur silently.",
  "Hard Stop Rules: stop expanding once evidence is sufficient or on cycle/miss; NEVER treat Pending Confirmations (待确认项) as verified facts; NEVER infer 'no impact' when sources are unreachable or anchors are broken.",
].join("\n");

const relationInputs = {
  expandRelations: z.boolean().optional(),
  relationDirection: z.enum(["both", "deps", "dependents", "undirected"]).optional(),
  relationDepth: z.number().int().min(1).max(4).optional(),
  relationSeedTopK: z.number().int().min(1).max(5).optional(),
};
function expansion(input: {
  expandRelations?: boolean;
  relationDepth?: number;
  relationDirection?: RelationsDirection;
  relationSeedTopK?: number;
}) {
  return input.expandRelations
    ? {
        depth: input.relationDepth ?? 2,
        seedTopK: input.relationSeedTopK,
        direction: input.relationDirection,
      }
    : undefined;
}

const QUERIES_INPUT_SCHEMA = z
  .array(z.string().min(1))
  .max(12)
  .optional()
  .describe(
    'Optional claim-decomposed sub-queries fused via Reciprocal Rank Fusion — pass one focused sub-query per required claim/entity (e.g. ["AX-12 throughput", "AX-12 power draw", "BX-24 throughput"]) rather than concatenating unrelated claims into one string',
  );

const mcpPage = z.number().int().min(1).max(1_000_000);
const mcpPageRange = z
  .strictObject({ start: mcpPage, end: mcpPage })
  .refine(({ start, end }) => start <= end, "Page range start must be <= end");
const McpRouteEvidenceRequestSchema = z
  .strictObject({
    source: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Exact verbatim relative file path or filename from the user prompt — preserve every character, CJK/Latin spacing, punctuation, and brackets verbatim without normalizing spaces (e.g. keep '第 3 期 Report.pdf' with spaces intact, never collapse to '第3期 Report.pdf').",
      ),
    sceneId: z.string().min(1).optional().describe("Canonical domainId/sceneId from the catalog"),
    target: z.string().min(1).optional().describe("Non-file entity or report edition designator"),
    pages: z
      .array(z.union([mcpPage, mcpPageRange]))
      .optional()
      .describe(
        "1-based physical pages: use integers for discrete pages (e.g. [1, 3] = page 1 AND page 3) and {start, end} objects for contiguous ranges (e.g. [{start: 1, end: 10}] = pages 1 through 10). Never write [1, 10] when you mean pages 1..10!",
      ),
    everyPage: z
      .boolean()
      .optional()
      .describe(
        "Set true ONLY when every page in the document or {start, end} range must contain the modality ('on every page', 'each of pages A-B', '逐页', '每页'). Leave false/omitted when searching for a figure anywhere within a {start, end} range ('anywhere on pages A-B').",
      ),
    modalities: z
      .array(z.enum(["figure", "table", "section", "code"]))
      .optional()
      .describe("Required evidence modalities for this item"),
    visualHint: z
      .string()
      .min(1)
      .optional()
      .describe("Figure, table or section qualifier, such as a chart title or unit"),
  })
  .refine(
    (req) => Boolean(req.sceneId?.trim() || req.source?.trim() || req.target?.trim()),
    "Each request must specify a non-empty source, sceneId, or target",
  );

const LIMIT_INPUT_SCHEMA = z
  .number()
  .int()
  .positive()
  .max(100)
  .optional()
  .describe("Optional maximum number of results to return (1-100)");

function describeQueryLabel(query?: string, queries?: string[]): string | undefined {
  const parts = [query?.trim(), ...(queries ?? []).map((q) => q.trim())].filter((p): p is string =>
    Boolean(p),
  );
  return parts.length > 0 ? parts.join(" | ") : undefined;
}

const COMPACT_QUERIES_INPUT_SCHEMA = z
  .array(z.string().min(1))
  .max(12)
  .optional()
  .describe("Sub-queries fused via RRF");

const COMPACT_ROUTE_REQUEST_SCHEMA = z
  .strictObject({
    source: z.string().min(1).optional(),
    sceneId: z.string().min(1).optional(),
    target: z.string().min(1).optional(),
    pages: z.array(z.union([mcpPage, mcpPageRange])).optional(),
    everyPage: z.boolean().optional(),
    modalities: z.array(z.enum(["figure", "table", "section", "code"])).optional(),
    visualHint: z.string().min(1).optional(),
  })
  .refine(
    (req) => Boolean(req.sceneId?.trim() || req.source?.trim() || req.target?.trim()),
    "Each request must specify a non-empty source, sceneId, or target",
  );

export function createWikiMcpServer(options: WikiMcpServerOptions): WikiMcpServer {
  const resolvedWikiDir = path.resolve(options.wikiDir);
  const effectiveProfile: McpToolProfile = options.profile ?? "full";
  const capabilities =
    options.capabilities ?? (options.wiki ? detectWikiMcpCapabilities(options.wiki) : undefined);
  const plan = resolveMcpToolPlan(
    effectiveProfile,
    capabilities,
    PROGRESSIVE_CONSUMPTION_INSTRUCTIONS,
  );
  const compact = plan.compact;
  const hasCorpusCaps = Boolean(
    capabilities &&
      (capabilities.hasPages || capabilities.hasTables || capabilities.hasEvidenceSources),
  );
  const hasRepoCaps = Boolean(capabilities?.hasRepositories);

  const sqlCache = createSqlCache();
  const { resolveWiki, getCacheStats, invalidateCache } = createWikiCache(
    resolvedWikiDir,
    options,
    sqlCache.clear,
  );

  function resolveEffectiveReposDir(explicitReposDir?: string): string | undefined {
    const raw =
      explicitReposDir?.trim() ||
      options.reposDir?.trim() ||
      process.env.OLW_REPOS_DIR?.trim() ||
      undefined;
    return raw ? path.resolve(raw) : undefined;
  }

  const server = new McpServer(
    {
      name: "open-livex-wiki",
      version: MCP_PACKAGE_VERSION,
    },
    {
      capabilities: {
        resources: {},
      },
      instructions: `${plan.instructions}\nWiki Root: ${toPosixPath(resolvedWikiDir)}`,
    },
  );

  // Read-only catalog resource so MCP clients calling resources/list or resources/templates/list never hit -32601
  server.registerResource(
    "wiki-catalog",
    "livex://catalog",
    {
      title: "LiveX Wiki Catalog Overview",
      description:
        "Compact read-only domain and scene catalog for this LiveX Wiki (use discover_domains / discover_scenes for filtered queries).",
      mimeType: "text/plain",
    },
    async (uri) => {
      const wiki = await resolveWiki();
      const domains = discoverDomains(wiki);
      const scenes = discoverScenes(wiki);
      const payload = [
        `Wiki: ${wiki.config.name}`,
        `Domains (${domains.length}):`,
        ...domains.map((d) => formatDomainDiscoveryLine(d)),
        "",
        `Scenes & Infrastructure (${scenes.length}):`,
        ...scenes.map((s) => formatSceneDiscoveryLine(s)),
      ].join("\n");
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: wrapUntrustedWikiContent(payload),
          },
        ],
      };
    },
  );

  // 1. discover_domains (Level-1 Discovery)
  server.registerTool(
    "discover_domains",
    {
      title: "Discover Domains (Level-1)",
      description: compact
        ? "List wiki domains (1 line each) with aliases, scene counts, and summaries. Pass 1-3 short keywords."
        : "Step 1 of 5 (Progressive Consumption): Return a compact 1-line-per-domain overview with aliases, scene counts, and summaries. Always query here BEFORE grepping codebases; pass 1-3 short keywords when filtering.",
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe(
            compact
              ? "1-3 short keywords"
              : "Optional 1-3 short domain, feature, or code-symbol keywords (never full sentences)",
          ),
        includeInfrastructure: z
          .boolean()
          .optional()
          .describe(
            compact
              ? "Include infra domains (default: true)"
              : "Whether to include shared infrastructure domains (default: true)",
          ),
        queries: compact ? COMPACT_QUERIES_INPUT_SCHEMA : QUERIES_INPUT_SCHEMA,
        limit: compact ? z.number().int().positive().max(100).optional() : LIMIT_INPUT_SCHEMA,
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ query, includeInfrastructure, queries, limit }) => {
      const wiki = await resolveWiki();
      const domains = discoverDomains(wiki, { query, queries, includeInfrastructure, limit });
      const trimmedQuery = describeQueryLabel(query, queries);

      const lines: string[] = [`Domains matched: ${domains.length}/${wiki.domains.size}`];
      const healthWarning = formatWikiHealthWarning(wiki);
      if (healthWarning) {
        lines.push(healthWarning);
      }

      if (domains.length === 0) {
        const allDomains = trimmedQuery ? discoverDomains(wiki, { includeInfrastructure }) : [];
        if (trimmedQuery && allDomains.length > 0) {
          const safeQuery = escapeUntrustedBoundaryTags(trimmedQuery);
          lines.push(
            `0 matches for "${safeQuery}". Available domains in this wiki (${allDomains.length}):`,
          );
          const fallbackLines: string[] = [
            `Wiki: ${wiki.config.name}`,
            ...allDomains.map((d) => formatDomainDiscoveryLine(d)),
          ];
          lines.push("");
          lines.push(wrapUntrustedWikiContent(fallbackLines.join("\n")));
          if (!compact) {
            lines.push("");
            lines.push(
              "Next step (Step 2/5): Select a relevant domain from the list above and call discover_scenes(domainId) with a shorter 1-3 keyword query, or stop and report a knowledge gap if none covers the topic.",
            );
          }
        } else {
          lines.push(wrapUntrustedWikiContent(`Wiki: ${wiki.config.name}\n(no matching domains)`));
          lines.push("No matching domains found.");
          if (!compact) {
            lines.push(
              "Stop rule: Report a knowledge gap if no domain covers the target query rather than guessing.",
            );
          }
        }
      } else {
        const domainLines: string[] = [
          `Wiki: ${wiki.config.name}`,
          ...domains.map((d) => formatDomainDiscoveryLine(d)),
        ];
        lines.push("");
        lines.push(wrapUntrustedWikiContent(domainLines.join("\n")));
        if (!compact) {
          lines.push("");
          lines.push(
            "Next step (Step 2/5): Call discover_scenes(domainId) for the candidate domain(s). If answering a catalog/overview question, summarize from discover_domains + discover_scenes and stop without calling read_scene on every scene.",
          );
          lines.push(
            "Stop rules: Do not expand unrelated domains; wiki access is strictly read-only.",
          );
        }
      }

      return textResult(lines.join("\n"));
    },
  );

  // 2. discover_scenes (Level-2 Discovery)
  const DEFAULT_INLINE_ANCHOR_SCENE_LIMIT = 8;
  server.registerTool(
    "discover_scenes",
    {
      title: "Discover Scenes (Level-2)",
      description: compact
        ? hasRepoCaps
          ? "Search scenes/infrastructure by 1-3 short keywords or domainId (pass limit=5-8); returns declared code anchors (repo:file#symbol) and dependsOn targets."
          : "List scenes/infrastructure by domainId or 1-3 short keywords (view='catalog' for compact 1-line entries)."
        : "Step 2 of 5 (Progressive Consumption): List scenes and/or shared infrastructure entries for candidate domain(s) or a concise 1-3 keyword query, with inline code anchors and dependsOn targets on focused matches.",
      inputSchema: {
        ...relationInputs,
        domainId: z
          .string()
          .optional()
          .describe(compact ? "Filter by domainId" : "Filter by kebab-case domainId"),
        query: z
          .string()
          .optional()
          .describe(
            compact
              ? "1-3 short keywords/symbols"
              : "Optional 1-3 short keyword, alias, repository, or symbol filter (never full sentences)",
          ),
        kind: z
          .enum(["scene", "infrastructure", "all"])
          .optional()
          .describe(
            compact
              ? "scene | infrastructure | all"
              : "Filter by entry kind: scene, infrastructure, or all (default: all)",
          ),
        queries: compact ? COMPACT_QUERIES_INPUT_SCHEMA : QUERIES_INPUT_SCHEMA,
        view: z
          .enum(["full", "catalog"])
          .optional()
          .describe(
            compact
              ? hasRepoCaps
                ? "'full' (default, summaries & anchors) | 'catalog' (compact 1-line)"
                : "'full' (default) | 'catalog'"
              : "Output view: 'full' (default) or 'catalog' (compact 1-line-per-scene catalog, up to 500 scenes)",
          ),
        includeAnchors: z
          .boolean()
          .optional()
          .describe(
            compact
              ? "Include inline code anchors & deps (default: true when <= 8 matches)"
              : "Include compact inline code anchors (repo:file#symbol) and dependsOn scene IDs on matched scenes (default: true when <= 8 scenes match)",
          ),
        limit: z.number().int().positive().max(500).optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ domainId, query, kind, queries, view, includeAnchors, limit, ...relations }) => {
      if (view !== "catalog" && limit !== undefined && limit > 100)
        return textResult("Full discovery limit must be at most 100.", true);
      const wiki = await resolveWiki();
      const scenes = discoverScenes(wiki, {
        domainId,
        query,
        queries,
        kind,
        limit: limit ?? (view === "catalog" ? 500 : undefined),
        expandRelations: expansion(relations),
      });
      const trimmedDomain = domainId?.trim();
      const trimmedQuery = describeQueryLabel(query, queries);
      const shouldIncludeAnchors =
        includeAnchors ?? scenes.length <= DEFAULT_INLINE_ANCHOR_SCENE_LIMIT;

      const lines: string[] = [
        `Scenes matched: ${scenes.length}/${wiki.scenes.size}${trimmedDomain ? ` (domain: ${escapeUntrustedBoundaryTags(trimmedDomain)})` : ""}`,
      ];
      const healthWarning = formatWikiHealthWarning(wiki);
      if (healthWarning) {
        lines.push(healthWarning);
      }

      async function renderMatches(matches: typeof scenes, include: boolean) {
        const drift =
          matches.length <= DEFAULT_INLINE_ANCHOR_SCENE_LIMIT
            ? await inspectSceneDrift(
                wiki,
                matches.map((s) => s.id),
                { reposDir: resolveEffectiveReposDir() },
              )
            : undefined;
        return matches.map((s) => {
          const sceneDoc = wiki.scenes.get(s.id)!;
          const line =
            view === "catalog"
              ? formatSceneCatalogLine(sceneDoc, include)
              : formatSceneDiscoveryLine(s, { sceneDoc, includeAnchors: include });
          return [line, ...formatDrift(drift?.get(s.id))].join(
            view === "catalog" ? " | " : "\n    ",
          );
        });
      }
      if (view === "catalog")
        return textResult(
          [
            ...lines,
            wrapUntrustedWikiContent(
              (await renderMatches(scenes, shouldIncludeAnchors)).join("\n"),
            ),
          ].join("\n"),
        );
      if (scenes.length === 0) {
        if (trimmedDomain && trimmedQuery && wiki.domains.has(trimmedDomain)) {
          const domainScenes = discoverScenes(wiki, { domainId: trimmedDomain, kind });
          if (domainScenes.length > 0) {
            const includeFallbackAnchors =
              includeAnchors ?? domainScenes.length <= DEFAULT_INLINE_ANCHOR_SCENE_LIMIT;
            lines.push(
              `0 matches in domain "${escapeUntrustedBoundaryTags(trimmedDomain)}" for "${escapeUntrustedBoundaryTags(trimmedQuery)}". Scenes in this domain (${domainScenes.length}):`,
            );
            const fallbackSceneLines = [
              `Wiki: ${wiki.config.name}`,
              ...(await renderMatches(domainScenes, includeFallbackAnchors)),
            ];
            lines.push("");
            lines.push(wrapUntrustedWikiContent(fallbackSceneLines.join("\n")));
            if (!compact) {
              lines.push("");
              lines.push(
                "Next step: Pick 1-3 relevant scenes from the list above (or try another domain), or stop and report a knowledge gap if the feature is uncovered.",
              );
            }
            return textResult(lines.join("\n"));
          }
        } else if (!trimmedDomain && trimmedQuery && wiki.domains.size > 0) {
          const allDomains = discoverDomains(wiki);
          lines.push(
            `0 matches for "${escapeUntrustedBoundaryTags(trimmedQuery)}". Available domains in this wiki (${allDomains.length}):`,
          );
          const fallbackDomainLines = [
            `Wiki: ${wiki.config.name}`,
            ...allDomains.map((d) => formatDomainDiscoveryLine(d)),
          ];
          lines.push("");
          lines.push(wrapUntrustedWikiContent(fallbackDomainLines.join("\n")));
          if (!compact) {
            lines.push("");
            lines.push(
              "Next step: Retry with 1-3 shorter keywords or call discover_scenes(domainId) on a candidate domain; if still absent, stop and report a knowledge gap.",
            );
          }
          return textResult(lines.join("\n"));
        }

        lines.push(wrapUntrustedWikiContent(`Wiki: ${wiki.config.name}\n(no matching scenes)`));
        lines.push("No matching scenes found.");
        if (!compact) {
          lines.push(
            "Stop rule: On a miss, stop expanding and report the knowledge gap instead of fabricating facts.",
          );
        }
      } else {
        const sceneLines: string[] = [
          `Wiki: ${wiki.config.name}`,
          ...(await renderMatches(scenes, shouldIncludeAnchors)),
        ];
        lines.push("");
        lines.push(wrapUntrustedWikiContent(sceneLines.join("\n")));
        if (!compact) {
          lines.push("");
          lines.push(
            "Next step (Step 2-3/5): If answering a catalog/overview question, stop here. For implementation/QA, call read_scene or read_scenes ONLY on the 1-3 relevant scenes (and read_domain if boundary verification is needed).",
          );
          lines.push(
            "Stop rules: Only open scenes directly relevant to the task; stop expanding once evidence is sufficient.",
          );
        }
      }

      return textResult(lines.join("\n"));
    },
  );

  registerReadTools(server, resolveWiki, resolveEffectiveReposDir, plan);
  if (plan.tools.has("query_table_rows")) {
    registerTableTools(server, resolveWiki, plan);
  }
  if (plan.tools.has("query_wiki_sql")) {
    registerSqlTool(server, async () => sqlCache.get(await resolveWiki()), plan);
  }
  server.server.onclose = () => sqlCache.clear();
  if (plan.tools.has("render_pdf_page")) {
    registerPdfTools(server, resolveWiki);
  }
  registerInspectionTools(server, resolveWiki, resolveEffectiveReposDir, plan);

  // 9. evaluate_route_coverage (Tier-0 fast_path vs escalate_to_agent gate)
  if (plan.tools.has("evaluate_route_coverage")) {
    const coverageSchema = {
      ...relationInputs,
      query: z
        .string()
        .min(1)
        .optional()
        .describe(
          compact ? "Question or short keywords" : "The user question or short keyword query",
        ),
      ...(plan.includeCoverageRequestsSchema
        ? {
            requests: z
              .array(compact ? COMPACT_ROUTE_REQUEST_SCHEMA : McpRouteEvidenceRequestSchema)
              .max(MAX_ROUTE_EVIDENCE_REQUESTS)
              .optional()
              .describe(
                compact
                  ? "Structured evidence requests ({ source|sceneId|target, pages, everyPage, modalities })"
                  : "Preferred LLM-parsed evidence requests. Supply the exact file, scene or entity, physical pages, everyPage and modalities for each item.",
              ),
          }
        : {}),
      queries: compact
        ? COMPACT_QUERIES_INPUT_SCHEMA
        : z
            .array(z.string().min(1))
            .optional()
            .describe(
              'Optional claim-decomposed sub-queries for RRF discovery — pass one focused sub-query per required claim/entity (e.g. ["AX-12 throughput", "AX-12 power draw", "BX-24 throughput"]) rather than bundling unrelated claims into one string',
            ),
      targets: z
        .array(z.string().min(1))
        .optional()
        .describe(
          compact
            ? "Required target entities"
            : "Optional explicit target entities that MUST be covered (designators auto-extracted from query)",
        ),
      requireModality: z
        .array(z.enum(["figure", "table", "section", "code"]))
        .optional()
        .describe(
          compact ? "Required modalities" : "Optional evidence modalities the answer requires",
        ),
      domainId: z
        .string()
        .optional()
        .describe(compact ? "Optional domainId" : "Optional kebab-case domainId filter"),
      topK: z
        .number()
        .int()
        .positive()
        .max(50)
        .optional()
        .describe(
          compact
            ? "Candidate limit (1-50)"
            : "Optional number of candidate scenes to inspect (default: max(8, 2x targets))",
        ),
      minConfidence: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe(
          compact
            ? "Min confidence (default: 0.7)"
            : "Minimum trusted scene confidence (default: 0.7)",
        ),
    };

    server.registerTool(
      "evaluate_route_coverage",
      {
        title: "Evaluate Route Coverage (Tier-0 Gate)",
        description: compact
          ? hasCorpusCaps
            ? "Check scene-level metadata/anchor coverage (not full pages/table_rows); returns fast_path or escalate_to_agent (search pages/table_rows via query_wiki_sql before concluding absent)."
            : "Check scene-level metadata/anchor coverage for target entities; returns fast_path or escalate_to_agent (verify live sources before concluding absent)."
          : "Deterministic Tier-0 gate: checks whether scene metadata and anchors cover every target entity/designator and required target-x-section evidence modality (figure/table/section/code) at sufficient confidence. Always populate requests: [...] using your language understanding when the user references files, reports, pages, or visual modalities. For multi-claim or multi-report audits, pass one focused sub-query per required claim/entity in queries: [...]. Returns Decision fast_path (answer from wiki with cited [handles] and verbatim source figures/units) or escalate_to_agent (search verbatim pages/table_rows via query_wiki_sql when present and investigate live sources before concluding gaps are absent).",
        inputSchema: coverageSchema,
        annotations: READ_ONLY_ANNOTATIONS,
      },
      async ({
        query,
        queries,
        targets,
        requests,
        requireModality,
        domainId,
        topK,
        minConfidence,
        ...relations
      }) => {
        if (!query?.trim() && !requests?.length)
          return textResult("Provide either query or a non-empty requests array.", true);
        const wiki = await resolveWiki();
        const trimmedDomain = domainId?.trim();
        try {
          const result = await evaluateLiveRouteCoverage(
            wiki,
            {
              expandRelations: expansion(relations),
              query,
              requests,
              ...(queries && queries.length > 0 ? { queries } : {}),
              ...(targets && targets.length > 0 ? { targets } : {}),
              ...(requireModality && requireModality.length > 0 ? { requireModality } : {}),
              ...(trimmedDomain ? { domainId: trimmedDomain } : {}),
              ...(topK !== undefined ? { topK } : {}),
              ...(minConfidence !== undefined ? { minConfidence } : {}),
            },
            { reposDir: resolveEffectiveReposDir() },
          );

          let hasFullTextCorpus = false;
          if (result.decision === "escalate_to_agent") {
            const liveCaps = detectWikiMcpCapabilities(wiki);
            hasFullTextCorpus = liveCaps.hasPages || liveCaps.hasTables;
          }
          const report = formatRouteCoverageReport(
            result,
            requests?.length,
            compact,
            hasFullTextCorpus,
          );
          const healthWarning = formatWikiHealthWarning(wiki);
          return textResult(healthWarning ? `${healthWarning}\n${report}` : report);
        } catch (err) {
          if (!(err instanceof Error)) throw err;
          return textResult(err.message, true);
        }
      },
    );
  }

  return Object.assign(server, {
    getCacheStats,
    invalidateCache,
    resolvedProfile: plan.profile,
    enabledTools: plan.tools,
  });
}

export async function startWikiMcpStdioServer(
  options: WikiMcpServerOptions,
): Promise<WikiMcpServer> {
  const effectiveProfile =
    options.profile ?? parseMcpToolProfile(process.env.OLW_MCP_PROFILE) ?? "auto";
  let preloadedWiki = options.wiki;
  let capabilities = options.capabilities;
  if (effectiveProfile === "auto" && !capabilities) {
    preloadedWiki =
      preloadedWiki ?? (await loadWiki(path.resolve(options.wikiDir), { strict: false }));
    capabilities = detectWikiMcpCapabilities(preloadedWiki);
  }
  const server = createWikiMcpServer({
    ...options,
    ...(preloadedWiki ? { wiki: preloadedWiki } : {}),
    profile: effectiveProfile,
    ...(capabilities ? { capabilities } : {}),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}
