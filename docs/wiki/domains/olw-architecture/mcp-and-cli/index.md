---
schema: scene-index/v1
sceneId: mcp-and-cli
title: MCP Server & CLI Adapter Layer
aliases:
  - olw-mcp
  - olw-cli
  - tuple-free-mcp
summary: Read-only 14-tool MCP server (with tuple-free Zod schemas and persistent SQL cache) and the olw Commander CLI entrypoint.
maintainers:
  - AndersonBY
confidence: 0.95
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 0.95
dependsOn:
  - olw-architecture/core-contracts
  - olw-architecture/sqlite-analytical-engine
  - olw-architecture/citation-grounding
repositories:
  - repo: AndersonBY/open-livex-wiki
    gitUrl: https://github.com/AndersonBY/open-livex-wiki.git
    branch: main
    commitId: 1b14ffa358a8
    paths:
      - packages/mcp/src/
      - packages/cli/src/
anchors:
  - repo: AndersonBY/open-livex-wiki
    file: packages/mcp/src/server.ts
    symbol: PROGRESSIVE_CONSUMPTION_INSTRUCTIONS
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: packages/mcp/src/profiles.ts
    symbol: resolveMcpToolPlan
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/mcp/src/sql-tools.ts
    symbol: createSqlCache
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/mcp/src/sql-tools.ts
    symbol: registerSqlTool
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/cli/src/index.ts
    symbol: CLI_VERSION
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: packages/cli/src/commands/sql.ts
    symbol: registerSqlCommand
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/cli/src/commands/link.ts
    symbol: upsertAntigravityPluginJson
    kind: function
---

## 1. Business Background

`packages/mcp` and `packages/cli` are thin, agent-agnostic adapters over `@open-livex-wiki/core`. Neither package may re-implement core schema validation, SQL security guards, or citation matching.

## 2. Change History

- **v0.3.1 (`2c72ebf`)**: Replaced all `z.tuple(...)` inputs in MCP tool schemas with `{ start, end }` objects and arrays to maintain compatibility with strict JSON Schema MCP clients.
- **v0.4.0 (`a40af6d`)**: Added `olw sql` CLI command and the 14th MCP tool `query_wiki_sql` backed by a fingerprint-synchronized read-only SQLite handle with automatic in-memory fallback on read-only filesystems (`EACCES`/`EPERM`/`EROFS`).
- **v0.6.0 (`06b1412`)**: Added capability-adaptive MCP tool profiles (`--profile auto|core|full` / `OLW_MCP_PROFILE`, stdio default `auto`) via `packages/mcp/src/profiles.ts`, exposing only wiki-backed tools with compact schemas/instructions/footers while keeping `--profile full` (all 14 tools) and synchronous SDK compatibility intact.
- **v0.7.0 (`c842747`)**: Added inline declared code anchors (`repo:file#symbol`) and `dependsOn` targets to `discover_scenes` (`includeAnchors`, defaulting to `true` for focused matches `<= 8` scenes in both `full` and `catalog` views) and clarified `evaluate_route_coverage` corpus escalation semantics so agents search verbatim `pages`/`table_rows` via `query_wiki_sql` before concluding an entity is absent.
- **v0.8.0 (`b5e02f5`)**: Removed duplicate row-filter parameters from `read_scene` in `auto` and `core` profiles (`includeRowParamsOnReadScene: false`, keeping `query_table_rows` as the sole row-filter tool), relaxed `.min(1)` on optional string filters in `read_scene`/`render_pdf_page` so blank optional arguments from strict-schema clients are treated as omitted, surfaced pinned `visualAnchorHandle`/`visualAnchorMediaSha256`/`visualAnchorScopeNote` in `render_pdf_page`, and wired `mediaSha256` into `verify_citations`.
- **v0.8.1**: Compressed `buildCompactInstructions` in `packages/mcp/src/profiles.ts` by ~60% for pure-codebase (`< 600` chars) and corpus wikis so MCP clients that append server `instructions` onto every tool entry avoid multi-kilobyte prompt duplication.

## 3. Chain Details

### Chain 1: MCP Read-Only Tool Surface, Adaptive Profiles & Cache Synchronization
- `packages/mcp/src/server.ts` supports up to 14 strictly read-only tools (`READ_ONLY_ANNOTATIONS`) governed by `resolveMcpToolPlan` (`auto`, `core`, `full`): `startWikiMcpStdioServer` / `olw mcp` defaults to `auto`, inspecting wiki assets (`detectWikiMcpCapabilities`) to omit unused PDF/table/citation/git/reference schemas and repetitive footers (>50-63% per-turn schema+instruction reduction) while `--profile full` exposes all 14 tools verbatim. In `auto` and `core`, `read_scene` omits tabular `rowColumn`/`rowQuery`/`rowRange` params (`includeRowParamsOnReadScene: false`) and treats empty optional `chainId`/`detailName` strings as omitted for strict-schema MCP clients.
- `render_pdf_page` verifies source SHA-256 on disk, returns PNG pixels alongside any pinned `visualAnchorHandle`/`visualAnchorMediaSha256` regardless of render `scale`, and pairs with `verify_citations(mediaSha256)` for auditable `verified_visual_anchor` grounding.
- `olw diff-impact` and `analyze_diff_impact` present scenes in review order. Check unverifiable sources and broken anchors first, followed by changed symbols, other file changes and direct dependents. JSON retains stable scene ID order and includes `reviewPriority` and `symbolImpacts` on each impacted scene.
- For up to eight matches, `discover_scenes` reports committed drift next to each code scene. `read_scene` and `read_scenes` include the same check, including detail and chain reads. `evaluate_route_coverage` escalates answers relying on changed or unverified repositories. All three use local snapshots without fetches. A clean comparison says nothing about worktree edits or symbol validity.
- `discover_scenes` surfaces compact inline declared code anchors (`repo:file#symbol`) and `dependsOn` scene IDs on focused matches (`includeAnchors`, default `true` when `<= 8` scenes match) so Coding Agents can jump directly to live source files without an extra `read_scenes` round-trip; `evaluate_route_coverage` explicitly separates scene-level metadata/anchor coverage from full-text `pages`/`table_rows` SQL search on corpus wikis.
- Every MCP tool input schema MUST stay tuple-free (never emit JSON Schema `prefixItems` via `z.tuple(...)`) so strict tool-calling clients accept all 14 tool definitions.
- `createSqlCache()` shares invalidation lifecycle with `createWikiCache`, keeping one persistent read-only SQLite handle warm while rebuilding automatically whenever wiki files change.

### Chain 2: CLI Dispatch, Multi-Agent Linking & Starter Template Bundling
- `packages/cli/src/index.ts` registers top-level `olw` commands (`init`, `discover`, `relations`, `validate`, `gate`, `diff-impact`, `sql`, `rows`, `verify-citations`, `graph`, `eval`, `link`, `mcp`, etc.) with deterministic `--json` output.
- `olw link` atomically links consumer codebases across agent runtimes by writing `.agents/skills/wiki-consume/SKILL.md`, `.codex/config.toml`, `.mcp.json`, project-scoped Antigravity plugin files (`.agents/plugins/open-livex-wiki/plugin.json` and `mcp_config.json`), and a bounded `AGENTS.md` section, enforcing pre-write JSON/TOML/marker validation and realpath containment.
- During `packages/cli` build (`scripts/copy-starter-template.mjs`), `templates/wiki-starter/` (including `.gitignore` ignoring `.olw/`) is copied into `dist/templates/` so standalone npm installs execute `olw init` without workspace paths.

## 4. Pending Confirmations

None
