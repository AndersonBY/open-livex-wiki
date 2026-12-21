# CLI & MCP Reference

[← Back to README](../../README.md) · [简体中文首页](../../README_ZH.md)

Complete command reference for the `olw` CLI (`open-livex-wiki`), the 14 read-only MCP tools (`@open-livex-wiki/mcp`), client setup templates, and bundled Agent Skills.

## Runtime Prerequisites

| Capability | Minimum Requirement |
| --- | --- |
| Core CLI, MCP, Validation, Graph UI, Git Governance | **Node.js `>= 22`**, **Git `>= 2.30`** |
| Physical PDF Page Rendering (`ingest-docs` on PDFs, `render-page`) | **Node.js `>= 22.13`** |
| Analytical SQLite Queries (`olw sql`, `query_wiki_sql`) | **Node.js `>= 24.10`** (`node:sqlite` FTS5 + `setAuthorizer`) |

Every read and validation command supports `--json` for deterministic agent and CI consumption. All logical IDs (`<domainId>/<sceneId>`), Markdown links, and `graph.json` paths use POSIX forward slashes (`/`) across Windows, macOS, and Linux.

---

## `olw` CLI Reference

### 1. Authoring, Scaffolding & Linking

| Command | Description | Key Options |
| --- | --- | --- |
| `olw init [dir]` | Scaffold a new Open LiveX Wiki repository (starter or clean `--bare` layout) | `--bare`, `--repo <localRepoDir>` (repeatable), `--name <name>`, `--template <dir>`, `--force`, `--json` |
| `olw domain new <domainId>` | Create a schema-valid `domains/<domainId>/index.md` (`domain-index/v1`) | `--title <title>`, `--summary <text>`, `--aliases <csv>`, `--maintainers <csv>`, `--infra`, `--force`, `--wiki <dir>`, `--json` |
| `olw scene new <sceneRef>` | Create a strict-valid `scene-index/v1` or `infrastructure-index/v1` with auto-pinned Git `HEAD` SHA & `###` chain template (defaults to `0.85` draft confidence until verified) | `--title <title>`, `--kind <scene\|infrastructure>`, `--repo <dirOrName>` (repeatable), `--paths <csv>`, `--depends-on <csv>`, `--confidence <n>`, `--verified`, `--wiki <dir>`, `--json` |
| `olw schema [contract]` | Display canonical Markdown/YAML templates and exported JSON Schemas | `[domain-index/v1 \| scene-index/v1 \| infrastructure-index/v1 \| wiki-config/v1]`, `--json` |
| `olw link [targetProjectDir]` | Wire a code or QA repo to consume `<wikiDir>` (`.agents/skills/wiki-consume`, `.codex/config.toml`, `.mcp.json`, `.agents/plugins/open-livex-wiki/`, bounded `AGENTS.md`) | `--wiki <wikiDir>`, `--repos-dir <dir>`, `--local`, `--cli-path <binJsPath>`, `--json` |
| `olw repos list` | List all unique source repositories declared across `wiki.config.yaml` and scenes | `--wiki <dir>`, `--json` |
| `olw repos sync` | Clone or fetch declared source repositories into `--repos-dir` for CI diff-impact & anchor checks | `--repos-dir <dir>` (default `".repos"` or `OLW_REPOS_DIR`), `--wiki <dir>`, `--json` |

### 2. Discovery, Coverage & Graph Relations

| Command | Description | Key Options |
| --- | --- | --- |
| `olw discover` | Level-1 domain discovery and Level-2 scene discovery with designator normalization, Corpus/domain-local IDF, Multi-Query RRF, catalog view, and sub-scene pinpointing (`matchedChains`, `matchedDetails`, `matchedAnchors`) | `--domain <id>`, `--query <q>`, `--queries <q...>`, `--catalog`, `--limit <n>`, `--kind <scene\|infrastructure\|all>`, `--wiki <dir>`, `--json` |
| `olw coverage [query]` | Tier-0 deterministic route coverage gate returning `fast_path` vs. `escalate_to_agent`, target/modality checks, and deterministic `evidenceHandles` | `--requests <json>`, `--queries <q...>`, `--targets <t...>`, `--modality <figure\|table\|section\|code...>`, `--top-k <n>`, `--min-confidence <n>`, `--domain <id>`, `--wiki <dir>`, `--json` |
| `olw relations <sceneId>` | Follow dependencies or dependents; `both` and `undirected` traverse either direction at each hop | `--direction <both\|deps\|dependents\|undirected>` (default `"both"`), `--depth <n>` (default `"1"`), `--wiki <dir>`, `--json` |

