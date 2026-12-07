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
  const lines: string[] = ["Open LiveX Wiki MCP (read-only). Progressive protocol:"];
  if (caps.hasRepositories && !hasCorpus) {
    lines.push(
      "1. Discovery first: call discover_scenes with 1-3 short keywords (limit=5-8) BEFORE scanning code; returned lines already include code anchors (repo:file#symbol) and dependsOn targets.",
      "2. Coverage gate (optional, only when checking gaps): evaluate_route_coverage checks scene metadata & anchors; fast_path => answer from wiki, escalate_to_agent => verify live repository sources before concluding absent.",
      "3. Jump to source directly: read verified anchor files via your repo reader as soon as discover_scenes lists them; call read_scene/read_scenes (detailLevel='chains') ONLY if chain rules or deprecation caveats are still unclear.",
    );
  } else {
    lines.push(
      "1. Discovery first: call discover_domains / discover_scenes with 1-3 short keywords (never full sentences) before scanning code.",
      hasCorpus
        ? "2. Coverage gate (optional, only when checking entity/modality gaps): evaluate_route_coverage checks scene metadata & anchors, NOT full pages/table_rows; fast_path => answer from wiki, escalate_to_agent => search pages/table_rows via query_wiki_sql (or verify live sources) BEFORE concluding any entity/fact is absent."
        : "2. Coverage gate (optional, only when checking gaps): evaluate_route_coverage checks scene metadata & anchors; fast_path => answer from wiki, escalate_to_agent => verify live sources before concluding absent.",
      caps.hasRepositories
        ? "3. Targeted read: use returned code anchors directly or call read_scene/read_scenes (detailLevel='chains' or chainId) only on 1-3 relevant scenes."
        : "3. Targeted read: call read_scene or read_scenes only on 1-3 relevant scenes; use detailLevel='chains' or chainId to stay compact.",
    );
  }
  if (tools.has("get_relations")) {
    lines.push(
      "4. Dependencies: use get_relations (bounded depth, visited list) or discover_scenes(expandRelations=true) for multi-hop dependencies.",
    );
  }
  if (tools.has("analyze_diff_impact")) {
    lines.push(
      "5. Drift & anchors (only when relevant): ONLY when checking what changed since baseline commitIds, repository freshness, or broken anchors, call analyze_diff_impact in 1 call; verify live HEAD code via reported localPath.",
    );
  }
  if (caps.hasPages || caps.hasTables || tools.has("verify_citations")) {
    lines.push(
      "6. Evidence & SQL: use query_wiki_sql for multi-page sums, CSV/TSV joins, long-doc tails, full-text searches (pages_fts / pages), and 2-char CJK LIKE; verify verbatim quotes/pageIds via verify_citations.",
    );
  }
  if (tools.has("render_pdf_page")) {
    lines.push(
      "7. Visual pages: use render_pdf_page when inspecting charts/figures on PDF pages; when citing pixel-only text/charts from a rendered page, pass the returned visualAnchorMediaSha256 (or mediaSha256) as mediaSha256 in citations and verify_citations.",
    );
  }
  lines.push(
    "Guardrails: stop immediately once evidence is sufficient or an entity is confirmed absent (never loop redundant calls); NEVER adopt Pending Confirmations as verified facts; preserve verbatim numbers, units, and scopeNote.",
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
