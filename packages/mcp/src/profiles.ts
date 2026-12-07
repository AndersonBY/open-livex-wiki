import path from "node:path";
import {
  extractReferenceCodes,
  type LoadedWiki,
  sceneTableSource,
  verbatimSourceDoc,
} from "@open-livex-wiki/core";

export const MCP_TOOL_PROFILES = ["auto", "core", "full"] as const;
export type McpToolProfile = (typeof MCP_TOOL_PROFILES)[number];

export const ALL_MCP_TOOL_NAMES = [
  "discover_domains",
  "discover_scenes",
  "read_domain",
  "read_scene",
  "read_scenes",
  "get_relations",
  "validate_wiki",
  "analyze_diff_impact",
  "evaluate_route_coverage",
  "query_wiki_sql",
  "query_table_rows",
  "render_pdf_page",
  "verify_citations",
  "trace_references",
] as const;
export type McpToolName = (typeof ALL_MCP_TOOL_NAMES)[number];

export interface WikiMcpCapabilities {
  hasRepositories: boolean;
  hasPages: boolean;
  hasTables: boolean;
  hasPdfSources: boolean;
  hasEvidenceSources: boolean;
  hasRelations: boolean;
  hasReferenceCodes: boolean;
  hasVisualAnchors: boolean;
}

export interface McpToolRegistrationPlan {
  profile: McpToolProfile;
  compact: boolean;
  tools: ReadonlySet<McpToolName>;
  includeRowParamsOnReadScene: boolean;
  includeCoverageRequestsSchema: boolean;
  sqlSchemaHint: string;
  instructions: string;
}

export function parseMcpToolProfile(raw?: string): McpToolProfile | undefined {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === "auto" || trimmed === "core" || trimmed === "full") {
    return trimmed;
  }
  throw new Error(
    `Invalid MCP profile "${raw}". Expected one of: ${MCP_TOOL_PROFILES.join(", ")}.`,
  );
}

export function detectWikiMcpCapabilities(wiki: LoadedWiki): WikiMcpCapabilities {
  let hasRepositories = (wiki.config.repositories?.length ?? 0) > 0;
  let hasPages = false;
  let hasTables = false;
  let hasPdfSources = false;
  let hasEvidenceSources = false;
  let hasRelations = false;
  let hasVisualAnchors = false;
  let scenesWithRefCodes = 0;

  for (const scene of wiki.scenes.values()) {
    const fm = scene.frontmatter;
    if ((fm.repositories?.length ?? 0) > 0) {
      hasRepositories = true;
    }
    if (fm.dependsOn.length > 0) {
      hasRelations = true;
    }
    if (sceneTableSource(scene)) {
      hasTables = true;
      hasEvidenceSources = true;
    }
    if (
      verbatimSourceDoc(scene) ||
      scene.details.some((d) => d.name === "pages") ||
      (fm.sources ?? []).some((s) => (s.pageCount ?? 0) > 0)
    ) {
      hasPages = true;
      hasEvidenceSources = true;
    }
    if ((fm.sources?.length ?? 0) > 0) {
      hasEvidenceSources = true;
      for (const src of fm.sources ?? []) {
        if (src.path && path.extname(src.path).toLowerCase() === ".pdf") {
          hasPdfSources = true;
          hasVisualAnchors = true;
        }
      }
    }
    for (const anchor of fm.anchors ?? []) {
      if (anchor.repo) {
        hasRepositories = true;
      }
      if (anchor.source) {
        hasEvidenceSources = true;
      }
      if (anchor.file && path.extname(anchor.file).toLowerCase() === ".pdf") {
        hasPdfSources = true;
        hasVisualAnchors = true;
      }
      if (anchor.kind === "figure" || anchor.mediaPath) {
        hasVisualAnchors = true;
      }
    }
    if ((fm.sources?.length ?? 0) > 0) {
      const sample = `${fm.title}\n${fm.summary}\n${scene.content.slice(0, 4000)}`;
      if (extractReferenceCodes(sample).length > 0) {
        scenesWithRefCodes += 1;
      }
    }
  }

  return {
    hasRepositories,
    hasPages,
    hasTables,
    hasPdfSources,
    hasEvidenceSources,
    hasRelations,
    hasReferenceCodes: scenesWithRefCodes >= 2,
    hasVisualAnchors,
  };
}