### 3. Document Ingestion, Query & Citation Grounding

| Command | Description | Key Options |
| --- | --- | --- |
| `olw ingest-docs <inputPath>` | Import Markdown, text, CSV/TSV, PDF, DOCX, or a JSON manifest as SHA-256-pinned scenes | `--domain <id>`, `--source <sourceId>`, `--maintainers <csv>`, `--keep-edge "from->to"` (repeatable), `--preserve-unmarked-derived`, `--wiki <dir>`, `--json` |
| `olw rows <sceneId>` | Read original CSV/TSV records by text, column, or 1-based row range | `--column <nameOrIndex>`, `--query <q>`, `--range <start:end>`, `--context <n>`, `--limit <n>`, `--wiki <dir>`, `--json` |
| `olw sql [query]` | Query the rebuildable `.olw/query.sqlite` cache (requires Node.js 24.10+ FTS5 + `setAuthorizer`) | `--schema`, `--param <v>`, `--params-json <json>`, `--max-rows <n>`, `--in-memory`, `--rebuild`, `--build-only`, `--wiki <dir>`, `--json` |
| `olw render-page [sceneId]` | Render a physical PDF page to PNG while verifying source SHA-256 and reporting source & PNG digests | `--scene <id>`, `--page <n>`, `--sha256 <hex>`, `--file <file>`, `--scale <n>`, `--out <pngPath>`, `--sources-dir <dir>`, `--wiki <dir>`, `--json` |
| `olw refs audit` | Inspect provenance of stored `dependsOn` edges and identify unmarked derived edges | `--wiki <dir>`, `--json` |
| `olw refs migrate` | Preview or apply migration from legacy `dependsOn` to attributed `autoDependsOn` (dry run by default) | `--apply`, `--prune-unattributed`, `--preserve-unmarked-derived`, `--keep-edge "from->to"` (repeatable), `--wiki <dir>`, `--json` |
| `olw refs trace` | Trace shared reference codes across documents with bounded hops and duplicate circulation-copy suppression | `--code <codes...>`, `--query <q>`, `--queries <q...>`, `--seed <sceneIds...>`, `--domain <id>`, `--steps <n>`, `--limit <n>`, `--include-all-terminals`, `--wiki <dir>`, `--json` |
| `olw verify-citations` | Verify delivered scene, page, or anchor citations and verbatim quotes (or `mediaSha256` visual anchors) | `--citations <file>`, `--allowed <refs...>`, `--required-group <csv>` (repeatable), `--no-normalize-whitespace`, `--wiki <dir>`, `--json` |

### 4. Validation, Governance & Knowledge Graph

| Command | Description | Key Options |
| --- | --- | --- |
| `olw validate` | Validate frontmatter schemas, folder IDs, required sections, graph integrity, Git anchors, and content-addressed `sources` (`sha256`) | `--strict`, `--check-anchors`, `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--wiki <dir>`, `--json` |
| `olw gate` | Evaluate tiered Git governance gate (`auto_merge` \| `maintainer_review` \| `blocked`) | `--base <ref>` (`"HEAD~1"`), `--head <ref>` (`"HEAD"`), `--strict`, `--check-anchors`, `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--wiki <dir>`, `--json` |
| `olw diff-impact` | Compare pinned Git `commitId` & document `sources[].sha256` against live sources and propagate 1-hop dependents | `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--target-ref <ref>` (`"HEAD"`), `--no-dependents`, `--wiki <dir>`, `--json` |
| `olw graph build` | Export static Graph UI SPA bundle and `graph.json` (`livex-graph/v1`) | `--out <dir>` (`<wiki>/dist-graph`), `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--no-markdown`, `--wiki <dir>`, `--json` |
| `olw graph serve` | Serve interactive Graph UI with live `/graph.json` (and lazy Markdown fetch with `--no-markdown`) | `--port <port>` (`"4173"`), `--host <host>` (`"127.0.0.1"`), `--allow-remote`, `--token <token>`, `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--no-markdown`, `--wiki <dir>` |

