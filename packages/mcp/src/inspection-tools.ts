import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  analyzeDiffImpact,
  traceReferences,
  verifyEvidenceCitations,
  getRelations,
  type LoadedWiki,
  validateWiki,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { formatDiffImpact, formatRelations, formatValidation } from "./formatters.js";
import { READ_ONLY_ANNOTATIONS, textResult } from "./tool-result.js";

export function registerInspectionTools(
  server: McpServer,
  resolveWiki: () => Promise<LoadedWiki>,
  resolveEffectiveReposDir: (reposDir?: string) => string | undefined,
): void {
  const strings = z.array(z.string());
  server.registerTool(
    "trace_references",
    {
      title: "Trace document references",
      description:
        "Follow scoped reference codes across documents, including groups omitted from the dependency graph. Domain filters seed discovery only.",
      inputSchema: {
        query: z.string().optional(),
        queries: strings.optional(),
        domainId: z.string().optional(),
        seedSceneIds: strings.optional(),
        codes: strings.optional(),
        includeAllTerminals: z.boolean().optional(),
        seedTopK: z.number().int().positive().optional(),
        maxSteps: z.number().int().nonnegative().optional(),
        limit: z.number().int().positive().optional(),
        scopeMode: z.enum(["auto", "series-year", "global"]).optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (opts) => textResult(JSON.stringify(traceReferences(await resolveWiki(), opts))),
  );
  server.registerTool(
    "verify_citations",
    {
      title: "Verify evidence citations",
      description:
        "Verify contiguous verbatim quotes against exact scenes and physical pages. Pass { sceneId, page, quote } or { ref: '<scene_id>#p<page_no>' | '<domainId>:<page_no>' | '[HANDLE]', quote }.",
      inputSchema: {
        citations: z.array(
          z.object({
            ref: z.string().optional(),
            sceneId: z.string().optional(),
            handle: z.string().optional(),
            page: z
              .number()
              .int()
              .min(1)
              .max(1_000_000)
              .optional()
              .describe("1-based physical page number when paired with sceneId or handle"),
            quote: z.string().optional(),
          }),
        ),
        allowedSceneIds: strings.optional(),
        requiredSceneGroups: z.array(strings).optional(),
        requireQuote: z.boolean().optional(),
        normalizeWhitespace: z.boolean().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ citations, ...options }) =>
      textResult(JSON.stringify(verifyEvidenceCitations(await resolveWiki(), citations, options))),
  );

  // 6. get_relations
  server.registerTool(
    "get_relations",
    {
      title: "Get Scene Relations",
      description:
        "Step 4 of 5 (Progressive Consumption): Query direct dependencies (dependsOn) and/or reverse dependents with bounded depth and visited cycle guard. Never traverse the full graph blindly.",
      inputSchema: {
        sceneId: z.string().min(1).describe("Canonical scene ID (<domainId>/<sceneId>)"),
        direction: z
          .enum(["both", "deps", "dependents", "undirected"])
          .optional()
          .describe("Traversal direction: both, deps, dependents, or undirected (default: both)"),
        depth: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe("Maximum hop depth (default: 1, max: 5)"),
        visited: z
          .array(z.string())
          .optional()
          .describe("Previously visited scene IDs to avoid cycles and duplicate expansion"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ sceneId, direction, depth, visited }) => {
      const wiki = await resolveWiki();
      const result = getRelations(wiki, sceneId, { direction, depth, visited });

      if (!result.exists) {
        return textResult(
          [
            `Scene "${result.target}" not found in wiki.`,
            "Stop rule: On a miss, stop expanding and report the knowledge gap.",
          ].join("\n"),
          true,
        );
      }

      return textResult(formatRelations(result));
    },
  );

  // 7. validate_wiki
  server.registerTool(
    "validate_wiki",
    {
      title: "Validate Wiki Contracts",
      description:
        "Run deterministic OKF structural, schema, required Markdown section, dependency graph, and optional live code anchor validation.",
      inputSchema: {
        strict: z
          .boolean()
          .optional()
          .describe("Treat warnings as validation failures (default: false)"),
        checkAnchors: z
          .boolean()
          .optional()
          .describe("Verify declared file/symbol anchors against local checkouts (default: false)"),
        reposDir: z
          .string()
          .optional()
          .describe(
            "Optional base directory containing local repository checkouts (defaults to OLW_REPOS_DIR)",
          ),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ strict, checkAnchors, reposDir }) => {
      const wiki = await resolveWiki();
      const result = await validateWiki(wiki, {
        strict,
        checkAnchors,
        reposDir: resolveEffectiveReposDir(reposDir),
      });

      return textResult(formatValidation(result, wiki));
    },
  );

  // 8. analyze_diff_impact
  server.registerTool(
    "analyze_diff_impact",
    {
      title: "Analyze Diff Impact",
      description:
        "Compare pinned commitId values in scene frontmatter against live repository HEAD (or targetRef) to detect stale scenes, broken anchors, and 1-hop dependent scenes.",
      inputSchema: {
        reposDir: z
          .string()
          .optional()
          .describe(
            "Base directory containing local source repository checkouts (defaults to OLW_REPOS_DIR)",
          ),
        targetRef: z
          .string()
          .optional()
          .describe("Target Git ref to compare against pinned commitId (default: HEAD)"),
        includeDependents: z
          .boolean()
          .optional()
          .describe("Include 1-hop reverse dependent scenes (default: true)"),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ reposDir, targetRef, includeDependents }) => {
      const wiki = await resolveWiki();
      const result = await analyzeDiffImpact(wiki, {
        reposDir: resolveEffectiveReposDir(reposDir),
        targetRef,
        includeDependents,
      });

      return textResult(formatDiffImpact(result, wiki));
    },
  );
}