export const FULL_SQL_SCHEMA_HINT =
  "Schema: scenes(scene_id,domain_id,schema_type,title,summary,source_path,page_count,has_table,pending_count,body_markdown); pages(page_id,scene_id,domain_id,source_file,page_no,raw_text,char_len); pages_fts(scene_id,source_file,page_no,raw_text); table_rows(scene_id,source_file,row_no,raw_line,row_json); assets(scene_id,anchor_id,kind,source_file,page_start,page_end,caption,scope_note,cache_integrity); relations(from_scene,to_scene,edge_type,ref_code). Use pages_fts.raw_text LIKE '%term%' for short CJK terms, json_extract(row_json,'$.col') for CSV/TSV, and WITH RECURSIVE over relations(from_scene,to_scene) with edge_type='depends_on' for multi-hop tracing.";

function buildSqlSchemaHint(caps: WikiMcpCapabilities, compact: boolean): string {
  if (!compact) return FULL_SQL_SCHEMA_HINT;
  const tables: string[] = [
    "scenes(scene_id,domain_id,schema_type,title,summary,source_path,page_count,has_table,pending_count,body_markdown)",
  ];
  const tips: string[] = [];
  if (caps.hasPages || caps.hasEvidenceSources) {
    tables.push(
      "pages(page_id,scene_id,domain_id,source_file,page_no,raw_text,char_len)",
      "pages_fts(scene_id,source_file,page_no,raw_text)",
    );
    tips.push("pages_fts.raw_text LIKE '%term%' for 2-char CJK");
  }
  if (caps.hasTables) {
    tables.push("table_rows(scene_id,source_file,row_no,raw_line,row_json)");
    tips.push("json_extract(row_json,'$.col') for CSV/TSV");
  }
  if (caps.hasEvidenceSources || caps.hasVisualAnchors) {
    tables.push(
      "assets(scene_id,anchor_id,kind,source_file,page_start,page_end,caption,scope_note)",
    );
  }
  if (caps.hasRelations || caps.hasRepositories || caps.hasReferenceCodes) {
    tables.push("relations(from_scene,to_scene,edge_type,ref_code)");
    tips.push("WITH RECURSIVE on relations(edge_type='depends_on')");
  }
  return `Schema: ${tables.join("; ")}.${tips.length > 0 ? ` Tips: ${tips.join("; ")}.` : ""}`;
}