### 5. Evaluation & MCP Runtime

| Command | Description | Key Options |
| --- | --- | --- |
| `olw eval route` | Compute 4D routing Precision/Recall/F1, covered/uncovered Normalized F1, `allExpectedScenesHitRate`, and `escalationCalibration` | `--dataset <file>`, `--predictions <file>`, `--wiki <dir>`, `--json` |
| `olw eval logs` | Summarize consumption telemetry logs (relevance, adoption, mismatch breakdown) | `--file <file>`, `--json` |
| `olw eval run` | Execute an `olw-eval-suite/v1` benchmark (`deterministic`, `external` stdin/stdout SUT, or `predictions`) with `pass@1` / `pass^k` grading | `--suite <file>`, `--sut <kind>`, `--cmd <bin>`, `--arg <v>` (repeatable), `--trials <k>`, `--out <file>`, `--fail-below <rate>`, `--json` |
| `olw eval compare` | Run paired McNemar & 10,000-sample paired bootstrap 95% CI comparison between two `olw-eval-run/v1` snapshots | `--baseline <file>`, `--candidate <file>`, `--fail-on-regression`, `--out <file>`, `--json` |
| `olw eval generate` | Generate a deterministic seeded procedural OKF wiki and paired anti-contamination L1/L2 eval suites | `--preset analytical-ledger`, `--seed <seed>`, `--count <n>`, `--out <dir>`, `--json` |
| `olw eval scale` | Run deterministic multilingual corpus (100/1,000/3,000 pages) & 500-scene dependency graph scale benchmark | `--pages <csv>`, `--scenes <n>`, `--iterations <n>`, `--compare <baseline>`, `--out <file>`, `--fail-on-regression`, `--json` |
| `olw mcp` | Launch the read-only LiveX Wiki MCP server over `stdio` with capability-adaptive tool exposure | `--wiki <dir>`, `--profile <auto\|core\|full>` (default `auto`; env `OLW_WIKI_DIR`, `OLW_REPOS_DIR`, `OLW_MCP_PROFILE`) |

### Common CLI Recipes

```bash
# Multi-query RRF discovery for Coding Agents or CI scripts
olw discover --wiki ./my-team-wiki --queries "QRA 2025 figure" "daily check-in" --limit 5 --json

# Tier-0 deterministic route coverage gate (fast_path vs. escalate_to_agent)
olw coverage "QRA 2025 retention figure" --wiki examples/demo-wiki --modality figure --json

# Structured per-file page & modality coverage request
olw coverage --requests '[{"source":"archive/Survey.pdf","pages":[[2,4]],"everyPage":true,"modalities":["figure"]}]' --json

# Ingest local documents (Markdown, TXT, CSV/TSV, PDF, DOCX, or manifest) into SHA-256-pinned scenes
olw ingest-docs ./reports --wiki ./my-team-wiki --domain audit-reports --source quarterly-reports --json

# Sync declared source repositories for CI diff-impact & anchor checks
olw repos list --wiki ./my-team-wiki --json
olw repos sync --wiki ./my-team-wiki --repos-dir ./.repos --json

# CI Governance Gate between PR base and head commits (exits 1 if "blocked", 0 otherwise)
olw gate --wiki ./my-team-wiki --base origin/main --head HEAD --strict --json

# Build static Graph UI + graph.json for GitHub Pages deployment
olw graph build --wiki examples/demo-wiki --out ./dist-pages

# Run 4D Routing Benchmark, Consumption Telemetry, and Scale Gate
olw eval route \
  --wiki examples/demo-wiki \
  --dataset examples/demo-wiki/eval/routing-dataset.json \
  --predictions examples/demo-wiki/eval/routing-predictions.json
olw eval logs --file examples/demo-wiki/eval/consumption-logs.json
olw eval scale --pages 100,1000,3000 --scenes 500
```

---

## MCP Server (`@open-livex-wiki/mcp`)

`olw mcp --wiki <path>` (or `packages/mcp/dist/stdio.js`) exposes **up to 14 read-only tools** (`readOnlyHint: true`) backed by a stat-fingerprinted wiki and SQLite cache. All tool schemas are tuple-free for strict JSON Schema MCP clients.

