# Open LiveX Wiki

**English** · [简体中文](./README_ZH.md)

**Give coding agents a map back to the source.**  
`olw` is an open-source, Git-native, OKF-compatible toolkit for building and maintaining a knowledge base around business scenarios.

[![npm version](https://img.shields.io/npm/v/open-livex-wiki?color=cb3837&logo=npm)](https://www.npmjs.com/package/open-livex-wiki)
[![Node.js >= 22](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](./package.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

![Open LiveX Wiki — Git-native, OKF-compatible source-linked knowledge map connecting domains, business scenes, and shared infrastructure](./docs/media/hero-banner.svg)

- **Find the right scenario fast.** Start with the domain, run sub-25ms inverted-index multi-query RRF discovery (with CJK/designator normalization like `FFG-62` ↔ `FFG 62`, domain-local IDF, and numbered figure/table phrase preservation), and pinpoint sub-scene chains, detail docs, and anchors.
- **Route deterministically before spending agent turns.** Use Tier-0 `olw coverage` / MCP `evaluate_route_coverage` to choose `fast_path` vs. `escalate_to_agent` based on target completeness and target-×-section `figure`/`table`/`section`/`code` modality sufficiency.
- **Verify against code and documents.** Pin scenes to Git `repositories` (`commitId`) and/or content-addressed `sources` (`sha256`) with multimodal `section`/`figure` anchors (`pageRange`, `assetId`, `[FIG-1]` handles, `scopeNote`), verbatim source unit guardrails, and Git CI gates.

### What's New in v0.3.0

Agents and file pickers can pass one structured evidence request per file, catalog scene, or report edition. Each item carries its own physical pages, modalities and optional `visualHint`. A closed range searches for evidence anywhere in the range. Set `everyPage: true` to require evidence on each page, or omit `pages` with that flag to check the whole document.

```sh
olw coverage --requests '[{"source":"archive/Survey.pdf","pages":[[2,4]],"everyPage":true,"modalities":["figure"]}]' --json
```

A non-empty `requests` array takes precedence over `targets` and works without a query. The report identifies the `resolutionMode`. An exact corpus path takes priority. If a shorter name matches multiple paths, `ambiguousSources` lists the candidates. Submit the relative path to select one.

### Try in 30 Seconds (`npx`)

```bash
npx -y open-livex-wiki init ./olw-demo
npx -y open-livex-wiki discover --wiki ./olw-demo
# Optional interactive graph at http://127.0.0.1:4173
npx -y open-livex-wiki graph serve --wiki ./olw-demo --port 4173
```

### 16-Second Product Walkthrough

![16-second product walkthrough: fragmented RAG snippets structured into an OKF graph, 5-step progressive source verification, Organic-to-Hierarchy morph, commit drift blast radius, and auto_merge governance gate](./docs/media/olw-demo-en.webp)

> **Full-resolution video**: [Watch or download the 1080p 60fps MP4 walkthrough (`olw-demo-en.mp4`)](./docs/media/olw-demo-en.mp4)

<details>
<summary><strong>Explore Dual-Layout 2× Retina Product Views (Organic &amp; Dependency Hierarchy)</strong></summary>

<br />

![Open LiveX Wiki Organic Layout — Force-directed topology highlighting domains, business scenes, shared infrastructure, dashed belongs_to edges, and solid depends_on edges](./docs/media/graph-organic@2x.webp)

*Organic Layout: Seeded force-directed topology revealing cross-domain hubs, domain membership, and direct dependencies.*

<br />

![Open LiveX Wiki Dependency Hierarchy Layout — Three-tier swimlanes with shared infrastructure column on the left, orthogonal dependency routing, and right-side 90% confidence &amp; repository inspector drawer](./docs/media/graph-hierarchy@2x.webp)

*Dependency Hierarchy Layout: Collision-free domain columns (`01 Domain / 02 Scene / 03 Infra`), orthogonal `depends_on` routing, and slide-over inspector drawer showing `90%` confidence breakdown and pinned Git repositories.*

</details>

**Documentation**: [Why Open LiveX Wiki?](#why-open-livex-wiki) · [5-Minute Quickstart](#5-minute-quickstart) · [CLI Reference](#complete-olw-cli-reference) · [MCP & Agent Setup](#mcp-server--coding-agent-setup) · [OKF Contracts & Git Gate](#canonical-okf-data-contracts--git-governance) · [Contributing](#local-development--contributing)

---

## Reference tracing and citations

Use `olw refs audit` to inspect legacy `dependsOn` edges. Preview changes with `olw refs migrate`, then add `--apply` to record `autoDependsOn`. The JSON field `unattributedDerivedEdges` lists unmarked edges that match the linker's direction. Migration adopts them as automatic by default. `olw ingest-docs --keep-edge "from->to"` and `olw refs migrate --keep-edge "from->to"` preserve a directed edge as manual. Repeat the flag for additional edges, or use `--preserve-unmarked-derived` for all matching edges. During migration, `--prune-unattributed` removes unmarked edges before rebuilding automatic links.

Use `olw refs trace --code QA-123` or MCP `trace_references` to follow a code across documents, including groups omitted from the dependency graph. Tracing suppresses repeats when a circulation notice has at least three identical copies, but keeps vouchers with distinct amounts or details. It treats a title prefix containing a code before `|` as a record label, not an organization series. The CLI's `--json` output and the `traceReferences` result report `suppressedTerminalCount` per step and in total. To include the copies, pass `--include-all-terminals` to the CLI or set `includeAllTerminals: true` in the SDK.

Use `olw discover --catalog` or `discover_scenes` with `view: "catalog"` to list up to 500 scenes with source filenames, figure counts and table availability.

For sources paginated with form feeds (`\f`), `olw ingest-docs` records each physical page's text length in `pages.md` (`olw-page-lengths`). These lengths define page boundaries, so inline `(p.N)` references and reproduced headings stay on their physical page. Citing a multi-page asset alongside a page verifies both that the quote belongs to the asset and that it appears on that page.

Re-run the same ingest command after editing a source or manifest. Managed scenes refresh when their inputs change. Unchanged files keep their timestamps.

For opaque filenames, generated summaries include the document title, and `evidenceHandles` carry `sceneTitle` so readers can select the scene by title.

Read `source.md` for verbatim text from unpaginated Markdown, text and DOCX files. Check `provenanceStatus`, `matchedSourceSha256` and `matchedLocation` when citing. A `summaryOnlyMatch` fails quote verification. Text files over 16 MiB carry a pending item directing readers to the original.

PDF ingestion requires Node.js 22.13 or later. PDF.js (`pdfjs-dist`) and `@napi-rs/canvas` render physical page images with text over images, strokes, clipping paths and rotation. Text pages with substantial two-dimensional vector graphics also receive page images. On hybrid pages, coverage requests pixel inspection when a substantive query term is missing from the text layer.

Embedded DOCX images have a scene-relative `mediaPath` and a `mediaSha256` content hash. Default figure handles follow a deterministic per-scene sequence, `FIG-<SCENE>-<N>`. When scenes share a local handle, each uses `<domain>/<scene>#<handle>` regardless of result order.

CSV and TSV sources up to 16 MiB retain all records in `rows.md`. The index summarizes dimensions across the table and previews up to 40 data rows, keeping the first 30 and last 10 on larger tables. Larger files receive a warning and a pending item directing readers to verify the raw source. CSV and TSV lookups reuse a row-offset index. Filter by column name or 1-based index with `olw rows --column`, `query_table_rows.column` or `read_scene.rowColumn`. Data rows start at 1. A quoted multiline field belongs to one record.

`traceReferences` and `olw refs trace --json` list omitted circulation copies in `suppressedSceneIds`, per step and for the whole trace. Quantified originals, explicitly cited folios, and scenes omitted only because of the result limit are not counted as copies.

When discovery’s `limit` or coverage’s `topK` cuts a multi-page continuation short, `missingContinuationSceneIds` lists the omitted segments.

`verified_verbatim` (`exactMatch: true`) means the quote equals the source, page or row slice. `verified_normalized` (`exactMatch: false`) records a match after normalization or across a page break. `matchedLocation.carrier` identifies the text used for offsets. For mapped pages, `rawPageCharOffset` and `rawSourceCharOffset` locate the quote in the original page and file (UTF-16 units). `anchor_metadata_only` (`anchorOnlyMatch`) marks a quote found only in anchor metadata. It fails verification and carries no source digest.

For multi-report visuals, supply each target’s title and qualifiers together. Cite a delivered `<domain>/<scene>`, `<domain>:<page>`, or `[handle]` with a contiguous verbatim quote. Bare source filenames such as `Foo.md` are insufficient. Check the result with `olw verify-citations --citations evidence.json` or MCP `verify_citations`. `ambiguous_reference` identifies multiple possible references, `conflicting_reference` identifies incompatible citation fields, and `page_unverified` means the quote occurs in the scene without evidence tying it to the cited page. Delivery and required groups retain page and handle scope. Repeat `--required-group` for each required group, with comma-separated alternatives. A citation JSON object can supply `evidence`, `allowedSceneIds`, and `requiredSceneGroups`.

## Why Open LiveX Wiki?

When Coding Agents work on complex, multi-repository business systems, raw coding ability is rarely the bottleneck — **business context completeness and factual freshness** are. Traditional Vector RAG pipelines retrieve semantically similar text chunks, yet leave the agent to reconstruct scene boundaries, cross-repository call chains, shared SDK constraints, and whether a retrieved snippet still matches `HEAD`.

Inspired by the Taobao Live Interaction Team's **LiveX Wiki** engineering practice, Google Cloud's **Open Knowledge Format (OKF)**, and Andrej Karpathy's **LLM Wiki**, `open-livex-wiki` enforces four first-principles constraints for Agent Knowledge Bases:

| Dimension | Traditional Vector RAG | Open LiveX Wiki (`olw`) |
| --- | --- | --- |
| **Knowledge Unit** | Fragmented text chunks or isolated class docs | **Business Scene (`<domainId>/<sceneId>`)** with explicit boundaries and L1–L4 interface chains |
| **Context Delivery** | Top-$k$ bulk injection into prompts | **5-Step Progressive Consumption** (one-line domain catalog → scene → relevant chain → bounded `dependsOn`) |
| **Truthfulness** | Static text treated as final truth | **Navigation Map + Live Verification** (`Assertion -> Live Evidence -> Verdict`, isolated `Pending Confirmations`) |
| **Lifecycle & Freshness** | Decoupled from source commits | **Commit-Pinned Git Lifecycle** (`olw diff-impact`, code symbol anchors, `olw gate` tiered CI auto-merge) |
| **Infrastructure** | Vector database and embedding service | **Zero external databases or SaaS** — pure Git + Markdown + YAML Frontmatter + static `graph.json` |

### Architecture & Division of Labor

`open-livex-wiki` strictly separates **what deterministic programs guarantee**, **what Coding Agents investigate**, and **what Git & CI govern**:

```mermaid
flowchart TB
  subgraph UserWiki["User Wiki Git Repo (olw init)"]
    CFG["wiki.config.yaml + CODEOWNERS"]
    DOM["domains/<domainId>/index.md (domain-index/v1)"]
    SCN["domains/<domainId>/<sceneId>/index.md (scene-index/v1)"]
    INF["domains/business-infrastructure/<id>/index.md (infrastructure-index/v1)"]
    SKL[".agents/skills/* + AGENTS.md"]
  end

  subgraph Engine["Deterministic Toolkit (@open-livex-wiki/*)"]
    CORE["@open-livex-wiki/core (Zod Schemas, Discovery/RRF, Coverage Router, Validator, Diff-Impact, Gate)"]
    CLI["olw CLI (--json, Authoring, Coverage, Ingest-Docs, Linker, Graph Server)"]
    MCP["@open-livex-wiki/mcp (14 Read-Only Stdio Tools)"]
    UI["@open-livex-wiki/graph-ui (Organic + Dependency Hierarchy SPA)"]
    EVAL["@open-livex-wiki/eval (4D Routing F1, All-Scenes Hit Rate, Escalation Calibration)"]
  end

  subgraph Agents["Agent-Agnostic Runtimes"]
    AG["Claude Code / Cursor / Codex / Antigravity / Windsurf"]
  end

  subgraph LiveRepos["Live Source Repositories & Git CI"]
    GIT["Pinned commitId vs HEAD + Code Symbol Anchors"]
    GATE["GitHub Actions + olw gate (auto_merge | maintainer_review | blocked)"]
  end

  UserWiki --> CORE
  CORE --> CLI
  CORE --> MCP
  CORE --> UI
  CORE --> EVAL
  MCP <--> AG
  CLI <--> AG
  SKL --> AG
  GIT --> CORE
  AG -->|"Verify Live Code & Propose Candidate PRs"| GATE
  GATE -->|"Controlled Merge"| UserWiki
```

### 5-Step Progressive Consumption Protocol

Both `@open-livex-wiki/mcp` and `.agents/skills/wiki-consume/SKILL.md` enforce a **strictly read-only** progressive navigation flow with explicit stop conditions:

```mermaid
flowchart LR
  S1["1. Discover Domains (One-line summary + aliases)"] --> S2["2. Select Scene (Read domain boundary + scene index.md)"]
  S2 --> S3["3. Select Core Chain (L1 API -> L2 Orch -> L3 Core -> L4 Deps)"]
  S3 --> S4["4. Expand Direct Dependencies (Bounded depth + visited guard)"]
  S4 --> S5["5. Verify Live Sources (Assertion -> Live Evidence -> Verdict)"]
```

**Hard Stop Rules**:
- **Stop on sufficient evidence**: Stop expanding once entry points, constraints, and direct dependencies are confirmed.
- **Stop on cycle or miss**: Track `visited` scenes; if a domain or scene is missing, report a **knowledge coverage gap** instead of guessing.
- **Never trust `4. Pending Confirmations`**: Unverified items are strictly isolated and must never be treated as established facts.
- **Never infer "no impact" on unreachable sources**: Broken code anchors or missing checkouts surface explicit verification warnings.

### What's New in v0.2.1

`open-livex-wiki` v0.2.1 hardens multi-report RAG routing accuracy, search latency, and numeric fidelity based on real-world multi-document financial & engineering audit benchmarks:

- **Target-×-Section Modality Gate Calibration (`olw coverage` / `evaluate_route_coverage`)**: Verifies required `figure`/`table`/`section`/`code` evidence per matched target and section scope—preventing unrelated cover or overview images from falsely satisfying a section chart requirement.
- **Sub-25ms Inverted-Index CJK/Designator Search with Domain-Local IDF**: Accelerates large-wiki discovery across CJK bigrams and alphanumeric designators (`FFG-62` ↔ `FFG 62`) using an in-memory inverted index and domain-local IDF weighting so domain-scoped queries do not drown rare specialist terms.
- **Numbered Figure/Table Phrase Preservation**: Keeps numbered references such as `Figure 3`, `Table 2`, and `图 4` intact during tokenization and anchor matching so figure/table lookups land on the exact anchor.
- **Claim-Decomposed & Verbatim-Unit Consumption Rules**: MCP server instructions, `evaluate_route_coverage` / `read_scene` guidance, and `wiki-consume` / `AGENTS.md` templates now enforce one focused sub-query per required claim in `queries: [...]` and require retaining verbatim source figures + units alongside any unit conversion (e.g. `$126,495 million (1,264.95 亿美元)`) while honoring `scopeNote` qualifiers.

### What's New in v0.2.0

`open-livex-wiki` v0.2.0 generalizes the Git-native OKF architecture from pure source-code knowledge bases to **high-recall, multimodal Agentic RAG routing** at multi-thousand-scene scale:

- **Tier-0 Deterministic Router for Agentic RAG (`olw coverage` / MCP `evaluate_route_coverage`)**: Evaluates target completeness, required evidence modalities (`figure`, `table`, `section`, `code`), `minConfidence`, and active `Pending Confirmations` before invoking an expensive exploratory agent—returning `fast_path` (with deterministic citation `evidenceHandles`) or `escalate_to_agent` with explicit gap reasons.
- **High-Recall Discovery & Sub-Second Scale**: Normalizes alphanumeric designators (`FFG-62` ↔ `FFG 62` ↔ `FFG62`, `QRA-2025` ↔ `QRA 2025`), applies Corpus IDF weighting (`>= 8` scenes), supports **Multi-Query RRF** (`--queries` / `queries`), returns sub-scene pinpointing (`matchedChains`, `matchedDetails`, `matchedAnchors`), and uses a bounded-concurrency parallel `loadWiki` + stat-fingerprinted MCP cache for sub-second startup across 3,000+ scenes.
- **Hybrid Source Pinning & Multimodal Evidence Sidecars**: Scenes can pin Git `repositories` (`commitId`) and/or content-addressed document/dataset `sources` (`sha256`, `localPath`, `pageCount`), attach `document`/`section`/`figure`/`dataset` `anchors` with `pageRange`, `sectionTitle`, `assetId`, short citation handles (`[FIG-1]`), and `scopeNote` footnote qualifiers, and bootstrap corpus folders deterministically via `olw ingest-docs`.
- **Extended Routing Eval Metrics (`olw eval route`)**: Adds strict multi-target **`allExpectedScenesHitRate`** across `all`, `fully_covered`, and `partially_uncovered` slices plus **`escalationCalibration`** (`evaluatedItems`, `matchedDecisionCount`, `accuracy`, `falseFastPathCount`, `unnecessaryEscalationCount`) when datasets/predictions annotate `expectedDecision` / `decision`.

---

## Monorepo Architecture

`open-livex-wiki` decouples the **open-source framework toolkit** (this monorepo) from **lightweight user wiki repositories** (scaffolded via `olw init`):

```text
open-livex-wiki/
├── packages/
│   ├── core/               # @open-livex-wiki/core — Canonical OKF Zod schemas, JSON Schemas, loader, progressive discovery, relations, validator, diff-impact, governance gate, graph builder
│   ├── cli/                # open-livex-wiki (bin: olw) — Unified CLI, static graph server, and starter scaffolder
│   ├── mcp/                # @open-livex-wiki/mcp — Read-only MCP Server over stdio with 5-step consumption guidance
│   ├── graph-ui/           # @open-livex-wiki/graph-ui — React 19 + Tailwind + Cytoscape SPA (Organic & Dependency Hierarchy layouts)
│   └── eval/               # @open-livex-wiki/eval — 4D Routing F1 harness (covered vs. uncovered split) & consumption log analyzer
├── templates/
│   └── wiki-starter/       # Production-ready wiki template scaffolded by `olw init` (AGENTS.md, 4 Skills, 3 GitHub Actions workflows)
├── examples/
│   └── demo-wiki/          # Runnable synthetic LiveX Wiki + deterministic local Git repo fixtures + 8-task routing benchmark
└── scripts/
    └── demo-verify.mjs     # Zero-mock end-to-end verification suite (`pnpm demo:verify`)
```

| Package | Description |
| --- | --- |
| [`@open-livex-wiki/core`](./packages/core) | Sole authoritative implementation of OKF schemas (`domain-index/v1`, `scene-index/v1`, `infrastructure-index/v1`, `livex-graph/v1`), parallel sub-second `loadWiki`, designator-normalized & Corpus-IDF discovery with Multi-Query RRF, Tier-0 `evaluateRouteCoverage`, cycle-safe dependency traversal, Git & content-addressed `sources` (`sha256`) validation, `analyzeDiffImpact`, and `evaluateGovernanceGate`. |
| [`open-livex-wiki`](./packages/cli) | `olw` CLI providing authoring scaffolds (`init --bare`, `domain new`, `scene new`, `ingest-docs`, `schema`), Tier-0 routing (`olw coverage`), cross-repo linking (`olw link`), human-readable reports, and deterministic `--json` outputs. |
| [`@open-livex-wiki/mcp`](./packages/mcp) | Model Context Protocol server exposing 14 read-only tools (including `evaluate_route_coverage`, `detailName` reads, batch `read_scenes`, and a stat-fingerprinted wiki cache) with embedded progressive consumption prompts. |
| [`@open-livex-wiki/graph-ui`](./packages/graph-ui) | Interactive light-theme knowledge graph SPA supporting **Organic** and **Dependency Hierarchy** layouts, `⌘K`/`Ctrl+K` search, health and staleness filters, and a Markdown detail drawer. |
| [`@open-livex-wiki/eval`](./packages/eval) | Offline and CI evaluation suite computing 4-dimension (`domain`, `scene`, `repo`, `chain`) Precision/Recall/F1, **Normalized F1** across `fully_covered` vs. `partially_uncovered` task groups, strict `allExpectedScenesHitRate`, `escalationCalibration`, and consumption telemetry metrics. |

---

## 5-Minute Quickstart

### Prerequisites
- **Node.js** `>= 22`
- **Git** `>= 2.30`

### 1. Install from npm (Recommended)

Install `open-livex-wiki` globally to get the `olw` CLI everywhere:

```bash
npm install -g open-livex-wiki
# or with pnpm:
# pnpm add -g open-livex-wiki

olw --version
```

### 2. Initialize, Author & Link Your Team Wiki Repository

```bash
# Option A: Scaffold a starter wiki with sample domains/scenes
olw init ./my-team-wiki --name my-team-wiki

# Option B (Recommended for real projects): Initialize a clean bare wiki pre-wired to local Git repos
olw init ./my-team-wiki --bare --name my-team-wiki --repo ../core-service --repo ../shared-sdk
olw domain new user-growth --title "User Growth" --wiki ./my-team-wiki
olw domain new business-infrastructure --title "Business Infrastructure" --infra --wiki ./my-team-wiki
olw scene new business-infrastructure/shared-config --title "Shared Config SDK" --repo ../shared-sdk --wiki ./my-team-wiki
olw scene new user-growth/daily-check-in --title "Daily Check-In" --repo ../core-service --depends-on business-infrastructure/shared-config --wiki ./my-team-wiki

# Inspect canonical OKF Markdown/YAML templates & JSON Schemas anytime
olw schema

# Link a business code or QA repository to consume this wiki via Codex / Claude / Cursor MCP
olw link ../core-service --wiki ./my-team-wiki

# Validate OKF schemas, required sections, and graph integrity strictly
olw validate --wiki ./my-team-wiki --strict

# Progressive domain discovery, relations, and interactive Knowledge Graph Viewer
olw discover --wiki ./my-team-wiki
olw graph serve --wiki ./my-team-wiki --port 4173
```

`olw init` scaffolds a standalone Git-ready repository containing `wiki.config.yaml`, `AGENTS.md`, `MAINTENANCE.md`, `CODEOWNERS`, `.agents/skills/{wiki-consume,wiki-bootstrap,wiki-incremental-update,wiki-full-review}/SKILL.md`, and `.github/workflows/{wiki-ci,wiki-daily-sync,wiki-weekly-review}.yml` (plus starter `domains/` unless `--bare` is passed).

### 3. Zero-Install via `npx`

Prefer not to install globally? Run any `olw` command directly with `npx`:

```bash
npx open-livex-wiki init ./my-team-wiki --name my-team-wiki
npx open-livex-wiki validate --wiki ./my-team-wiki --strict
npx open-livex-wiki discover --wiki ./my-team-wiki
npx open-livex-wiki graph serve --wiki ./my-team-wiki --port 4173
```

### 4. Programmatic SDK Usage

To embed OKF parsing, progressive discovery, validation, diff-impact analysis, or governance gates in your own Node.js tooling or CI scripts:

```bash
npm install @open-livex-wiki/core
```

> All scoped packages (`@open-livex-wiki/core`, `@open-livex-wiki/mcp`, `@open-livex-wiki/eval`, `@open-livex-wiki/graph-ui`) are published publicly on npm alongside the `open-livex-wiki` CLI. Want to explore the bundled multi-domain `examples/demo-wiki` or contribute from source? See [Local Development & Contributing](#local-development--contributing).

---

## Complete `olw` CLI Reference

Every read and validation command supports `--json` for deterministic agent and CI consumption. All paths and canonical scene IDs (`<domainId>/<sceneId>`) use POSIX forward slashes (`/`) across Windows, macOS, and Linux.

| Command | Description | Key Options |
| --- | --- | --- |
| `olw init [dir]` | Scaffold a new Open LiveX Wiki repository (starter or empty `--bare` layout) | `--bare`, `--repo <localRepoDir>` (repeatable), `--name <name>`, `--template <dir>`, `--force`, `--json` |
| `olw domain new <domainId>` | Create a schema-valid `domains/<domainId>/index.md` (`domain-index/v1`) | `--title <title>`, `--summary <text>`, `--aliases <csv>`, `--maintainers <csv>`, `--infra`, `--force`, `--wiki <dir>`, `--json` |
| `olw scene new <sceneRef>` | Create a strict-valid `scene-index/v1` or `infrastructure-index/v1` with auto-pinned Git `HEAD` SHA & `###` chain template (defaults to `0.85` draft confidence until verified) | `--title <title>`, `--kind <scene\|infrastructure>`, `--repo <dirOrName>` (repeatable), `--paths <csv>`, `--depends-on <csv>`, `--confidence <n>`, `--verified`, `--wiki <dir>`, `--json` |
| `olw schema [contract]` | Display canonical copy-pasteable Markdown/YAML examples and exported JSON Schemas | `[domain-index/v1 \| scene-index/v1 \| infrastructure-index/v1 \| wiki-config/v1]`, `--json` |
| `olw link [targetProjectDir]` | Wire a business code or QA repo to consume `<wikiDir>` (`.agents/skills/wiki-consume`, `.codex/config.toml`, `.mcp.json`, `.agents/plugins/open-livex-wiki/`, bounded `AGENTS.md`) | `--wiki <wikiDir>`, `--repos-dir <dir>`, `--local`, `--cli-path <binJsPath>`, `--json` |
| `olw repos list` | List all unique source repositories declared across `wiki.config.yaml` and scenes | `--wiki <dir>`, `--json` |
| `olw repos sync` | Clone or fetch declared source repositories into `--repos-dir` for CI diff-impact & anchor checks | `--repos-dir <dir>` (`".repos"` or `OLW_REPOS_DIR`), `--wiki <dir>`, `--json` |
| `olw discover` | Level-1 domain discovery and Level-2 scene discovery with designator normalization, Corpus IDF, Multi-Query RRF, and sub-scene pinpointing (`matchedChains`, `matchedDetails`, `matchedAnchors`) | `--domain <id>`, `--query <q>`, `--queries <q...>`, `--limit <n>`, `--kind <scene\|infrastructure\|all>`, `--wiki <dir>`, `--json` |
| `olw coverage [query]` | Tier-0 deterministic route coverage gate returning `fast_path` vs. `escalate_to_agent`, target/modality checks, and deterministic `evidenceHandles` | `--requests <json>`, `--queries <q...>`, `--targets <t...>`, `--modality <figure\|table\|section\|code...>`, `--top-k <n>`, `--min-confidence <n>`, `--domain <id>`, `--wiki <dir>`, `--json` |
| `olw ingest-docs <inputPath>` | Import Markdown, text, CSV/TSV, PDF, DOCX, or a JSON manifest as SHA-256-pinned scenes | `--domain <id>`, `--source <sourceId>`, `--maintainers <csv>`, `--keep-edge "from->to"` (repeatable), `--preserve-unmarked-derived`, `--wiki <dir>`, `--json` |
| `olw rows <sceneId>` | Read original CSV/TSV records by text or one-based row range | `--query <q>`, `--range <start:end>`, `--context <n>`, `--limit <n>`, `--wiki <dir>`, `--json` |
| `olw sql [query]` | Query the rebuildable `.olw/query.sqlite` cache. SQL requires FTS5 and `setAuthorizer` (e.g. Node 24.10+); other commands do not. | `--schema`, `--param`, `--params-json`, `--max-rows`, `--in-memory`, `--rebuild`, `--build-only`, `--wiki`, `--json` |
| `olw relations <sceneId>` | Follow dependencies or dependents. `both` and `undirected` follow either direction at each hop. | `--direction <both\|deps\|dependents\|undirected>` (default `"both"`), `--depth <n>` (default `"1"`), `--wiki <dir>`, `--json` |
| `olw validate` | Validate frontmatter schemas, folder IDs, required sections, graph, Git anchors, and content-addressed `sources` (`sha256`) | `--strict`, `--check-anchors`, `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--wiki <dir>`, `--json` |
| `olw gate` | Evaluate tiered Git governance gate (`auto_merge` \| `maintainer_review` \| `blocked`) | `--base <ref>` (`"HEAD~1"`), `--head <ref>` (`"HEAD"`), `--strict`, `--check-anchors`, `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--wiki <dir>`, `--json` |
| `olw diff-impact` | Compare pinned Git `commitId` & document `sources[].sha256` against live sources and propagate 1-hop dependents | `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--target-ref <ref>` (`"HEAD"`), `--no-dependents`, `--wiki <dir>`, `--json` |
| `olw graph build` | Export static Graph UI SPA bundle and `graph.json` (`livex-graph/v1`) | `--out <dir>` (`<wiki>/dist-graph`), `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--no-markdown`, `--wiki <dir>`, `--json` |
| `olw graph serve` | Serve interactive Graph UI with live `/graph.json` (and lazy Markdown fetch with `--no-markdown`) | `--port <port>` (`"4173"`), `--host <host>` (`"127.0.0.1"`), `--allow-remote`, `--token <token>`, `--repos-dir <dir>` (or `OLW_REPOS_DIR`), `--no-markdown`, `--wiki <dir>` |
| `olw eval route` | Compute 4D routing Precision/Recall/F1, covered/uncovered Normalized F1, `allExpectedScenesHitRate`, and `escalationCalibration` | `--dataset <file>`, `--predictions <file>`, `--wiki <dir>`, `--json` |
| `olw eval logs` | Summarize consumption telemetry logs (relevance, adoption, mismatch breakdown) | `--file <file>`, `--json` |
| `olw eval run` | Execute an `olw-eval-suite/v1` benchmark (`deterministic`, `external` stdin/stdout SUT, or `predictions`) with `pass@1` / `pass^k` grading | `--suite <file>`, `--sut <kind>`, `--cmd <bin>`, `--arg <v>` (repeatable), `--trials <k>`, `--out <file>`, `--fail-below <rate>`, `--json` |
| `olw eval compare` | Run paired exact/chi-square McNemar & 10,000-sample paired bootstrap 95% CI comparison between two `olw-eval-run/v1` snapshots | `--baseline <file>`, `--candidate <file>`, `--fail-on-regression`, `--out <file>`, `--json` |
| `olw eval generate` | Generate a deterministic seeded procedural OKF wiki and paired anti-contamination L1/L2 eval suites | `--preset analytical-ledger`, `--seed <seed>`, `--count <n>`, `--out <dir>`, `--json` |
| `olw eval scale` | Run Track 5 deterministic multilingual corpus (100/1,000/3,000 pages) & 500-scene dependency graph scale benchmark | `--pages <csv>`, `--scenes <n>`, `--iterations <n>`, `--compare <baseline>`, `--out <file>`, `--fail-on-regression`, `--json` |
| `olw mcp` | Launch the read-only LiveX Wiki MCP server over `stdio` with capability-adaptive tool exposure | `--wiki <dir>`, `--profile <auto\|core\|full>` (default `auto`; supports `OLW_WIKI_DIR`, `OLW_REPOS_DIR`, `OLW_MCP_PROFILE`) |

<details>
<summary><strong>Show common CLI examples</strong></summary>

```bash
# JSON discovery with Multi-Query RRF for programmatic or Coding Agent consumption
olw discover --wiki ./my-team-wiki --queries "QRA 2025 figure" "daily check-in" --limit 5 --json

# Tier-0 deterministic route coverage gate (fast_path vs. escalate_to_agent)
olw coverage "QRA 2025 retention figure" --wiki examples/demo-wiki --modality figure --json

# Ingest local Markdown/text corpus or manifest JSON into SHA-256 pinned scenes
olw ingest-docs ./reports --wiki ./my-team-wiki --domain audit-reports --source quarterly-reports --json

# Inspect and sync declared source repositories for CI diff-impact & anchor checks
olw repos list --wiki ./my-team-wiki --json
olw repos sync --wiki ./my-team-wiki --repos-dir ./.repos --json

# CI Governance Gate between PR base and head commits (exits 1 if "blocked", 0 otherwise)
olw gate --wiki ./my-team-wiki --base origin/main --head HEAD --strict --json

# Build static Graph UI + graph.json for GitHub Pages deployment
olw graph build --wiki examples/demo-wiki --out ./dist-pages

# Run 4D Routing Benchmark & Consumption Telemetry Report
olw eval route \
  --wiki examples/demo-wiki \
  --dataset examples/demo-wiki/eval/routing-dataset.json \
  --predictions examples/demo-wiki/eval/routing-predictions.json

olw eval logs --file examples/demo-wiki/eval/consumption-logs.json

# Run Track 5 multilingual & 500-scene graph scale benchmark
olw eval scale --pages 100,1000,3000 --scenes 500

# Run MCP server with adaptive profile (default) or explicit full 14-tool mode
olw mcp --wiki ./my-team-wiki --profile auto
olw mcp --wiki ./my-team-wiki --profile full
```

</details>

---

## MCP Server & Coding Agent Setup

> **Fastest Setup for Business Code / QA Repos**: Run `olw link /path/to/your-app-repo --wiki /absolute/path/to/your-wiki [--repos-dir /path/to/repos]` to automatically configure `.codex/config.toml`, `.mcp.json`, `.agents/skills/wiki-consume/SKILL.md`, and an idempotent `<!-- open-livex-wiki:start -->` section inside your project's `AGENTS.md` without overwriting existing instructions.

`olw mcp --wiki <path>` (or `packages/mcp/dist/stdio.js`) supports **up to 14 read-only tools** backed by a fast stat-fingerprinted wiki cache, annotated with `readOnlyHint: true`. By default (`--profile auto`), stdio startup inspects the wiki's actual assets and exposes only matching tools with compact schemas/instructions (e.g., 8 tools for pure codebase wikis, cutting per-turn prompt overhead by 53%–63% and end-to-end prompt tokens by 43%–48% across `trials=3` paired benchmarks). Pass `--profile core` for the minimal 8 core tools or `--profile full` (or `OLW_MCP_PROFILE=full`) to expose all 14 tools unconditionally:

1. `discover_domains` — Compact one-line-per-domain catalog with aliases, scene counts, relevance scores, optional multi-query RRF (`queries`) & `limit`, match snippets, and automatic full-catalog fallback on zero-hit queries.
2. `discover_scenes` — High-recall, sub-25ms inverted-index scene and infrastructure discovery supporting `domainId`, `query`, claim-decomposed multi-query RRF `queries`, `limit`, `kind`, CJK & alphanumeric designator normalization (`FFG-62` ↔ `FFG 62`), domain-local IDF weighting, numbered figure/table phrase preservation, and sub-scene pinpointing (`matchedChains`, `matchedDetails`, `matchedAnchors`).
3. `evaluate_route_coverage` — Pass `requests` for file, report, page and modality references. Each item identifies a `source`, `sceneId`, or `target`. The Tier-0 deterministic coverage gate returns `fast_path` vs. `escalate_to_agent` after checking target completeness, target-×-section required modalities (`figure`, `table`, `section`, `code`), `minConfidence`, and active `Pending Confirmations`, with short citation `evidenceHandles` (`[FIG-1]`, `[SEC-1]`), `scopeNote` qualifiers, and verbatim source unit guidance.
4. `read_domain` — Read full domain `index.md` identity, boundaries, and member scene list.
5. `read_scene` — Read scene or infrastructure `index.md` (or a specific sibling detail file via `detailName`) with token-budgeted progressive disclosure: `detailLevel` (`"frontmatter" | "chains" | "full"`), optional `chainId`, resolved local repository & corpus `Sources` (`localPath`), multimodal `Anchors` (`[handle]`, `pageRange`, `assetId`, `scopeNote`), `maxChars` cap, verbatim numeric/unit guardrails, and prominent `Pending Confirmations` warnings.
6. `read_scenes` — Batch-read 1 to 10 scenes/infrastructure entries inside a **single** `<untrusted_wiki_content>` envelope to eliminate repeated per-call framing overhead when comparing candidate scenes or expanding direct dependencies.
7. `get_relations` — Cycle-safe dependency and dependent lookup with `direction`, bounded `depth` (`1..5`), and `visited` set tracking.
8. `validate_wiki` — Run structural, schema, section, graph, Git anchor, and content-addressed `sources` (`sha256`) checks (honoring `OLW_REPOS_DIR`).
9. `analyze_diff_impact` — Detect stale scenes (from Git commit drift or corpus `sha256` drift), broken anchors, remote-tracking drift, and 1-hop reverse dependents against local source checkouts (honoring `OLW_REPOS_DIR`).
10. `trace_references` — Follow shared reference codes across documents with a bounded hop and scene budget.
11. `verify_citations` — Check delivered scene, page, or anchor citations and their verbatim quotes.
12. `query_table_rows` — Select CSV/TSV records by text or row range, with optional neighboring rows. `read_scene` also accepts `rowQuery` and `rowRange`. Its default 32,000-character view keeps the head and tail of a large table.
13. Use `render_pdf_page` or `olw render-page <sceneId> --page 2 --out page.png` to inspect a physical PDF page. Rendering checks the recorded or supplied source SHA-256 and reports both the source and PNG digests.
14. `query_wiki_sql` — Join CSV/TSV rows, count records across scenes, search full physical pages, or trace reference codes. Use `olw sql --schema` for columns and examples; verify final evidence with `verify_citations`.

### Claude Code (`.mcp.json` or CLI)

```bash
claude mcp add open-livex-wiki -- npx -y open-livex-wiki mcp --wiki /absolute/path/to/your-wiki
```

Or add it to `.mcp.json` at your project root:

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

### Cursor (`.cursor/mcp.json`)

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

### OpenAI Codex CLI (`~/.codex/config.toml` or `.codex/config.toml`)

Add `open-livex-wiki` to your user-level `~/.codex/config.toml` or project-level `.codex/config.toml`:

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

Beyond MCP tools, OpenAI Codex also natively reads `AGENTS.md` and `.agents/skills/` (`wiki-consume`, `wiki-bootstrap`, `wiki-incremental-update`, `wiki-full-review`) inside any wiki repository initialized with `olw init`, automatically enforcing the read-only 5-step Progressive Consumption protocol and structured maintenance workflows. When using project-level `.codex/config.toml` generated by `olw link`, pass `--trust` on your first `codex` / `codex exec` invocation in that repository so Codex enables project-scoped MCP servers (and pass `--local` or `--cli-path <binJsPath>` to `olw link` when running from a local build instead of `npx`).

### Antigravity (`mcp_config.json`)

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

> **Local Monorepo Source Build**: If you are running from a local checkout instead of npm, replace `"command": "npx", "args": ["-y", "open-livex-wiki", ...]` with `"command": "node", "args": ["/path/to/open-livex-wiki/packages/cli/dist/bin.js", "mcp", "--wiki", "/absolute/path/to/your-wiki"]`.

### Bundled Agent Skills (`.agents/skills/`)

Every wiki initialized via `olw init` ships with four concise, agent-agnostic skills compatible with Claude Code, Cursor, Codex, Cline, Windsurf, and Antigravity:
- **`wiki-consume`**: Enforces read-only 5-step discovery, bounded `dependsOn` expansion, and `Assertion -> Live Evidence -> Verdict` verification.
- **`wiki-bootstrap`**: Guides two-pass terminology and symbol investigation, bidirectional entry-to-downstream tracing, commit pinning, and initial scene authoring.
- **`wiki-incremental-update`**: Uses `olw diff-impact` to translate source repository diffs (`pinnedCommitId..HEAD`) into targeted scene revisions.
- **`wiki-full-review`**: Conducts periodic source re-verification and uncovers undocumented entry points or configuration drift.

---

## Canonical OKF Data Contracts & Git Governance

### 1. Three Document Schemas (`domains/<domainId>/...`)

| Schema | Path Pattern | Purpose & Contract Highlights |
| --- | --- | --- |
| `domain-index/v1` | `domains/<domainId>/index.md` | Declares `domainId` (must match folder name), `title`, business jargon `aliases`, `summary`, `maintainers`, and the required **`Domain Identity & Boundaries`** section. |
| `scene-index/v1` | `domains/<domainId>/<sceneId>/index.md` | Core business or knowledge unit. Declares `confidence` in `[0, 1]` (enforced `=== min(confidenceBreakdown)` when breakdown is present), `dependsOn` (`<domainId>/<sceneId>`), commit-pinned Git `repositories` (`7..40` hex SHA, may be `[]` for pure corpus scenes), optional content-addressed `sources` (`source`, `path`, 64-char `sha256`, `pageCount`), optional code or multimodal `anchors` (`interface`/`class`/`function`/`config`/`table`/`document`/`section`/`figure`/`dataset`, `pageRange`, `sectionTitle`, `assetId`, short `handle` like `FIG-1`, `scopeNote`), and **4 mandatory Markdown sections**:<br/>`1. Business Background`<br/>`2. Change History`<br/>`3. Chain Details` (L1 → L2 → L3 → L4)<br/>`4. Pending Confirmations` (`None` when clean) |
| `infrastructure-index/v1` | `domains/business-infrastructure/<sceneId>/index.md` | Cross-domain SDKs, configuration centers, and experiment frameworks, plus optional sibling detail docs (such as `initBiz.md` and `getData.md`). Protected from auto-merge. |

> **Notes**: Canonical Chinese section heading equivalents are also supported by the parser alongside the English headings listed above. Export standard JSON Schemas programmatically via `exportJsonSchemas()` from `@open-livex-wiki/core`.
>
> **Repository `localPath` Resolution (`wiki.config.yaml`)**: When `repositories[].localPath` is configured, relative paths (e.g. `../repos/core-service`, POSIX `/` recommended) are resolved relative to the **directory containing `wiki.config.yaml`**, while absolute host paths are resolved as-is. When `localPath` is omitted, `--repos-dir <dir>` falls back to `<reposDir>/<org/repo>`, `<reposDir>/<org/repo>.git`, `<reposDir>/<repoName>`, and `<reposDir>/<repoName>.git`.

### 2. Tiered Git Governance Gate (`olw gate`)

`olw gate --base <ref> --head <ref>` combines structural and graph validation with Git diff inspection (evaluating baseline governance thresholds from `baseRef`) to return one of three deterministic release decisions for CI workflows (`wiki-ci.yml`):

| Decision | Exit Code | Trigger Conditions |
| --- | --- | --- |
| **`blocked`** | `1` | Any Zod frontmatter error, folder/ID mismatch, missing required Markdown section, dangling `dependsOn`, broken anchor (with `--check-anchors`), or strict warning. |
| **`maintainer_review`** | `0` | Any file deletion or rename, any edit to governance files (`wiki.config.yaml`, `AGENTS.md`, `MAINTENANCE.md`, `CODEOWNERS`, `.github/`, `.agents/`), any `domain-index/v1` or `infrastructure-index/v1` edit, any touched scene with `confidence < 0.9`, or any touched scene with active unresolved items under `4. Pending Confirmations`. |
| **`auto_merge`** | `0` | Diff only adds or updates `scene-index/v1` documents, all touched scenes satisfy `confidence >= 0.9` with zero unresolved pending confirmations, and all structural and graph checks pass. |

### 3. 4D Routing Evaluation & Coverage-Split Normalized F1 (`olw eval route`)

To separate **knowledge coverage gaps** from **agent routing accuracy**, `@open-livex-wiki/eval` classifies every benchmark requirement against the current wiki catalog before scoring across four dimensions (**`domain`**, **`scene`**, **`repo`**, **`chain`**):

- **`fully_covered`**: Every expected ground-truth scene exists in the wiki.
- **`partially_uncovered`**: At least one expected ground-truth scene is not yet modeled in the wiki.
- **`unscoped`**: Tasks with empty `expected.scenes` are isolated from `partially_uncovered` so they never distort coverage-split Precision/Recall/F1.
- **`normalizedF1`**: Computed per dimension as $\text{Group } F_1 \div \text{All-Tasks } F_1$ (where `all` = `1.00`), reproducing the LiveX Wiki evaluation methodology. Live CLI results on `examples/demo-wiki/eval/` (8 tasks: 5 fully covered, 3 partially uncovered):

| Dimension | All F1 (Base) | Fully Covered F1 | Fully Covered Norm F1 | Partially Uncovered F1 | Partially Uncovered Norm F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `domain` | 86.7% (1.00) | 100.0% | **1.15** | 50.0% | **0.58** |
| `scene` | 81.1% (1.00) | 100.0% | **1.23** | 22.2% | **0.27** |
| `repo` | 96.8% (1.00) | 100.0% | **1.03** | 88.9% | **0.92** |
| `chain` | 80.0% (1.00) | 100.0% | **1.25** | 40.0% | **0.50** |

Predictions may also include optional **Agent Execution Trajectory** telemetry (`toolCalls`, `latencyMs`, `tokensUsed`, `verifiedLiveSources`, `adoptedPendingItems`), which `olw eval route` aggregates into `trajectorySummary` to flag unverified live sources and prohibited adoption of `4. Pending Confirmations`.

In v0.2.0, `olw eval route` also reports:
- **`allExpectedScenesHitRate`** (`allExpectedScenesHitCount` / `taskCount`) on `all`, `fully_covered`, and `partially_uncovered` slices — measuring strict multi-entity completeness where **every** expected scene must be retrieved.
- **`escalationCalibration`** (when dataset items include `expectedDecision` and predictions include `decision` in `"fast_path" | "escalate_to_agent"`) — tracking `evaluatedItems`, `matchedDecisionCount`, `accuracy`, `falseFastPathCount`, and `unnecessaryEscalationCount` to validate Tier-0 routing thresholds.

---

## Empirical Benchmarks (Dual-Model Matrix)

All benchmark suites, adapters (`bare-agent`, `bm25-rag`, `hybrid-rag-rerank`, `olw-mcp --profile auto`), seeded corpus generators, and raw archived baselines live in [`benchmarks/`](./benchmarks/README.md) with paired McNemar & 10,000-resample Paired Bootstrap 95% CI reporting:

- **Track 1 Multi-Repo Code Repair (4 repos / 470 TypeScript files, 12 cross-repo edit + hidden-test tasks)**:
  - **`deepseek-flash` (`trials=3`)**: `olw-mcp-auto` achieves **100.00% `pass^3`** (vs `bare-agent` **75.00%**), cutting avg latency **`-25.6%`** (`22.28 s -> 16.56 s`), uncached prompt tokens **`-43.3%`** (`465k -> 264k` in `v0.6.0`; `284k` in `v0.7.0-dev`), and outperforming `hybrid-rag-rerank` in uncached context (`-33%`–`-38%`), tool P50 (`2.3×`–`3.0×` faster), and Context Utilization (**`4.40%`–`4.54%` vs `2.41%`**).
  - **`gpt-6-astra` (`trials=2`)**: `olw-mcp-auto` (`v0.7.0-dev` inline discovery anchors) achieves **100.00% `pass^2` (24/24)** while cutting Avg Latency **`-4.65 s` (`-15.8%`)**, Avg Prompt Tokens **`-31.2%`**, and Uncached Prompt Tokens **`-31.0%`** (`111.9k -> 77.2k`) vs `bare-agent` (all 95% Bootstrap CIs `improved`), and beating `hybrid-rag-rerank` on P95 latency (**`36.09 s` vs `40.05 s`**), Tool P50 (**`2.3×` faster**), and Uncached Context (**`-27.4%`**).
- **Track 2 & Track 4 Enterprise Analytical & Adversarial Blind Suite (`v0.6.0-blind-hard-r1`, 183 KB: 96-page register, 1,298 CSV/TSV rows, 32k manual, CN→EN clauses, spoofed headings, pending isolation)**:
  - **`deepseek-flash` (`trials=3`)**: `olw-mcp-auto` (`v0.7.0-dev`) reaches **100.00% `pass^3` (48/48)** vs `bare-agent` **75.00%**, `bm25-rag` **87.50%** (spoof `0/3`), `hybrid-rag-rerank` **81.25%** (spoof `0/3`) — cutting **uncached prompt tokens by `70.2%`–`76.6%` (`3.36×`–`4.28×`)** with `2.95%` Context Utilization.
  - **`gpt-6-astra` (`trials=2`)**: `olw-mcp-auto` (`v0.7.0-dev`) reaches **100.00% `pass^2` (32/32)** (vs `hybrid-rag-rerank` **93.75%**) while cutting **uncached prompt tokens by `3.83×` vs `bare-agent` and `4.91×` vs `hybrid-rag-rerank`** (`57.2k` vs `219.1k` / `280.7k`), achieving **`5.33%` Context Utilization** (significantly `improved` over both baselines) and **`79.8 ms` Tool P50** (`21.5×` faster than `hybrid-rag-rerank`).
- **Track 5 Deterministic Scale & Multilingual Gate (`pnpm eval:scale`, enforced in CI)**:
  - **3,000-page Latin+ZH+JA+KO corpus (1.39 MB)**: Cold SQL build `150.9 ms`, Warm open `8.5 ms`, FTS5 trigram P95 `2.03 ms` (`100%` recall), 2-char CJK `LIKE` P95 `9.69 ms` (`100%` recall), spoofed heading guard `BLOCKED`.
  - **500-scene dependency graph**: 3-hop reverse traversal P95 `1.38 ms` (`getRelations`) / `2.59 ms` (SQL `WITH RECURSIVE`), `100%` recall.

See [`benchmarks/README.md`](./benchmarks/README.md) for full tables, statistical CIs, reproduction commands, and archived JSON snapshots.

---

## Interactive Knowledge Graph Viewer (`@open-livex-wiki/graph-ui`)

Run `olw graph serve --wiki ./my-team-wiki` (or build a static site via `olw graph build`) to explore your knowledge base visually:

- **Dual Switchable Layouts**:
  - **Organic Layout**: Seeded force-directed topology highlighting cross-domain hubs, domain membership, and neighborhood clusters.
  - **Dependency Hierarchy**: Deterministic collision-free domain columns with shared infrastructure anchored on the left, `01 Domain / 02 Scene / 03 Knowledge` swimlanes, and orthogonal `depends_on` routing.
- **Instant Search & Health Triage**: `⌘K` / `Ctrl+K` search across titles, IDs, and business aliases; filter by domain, node kind, stale commit drift (`stale`), or unresolved `Pending Confirmations`.
- **Rich Inspection Drawer**: Confidence meter with 4D breakdown bars, clickable upstream and downstream jump chips, pinned repository SHAs, sibling detail doc paths, and structured Markdown preview.

---

## Local Development & Contributing

To build all workspace packages from source, explore the bundled `examples/demo-wiki`, or contribute changes:

### Prerequisites
- **Node.js** `>= 22`
- **pnpm** `>= 9` (developed with `pnpm` 11)
- **Git** `>= 2.30`

### 1. Clone, Build & Run Quality Gates

```bash
git clone https://github.com/AndersonBY/open-livex-wiki.git
cd open-livex-wiki

pnpm install        # Install workspace dependencies
pnpm build          # Compile ESM bundles, declarations, and Vite Graph UI SPA
pnpm typecheck      # TypeScript strict check across all 5 packages
pnpm lint           # Biome check across packages, templates, examples, and scripts
pnpm test           # Run Vitest unit & real-Git / MCP stdio integration suites
pnpm demo:verify    # Run 8-stage zero-mock E2E smoke verification
pnpm pack:verify    # Pack all 5 .tgz tarballs and smoke-test out-of-workspace npm install
```

Inside this monorepo, invoke the locally built CLI directly via `node packages/cli/dist/bin.js` (or `pnpm --silent --filter open-livex-wiki exec olw`).

### 2. Explore the Runnable `examples/demo-wiki`

```bash
# Level-1 progressive domain discovery & keyword routing
node packages/cli/dist/bin.js discover --wiki examples/demo-wiki
node packages/cli/dist/bin.js discover --wiki examples/demo-wiki --query check-in

# Inspect upstream dependencies and downstream dependents
node packages/cli/dist/bin.js relations demo-growth/daily-check-in --wiki examples/demo-wiki --direction both

# Validate OKF schemas, required sections, and graph integrity strictly
node packages/cli/dist/bin.js validate --wiki examples/demo-wiki --strict

# Generate local mock Git repos (real Commit-1 -> Commit-2 diff), check anchors, and detect impact
node examples/demo-wiki/fixtures/setup-mock-repos.mjs .tmp-demo-repos
node packages/cli/dist/bin.js validate --wiki examples/demo-wiki --strict --check-anchors --repos-dir .tmp-demo-repos
node packages/cli/dist/bin.js diff-impact --wiki examples/demo-wiki --repos-dir .tmp-demo-repos

# Launch the interactive Knowledge Graph Viewer with live staleness status at http://127.0.0.1:4173
node packages/cli/dist/bin.js graph serve --wiki examples/demo-wiki --repos-dir .tmp-demo-repos --port 4173
```

### 3. Issues & Pull Requests

Found a bug or want to propose a feature? Open an issue or pull request at [AndersonBY/open-livex-wiki](https://github.com/AndersonBY/open-livex-wiki/issues), and make sure `pnpm typecheck && pnpm lint && pnpm build && pnpm test && pnpm demo:verify` passes before submitting.

---

## Acknowledgments

`open-livex-wiki` stands on the shoulders of pioneering engineering work in agentic knowledge management:

1. **Taobao Live Interaction Team — *LiveX Wiki***: Qiaoyu, Qingxin, and Dayi, *"Agent Knowledge Base Based on LLM Wiki, OKF, and Git: AI Coding Practices of the Taobao Live Interaction Team"* — for the scene-centric domain/scene/shared-infrastructure model, 5-step progressive consumption and live-source verification protocol, commit-pinned self-update lifecycle, and coverage-split 4D routing evaluation methodology.
2. **Google Cloud — *Open Knowledge Format (OKF)*** ([Specification](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md)) — for lightweight, machine-checkable, human-readable knowledge identity and relationship contracts in Markdown and YAML.
3. **Andrej Karpathy — *LLM Wiki*** ([Proposal](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)) — for framing LLMs as continuous compilers and maintainers of structured, reusable domain understanding rather than one-shot chat consumers.

---

## License

Released under the [MIT License](./LICENSE).