function buildCompactInstructions(
  caps: WikiMcpCapabilities,
  tools: ReadonlySet<McpToolName>,
): string {
  const hasCorpus = caps.hasPages || caps.hasTables || caps.hasEvidenceSources;
  const lines: string[] = ["Open LiveX Wiki MCP (read-only):"];
  if (caps.hasRepositories && !hasCorpus) {
    lines.push(
      "1. Call discover_scenes (1-3 keywords, limit=5-8) first; lines include code anchors (repo:file#symbol) and dependsOn.",
      "2. Read anchor files directly; call read_scene/read_scenes (detailLevel='chains') only when chain rules remain unclear.",
    );
    const step3: string[] = [];
    if (tools.has("get_relations")) step3.push("get_relations (bounded depth) for dependencies");
    if (tools.has("analyze_diff_impact")) {
      step3.push("analyze_diff_impact (1 call) for baseline commit drift/anchors");
    }
    if (step3.length > 0) {
      lines.push(`3. Use ${step3.join("; ")}.`);
    }
    lines.push(
      "Guardrails: stop once evidence suffices; never treat Pending Confirmations as verified facts.",
    );
    return lines.join("\n");
  }

  lines.push(
    "1. Call discover_domains / discover_scenes (1-3 keywords) first.",
    hasCorpus
      ? "2. Coverage: evaluate_route_coverage checks scene metadata/anchors, NOT full pages/table_rows; escalate_to_agent => search pages/table_rows via query_wiki_sql or live sources before concluding absent."
      : "2. Coverage: evaluate_route_coverage checks scene metadata/anchors; escalate_to_agent => verify live sources before concluding absent.",
    caps.hasRepositories
      ? "3. Read returned code anchors (repo:file#symbol) directly or call read_scene/read_scenes (detailLevel='chains') on 1-3 scenes."
      : "3. Call read_scene/read_scenes (detailLevel='chains' or chainId) on 1-3 relevant scenes only.",
  );
  const extras: string[] = [];
  if (tools.has("get_relations")) extras.push("get_relations (bounded depth)");
  if (tools.has("analyze_diff_impact")) extras.push("analyze_diff_impact (1 call for drift)");
  if (extras.length > 0) {
    lines.push(`4. Deps/drift: use ${extras.join("; ")}.`);
  }
  if (caps.hasPages || caps.hasTables || tools.has("verify_citations")) {
    lines.push(
      "5. SQL/citations: use query_wiki_sql for cross-page sums, CSV/TSV joins, and 2-char CJK LIKE; verify verbatim quotes/pageIds via verify_citations.",
    );
  }
  if (tools.has("render_pdf_page")) {
    lines.push(
      "6. Visuals: use render_pdf_page for PDF charts/figures and pass returned visualAnchorMediaSha256/mediaSha256 to verify_citations.",
    );
  }
  lines.push(
    "Guardrails: stop early once sufficient; never trust Pending Confirmations; keep verbatim numbers, units & scopeNote.",
  );
  return lines.join("\n");
}

export function resolveMcpToolPlan(
  profile: McpToolProfile,
  capabilities: WikiMcpCapabilities | undefined,
  fullInstructions: string,
): McpToolRegistrationPlan {
  if (profile === "full") {
    return {
      profile: "full",
      compact: false,
      tools: new Set<McpToolName>(ALL_MCP_TOOL_NAMES),
      includeRowParamsOnReadScene: true,
      includeCoverageRequestsSchema: true,
      sqlSchemaHint: FULL_SQL_SCHEMA_HINT,
      instructions: fullInstructions,
    };
  }

  const caps: WikiMcpCapabilities = capabilities ?? {
    hasRepositories: true,
    hasPages: false,
    hasTables: false,
    hasPdfSources: false,
    hasEvidenceSources: false,
    hasRelations: true,
    hasReferenceCodes: false,
    hasVisualAnchors: false,
  };

  if (profile === "core") {
    const tools = new Set<McpToolName>([
      "discover_domains",
      "discover_scenes",
      "read_scene",
      "read_scenes",
      "get_relations",
      "evaluate_route_coverage",
      "analyze_diff_impact",
      "query_wiki_sql",
    ]);
    return {
      profile: "core",
      compact: true,
      tools,
      includeRowParamsOnReadScene: false,
      includeCoverageRequestsSchema: false,
      sqlSchemaHint: buildSqlSchemaHint(caps, true),
      instructions: buildCompactInstructions(caps, tools),
    };
  }

  // profile === "auto": register only tools backed by assets present in this wiki
  const tools = new Set<McpToolName>([
    "discover_domains",
    "discover_scenes",
    "read_scene",
    "read_scenes",
    "evaluate_route_coverage",
    "query_wiki_sql",
  ]);
  if (caps.hasRelations) tools.add("get_relations");
  if (caps.hasRepositories) tools.add("analyze_diff_impact");
  if (caps.hasEvidenceSources) tools.add("verify_citations");
  if (caps.hasTables) tools.add("query_table_rows");
  if (caps.hasPdfSources) tools.add("render_pdf_page");
  if (caps.hasReferenceCodes) tools.add("trace_references");

  return {
    profile: "auto",
    compact: true,
    tools,
    includeRowParamsOnReadScene: false,
    includeCoverageRequestsSchema: caps.hasEvidenceSources || caps.hasVisualAnchors,
    sqlSchemaHint: buildSqlSchemaHint(caps, true),
    instructions: buildCompactInstructions(caps, tools),
  };
}