### Capability-Adaptive Profiles (`--profile`)

| Profile | Behavior |
| --- | --- |
| `auto` *(default on stdio)* | Inspects the wiki's actual assets at startup and registers only matching tools with compact schemas and instructions (e.g., 8 tools for pure codebase wikis, reducing per-turn prompt overhead by 53%–63% and end-to-end prompt tokens by 43%–48% in `trials=3` benchmarks). |
| `core` | Exposes only the minimal 8 core codebase/navigation tools with compact schemas. |
| `full` | Unconditionally registers all 14 read-only tools (also configurable via `OLW_MCP_PROFILE=full`). |

### All 14 Read-Only MCP Tools

| # | Tool | Purpose |
| --- | --- | --- |
| 1 | `discover_domains` | One-line-per-domain catalog with aliases, scene counts, relevance scores, multi-query RRF (`queries`), `limit`, match snippets, and zero-hit full-catalog fallback. |
| 2 | `discover_scenes` | Inverted-index discovery supporting `domainId`, `query`, multi-query `queries`, `view: "catalog"`, `limit`, `kind`, CJK/designator normalization, domain-local IDF, numbered figure/table preservation, sub-scene pinpointing (`matchedChains`, `matchedDetails`, `matchedAnchors`), and inline declared code anchors (`repo:file#symbol`) + `dependsOn` on focused matches (`<= 8` scenes). |
| 3 | `evaluate_route_coverage` | Tier-0 deterministic coverage gate accepting `requests` (`source`, `sceneId`, `target`, `pages`, `everyPage`, `modalities`, `visualHint`) or `query`/`targets`. Checks target completeness, target-×-section modalities (`figure`/`table`/`section`/`code`), `minConfidence`, and active `Pending Confirmations`, returning `fast_path` or `escalate_to_agent` with `evidenceHandles` and `scopeNote` qualifiers. |
| 4 | `read_domain` | Read full domain `index.md` identity, boundaries, and member scene list. |
| 5 | `read_scene` | Token-budgeted scene or infrastructure read (`detailLevel: "frontmatter" \| "chains" \| "full"`, optional `chainId` or sibling `detailName`, `maxChars`) with resolved `localPath`, multimodal `Anchors`, verbatim unit guardrails, and prominent `Pending Confirmations` warnings. (In `auto`/`core` profiles, tabular row filters are kept exclusively on `query_table_rows`.) |
| 6 | `read_scenes` | Batch-read 1–10 scenes/infrastructure entries inside a single `<untrusted_wiki_content>` envelope to eliminate repeated framing overhead. |
| 7 | `get_relations` | Cycle-safe dependency and dependent traversal with `direction`, bounded `depth` (`1..5`), and `visited` set tracking. |
| 8 | `validate_wiki` | Structural, schema, section, graph, Git anchor, and content-addressed `sources` (`sha256`) validation (honors `OLW_REPOS_DIR`). |
| 9 | `analyze_diff_impact` | Detect stale scenes (Git commit drift or corpus `sha256` drift), broken anchors, remote-tracking drift, and 1-hop reverse dependents against local checkouts (honors `OLW_REPOS_DIR`). |
| 10 | `trace_references` | Follow shared reference codes across documents within a bounded hop and scene budget, with duplicate circulation-copy suppression. |
| 11 | `verify_citations` | Verify delivered scene, page, or anchor citations alongside contiguous verbatim quotes or pinned visual `mediaSha256` digests. |
| 12 | `query_table_rows` | Filter CSV/TSV records by text, `column` (header or 1-based index), or row range with optional adjacent context rows. |
| 13 | `render_pdf_page` | Render a physical PDF page to PNG while verifying source SHA-256 and surfacing pinned `visualAnchorHandle`, `visualAnchorMediaSha256`, and `visualAnchorScopeNote`. |
| 14 | `query_wiki_sql` | Run read-only SQLite queries (`setAuthorizer`-sandboxed) to join CSV/TSV rows, aggregate across scenes, search full physical pages via FTS5, or recursively trace codes. Verify final claims with `verify_citations`. |

Code scenes in focused discovery (up to eight matches) and scene reads report Git changes from the pinned commit to local HEAD. An unchanged scope means only that committed files match the baseline. Check the working tree for pending edits. Changed or unverified evidence sends MCP route coverage to `escalate_to_agent`. Use `analyze_diff_impact` for the full report.

For changed JavaScript and TypeScript files, `olw diff-impact --json` includes `symbolImpacts` with the change category and baseline and target line numbers when a symbol has one location. The CLI and MCP put broken or unverified evidence first, then changed symbols, other affected files and dependents. An unchanged declaration can still depend on a modified helper. Review the file-level findings before closing the change.

---

## Coding Agent Client Setup

### Fastest Path: `olw link`

Run a single command from any business code or QA repository:

```bash
olw link /path/to/your-app-repo --wiki /absolute/path/to/your-wiki [--repos-dir /path/to/repos]
```

This idempotently wires `.codex/config.toml`, `.mcp.json`, `.agents/skills/wiki-consume/SKILL.md`, `.agents/plugins/open-livex-wiki/`, and a bounded `<!-- open-livex-wiki:start -->` block in `AGENTS.md` without overwriting existing instructions.

### Manual Client Configurations

#### Claude Code (CLI or `.mcp.json`)

```bash
claude mcp add open-livex-wiki -- npx -y open-livex-wiki mcp --wiki /absolute/path/to/your-wiki
```

Or in `.mcp.json` (also works verbatim in Cursor's `.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "open-livex-wiki": {
      "command": "npx",
      "args": [
        "-y",
        "open-livex-wiki",
        "mcp",
        "--wiki",
        "/absolute/path/to/your-wiki"
      ]
    }
  }
}
```

#### OpenAI Codex CLI (`~/.codex/config.toml` or `.codex/config.toml`)

```toml
[mcp_servers.open-livex-wiki]
command = "npx"
args = ["-y", "open-livex-wiki", "mcp", "--wiki", "/absolute/path/to/your-wiki"]
startup_timeout_sec = 60
```

> **Windows TOML Note**: If `npx` cannot be spawned directly on Windows, invoke it via `cmd` (or `command = "npx.cmd"`):
>
> ```toml
> [mcp_servers.open-livex-wiki]
> command = "cmd"
> args = ["/c", "npx", "-y", "open-livex-wiki", "mcp", "--wiki", "C:/absolute/path/to/your-wiki"]
> startup_timeout_sec = 60
> ```

When using project-level `.codex/config.toml` generated by `olw link`, pass `--trust` on your first `codex` / `codex exec` invocation so Codex enables project-scoped MCP servers. Pass `--local` or `--cli-path <binJsPath>` to `olw link` when pointing at a local build instead of `npx`.

#### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "open-livex-wiki": {
      "command": "npx",
      "args": [
        "-y",
        "open-livex-wiki",
        "mcp",
        "--wiki",
        "/absolute/path/to/your-wiki"
      ],
      "env": {
        "OLW_WIKI_DIR": "/absolute/path/to/your-wiki"
      }
    }
  }
}
```

> **Local Monorepo Source Build**: Replace `"command": "npx", "args": ["-y", "open-livex-wiki", ...]` with `"command": "node", "args": ["/path/to/open-livex-wiki/packages/cli/dist/bin.js", "mcp", "--wiki", "/absolute/path/to/your-wiki"]`.

---

## Bundled Agent Skills (`.agents/skills/`)

Every wiki initialized via `olw init` ships with four agent-agnostic skills compatible with Claude Code, Cursor, Codex, Cline, Windsurf, and Antigravity:

| Skill | Purpose |
| --- | --- |
| `wiki-consume` | Enforces read-only 5-step discovery, bounded `dependsOn` expansion, claim-decomposed sub-queries, verbatim source figures/units, and `Assertion -> Live Evidence -> Verdict` verification. |
| `wiki-bootstrap` | Guides two-pass terminology and symbol investigation, bidirectional entry-to-downstream tracing, commit pinning, and initial scene authoring. |
| `wiki-incremental-update` | Uses `olw diff-impact` to translate source repository diffs (`pinnedCommitId..HEAD`) into targeted scene revisions. |
| `wiki-full-review` | Conducts periodic source re-verification and uncovers undocumented entry points or configuration drift. |
