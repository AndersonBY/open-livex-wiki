# AGENTS.md — `open-livex-wiki`

> **Single Source of Truth for AI Coding Agents & Swarm Workers developing `open-livex-wiki`.**
> Read this file completely before planning, scaffolding, editing code, or spawning workers.

---

## 1. Project Mission & Core Philosophy

`open-livex-wiki` is an **open-source, Git-native, OKF-compatible Agent Knowledge Base toolkit** inspired by Taobao Live's *LiveX Wiki* architecture (`ref/基于 LLM Wiki、OKF 与 Git 的Agent知识库：淘宝直播互动团队的AI Coding实践.md` and `ref/images/livex-wiki/`).

### Architectural First Principles (Non-Negotiable)
1. **Framework Repo vs. User Wiki Repo Decoupling**:
   - This repository (`open-livex-wiki`) builds the **reusable open-source toolkit** (Core SDK, CLI, MCP Server, Static Graph Viewer, Eval Harness, Agent Skills & GitHub Actions templates).
   - End users initialize their own lightweight Git knowledge repository via `olw init` containing only `wiki.config.yaml`, `domains/`, `AGENTS.md`, `.agents/skills/`, and `.github/workflows/`.
2. **Clear Division of Labor**:
   - **Deterministic Program (`packages/core`, `packages/cli`, `packages/mcp`)**: Owns schema validation, progressive discovery indexes, dependency graph traversal, Git commit-pin diff impact analysis, anchor checking, and CI release gates.
   - **Coding Agents (via Skills & MCP)**: Own cross-source investigation, semantic synthesis, code/config verification against live checkouts, and proposing candidate revisions.
   - **Git & CI**: Own version history, worktree/branch isolation, diff auditability, CODEOWNERS enforcement, and tiered auto-merge vs. maintainer review.
3. **Agent-Agnostic Integration**:
   - Never hardcode or build a proprietary Coding Agent runtime.
   - Integrate with Claude Code, Cursor, Codex, Windsurf, Cline, Antigravity, etc. via **open Agent Skills (`.agents/skills/`)**, **`AGENTS.md`**, **CLI (`--json`)**, and **MCP Server**.
4. **No Heavy Backend / No Vector DB Required**:
   - Pure filesystem + Git + Markdown + YAML Frontmatter + static `graph.json`. Everything must run locally with zero external databases or paid SaaS dependencies.
5. **`ref/` is Read-Only Reference Material**:
   - Consult `ref/` (article + diagrams `img-08` through `img-20`) whenever verifying design fidelity.
   - Never modify, delete, or publish files inside `ref/`.

---

## 2. Environment & Tech Stack

- **Runtime**: Node.js `>= 22` (dev host: Windows, Node v25.9.0, `pnpm` 11.0.8, `git` 2.42+).
- **Package Manager & Monorepo**: `pnpm` workspaces (`pnpm-workspace.yaml`) + Turborepo (or clean pnpm recursive scripts; keep build graph fast and zero-fragility).
- **Language**: TypeScript 5.x (`"type": "module"`, `"strict": true`, ESM across all packages).
- **Core Libraries**:
  - Schema & Validation: `zod` (+ JSON Schema export via `zod-to-json-schema` or Zod v4 native `z.toJSONSchema`)
  - Markdown & Frontmatter: `gray-matter`, `unified` / `remark-parse` (or lightweight AST parser)
  - CLI: `commander`, `picocolors`
  - Git Operations: `simple-git` (or safe `execFile('git', ...)` wrapper with full Windows path safety)
  - MCP Server: `@modelcontextprotocol/sdk` (stdio transport first; optional Streamable HTTP)
  - Graph Visualization (`packages/graph-ui`): Vite + React 19 + TypeScript + Tailwind CSS + **Cytoscape.js** (with `cytoscape-dagre` / `elkjs` for hierarchical domain-grouped dependency layout + force/organic layout)
  - Testing: `vitest`
  - Linting & Formatting: `biome` (or `eslint` + `prettier`; single fast tool preferred)
- **Cross-Platform Rule (CRITICAL on Windows)**:
  - All logical IDs (`domainId/sceneId`), Markdown relative links, and `graph.json` paths MUST use **POSIX forward slashes (`/`)**.
  - Filesystem operations must use `node:path` and never assume POSIX shell syntax (`rm -rf`, `cp -r`, Unix-only env syntax) inside `package.json` scripts or tests.

---

## 3. Monorepo Layout & Ownership Boundaries

Every package has a strict boundary so Swarm workers can implement packages in parallel without file collisions:

```text
open-livex-wiki/
├── AGENTS.md                        # This constitution
├── README.md                        # Comprehensive bilingual/English open-source README
├── package.json                     # Workspace scripts: build, typecheck, test, lint, demo:verify
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── ref/                             # READ-ONLY reference article & diagrams
├── packages/
│   ├── core/                        # @open-livex-wiki/core — Schemas, parser, validator, discover, relations, diff-impact, graph builder, governance gate
│   ├── cli/                         # open-livex-wiki (bin: `olw`) — CLI commands + static graph server + template scaffolder
│   ├── mcp/                         # @open-livex-wiki/mcp — MCP Server wrapping core read-only discovery/relations/validation/diff-impact tools
│   ├── graph-ui/                    # @open-livex-wiki/graph-ui — Static SPA for Organic & Hierarchical Domain-Dependency Graph visualization
│   └── eval/                        # @open-livex-wiki/eval — Routing Eval Harness (4D Precision/Recall/F1 + covered/uncovered split) & consumption log analyzer
├── templates/
│   └── wiki-starter/                # Starter template scaffolded by `olw init`
│       ├── AGENTS.md                # Wiki repo entry contract (read-only consumption protocol)
│       ├── wiki.config.yaml
│       ├── CODEOWNERS
│       ├── .agents/skills/
│       │   ├── wiki-consume/SKILL.md
│       │   ├── wiki-bootstrap/SKILL.md
│       │   ├── wiki-incremental-update/SKILL.md
│       │   └── wiki-full-review/SKILL.md
│       ├── .github/workflows/
│       │   ├── wiki-ci.yml          # PR validation + tiered auto-merge gate
│       │   ├── wiki-daily-sync.yml  # Daily diff-impact check + candidate PR workflow
│       │   └── wiki-weekly-review.yml
│       └── domains/                 # Minimal starter domain/scene/shared example
└── examples/
    └── demo-wiki/                   # End-to-end runnable demo wiki + mock target git fixtures + routing eval dataset
```

---

## 4. Canonical OKF / LiveX Wiki Data Contracts

`packages/core` is the **sole authoritative implementation** of these contracts (no duplicated schemas in `cli`, `mcp`, `graph-ui`, or `eval`).

### 4.1 Directory Convention Inside a User Wiki Repo
```text
domains/
├── <domainId>/
│   ├── index.md                     # schema: domain-index/v1
│   ├── <sceneId>/
│   │   ├── index.md                 # schema: scene-index/v1  OR  infrastructure-index/v1
│   │   └── <detail>.md              # optional sub-docs (e.g., initBiz.md, getData.md for shared infra)
```
Canonical scene reference ID format: `<domainId>/<sceneId>` (e.g. `demo-growth/daily-check-in`, `business-infrastructure/demo-config-sdk`).

### 4.2 Frontmatter Schemas (Zod + exported JSON Schema)

1. **`domain-index/v1`** (`domains/<domainId>/index.md`):
   - `schema`: `"domain-index/v1"`
   - `domainId`: kebab-case string (must match folder name)
   - `title`: non-empty string
   - `aliases`: `string[]` (business jargon / alternate names for routing)
   - `summary`: concise 1-2 sentence description (used in Level-1 discovery)
   - `maintainers`: `string[]` (non-empty)
   - Required Markdown section: `域身份与边界` or `Domain Identity & Boundaries`

2. **`scene-index/v1`** (`domains/<domainId>/<sceneId>/index.md`):
   - `schema`: `"scene-index/v1"`
   - `sceneId`: kebab-case string (must match folder name)
   - `title`: non-empty string
   - `aliases`: `string[]`
   - `summary`: concise string
   - `maintainers`: `string[]` (non-empty)
   - `confidence`: number in `[0, 1]`
   - `confidenceBreakdown` (optional): `{ architecture: number, chain: number, config: number, experiment: number }` — when present, validator enforces `confidence === min(breakdown values)`
   - `dependsOn`: `string[]` (each entry must match `<domainId>/<sceneId>` and resolve to an existing scene/shared index; no self-dependency)
   - `repositories`: array of `{ repo: string, gitUrl: string, branch?: string, commitId: string (7..40 hex chars), paths?: string[] }`
   - `anchors` (optional, for deterministic code-symbol verification): array of `{ repo: string, file: string, symbol?: string, kind?: "interface" | "class" | "function" | "config" | "table" }`
   - Required 4-part Markdown structure (accept both Chinese & English canonical headings):
     1. `1. 业务背景` / `1. Business Background` (business positioning, architecture, core interfaces)
     2. `2. 变更历史` / `2. Change History`
     3. `3. 链路详解` / `3. Chain Details` (L1 Interface → L2 Orchestration → L3 Core Module → L4 Downstream/Config/Experiment/DB)
     4. `4. 待确认项` / `4. Pending Confirmations` (strictly isolates unverified items; may contain `"无"` / `"None"` when clean)

3. **`infrastructure-index/v1`** (Shared Knowledge, e.g. `domains/business-infrastructure/<sceneId>/index.md`):
   - `schema`: `"infrastructure-index/v1"`
   - `sceneId`, `title`, `aliases`, `summary`, `maintainers`, `dependsOn` (optional), `repositories` (optional), `confidence` (optional)
   - Markdown body defines reusable integration guide, shared constraints, and links to optional sibling detail docs (`*.md`).
   - Governance protection: edits to `infrastructure-index/v1` are NEVER auto-merged; they require explicit Owner/Maintainer approval.

### 4.3 Progressive Consumption & Stop-Condition Protocol
Both `packages/mcp` tools and `templates/wiki-starter/.agents/skills/wiki-consume/SKILL.md` MUST enforce the 5-step flow:
1. **Discover Domains**: Call `discover` at domain level (compact 1-line-per-domain summary + aliases).
2. **Select Scene**: Expand candidate domain(s), read full domain boundary & full matched scene `index.md`.
3. **Select Core Chain**: Pick task-relevant interface chain(s) from Section 3 (`链路详解`).
4. **Expand Direct Dependencies**: Query `relations` for `dependsOn` targets; maintain a `visited` set; never load the full graph blindly.
5. **Verify Against Live Sources**: Check current repo checkout / config / platform; produce explicit `Assertion -> Live Evidence -> Verdict` mapping.
- **Hard Stop Rules**:
  - Stop expanding once evidence is sufficient.
  - Stop on cycle/duplicate or miss and report knowledge gap.
  - Never treat items under `待确认项 / Pending Confirmations` as verified facts.
  - Never infer "no impact" when a source is unreachable or an anchor is broken.
  - Consumption sessions are **strictly read-only** against the wiki repo.

### 4.4 Tiered Git Governance & Quality Gate Rules (`validate` + `gate`)
`olw validate` and `olw gate --base <ref> --head <ref>` must deterministically evaluate:
- **Structural Contract**: Frontmatter Zod schema, folder-ID consistency, required Markdown sections.
- **Graph Integrity**: Zero dangling `dependsOn` references, cycle warnings/detection, duplicate alias warnings.
- **Anchor Check (optional `--check-anchors` when source repos are available)**: Verify referenced files/symbols exist at checkout.
- **Pending Items Check**: Detect whether Section 4 (`待确认项`) contains active unresolved items.
- **Auto-Merge Decision (`auto_merge` vs `maintainer_review` vs `blocked`)**:
  - `blocked`: Any schema error, dangling reference, or failing gate.
  - `maintainer_review`: Any file deletion, any `domain-index/v1` change, any `infrastructure-index/v1` change, any scene with `confidence < 0.9`, or any scene with active unresolved `待确认项`.
  - `auto_merge`: Only `scene-index/v1` additions/updates, all touched scenes have `confidence >= 0.9`, zero unresolved `待确认项`, and all structural/graph checks pass.

---

## 5. Required Feature Completeness Checklist

A release is NOT complete until ALL of the following work end-to-end:

1. **`packages/core`**:
   - Full Zod schemas + JSON Schema export utility.
   - Wiki loader & parser (`loadWiki(rootDir)`).
   - Progressive discovery (`discoverDomains`, `discoverScenes`, fuzzy/alias keyword filter).
   - Dependency graph (`getRelations` supporting upstream/downstream, depth limit, visited cycle guard) + `buildGraphData()` producing `graph.json`.
   - Validator (`validateWiki`) + Governance Gate (`evaluateGovernanceGate` from Git diff).
   - Multi-repo `analyzeDiffImpact` (compares pinned `commitId` vs target `HEAD` in configured local/bare repo checkouts, maps changed files & optional symbol anchors to impacted scenes + 1-hop dependents).
2. **`packages/cli` (`olw`)**:
   - `olw init <dir>` — scaffolds a ready-to-use wiki repo from `templates/wiki-starter/`.
   - `olw discover [--domain <id>] [--query <q>] [--json]`
   - `olw relations <domain/scene> [--direction both|deps|dependents] [--depth 1] [--json]`
   - `olw validate [--strict] [--check-anchors] [--json]`
   - `olw gate [--base <ref>] [--head <ref>] [--json]` — outputs `auto_merge` / `maintainer_review` / `blocked` + reasons for GitHub Actions.
   - `olw diff-impact [--repos-dir <dir>] [--json]`
   - `olw graph build [--out <dir>]` and `olw graph serve [--port 4173]` (serves built `graph-ui` + live `graph.json`).
   - `olw eval route --dataset <file> --predictions <file> [--json]` — computes 4D F1 (`domain`, `scene`, `repo`, `chain`) + `fully_covered` vs `partially_uncovered` normalized F1 comparison.
   - `olw mcp` — launches MCP server over stdio for the target `--wiki <dir>`.
3. **`packages/mcp`**:
   - Exposes well-typed MCP tools (`discover_domains`, `discover_scenes`, `read_domain`, `read_scene`, `get_relations`, `validate_wiki`, `analyze_diff_impact`) with concise token-efficient outputs and clear next-step / stop-condition guidance.
   - Tested with an automated MCP client integration test over stdio/in-memory transport.
4. **`packages/graph-ui`**:
   - Clean, modern light-theme UI inspired by `img-12.jpg` & `img-13.jpg`.
   - Two switchable layouts: **Organic (force-directed)** and **Dependency Hierarchy (domain-grouped columns with dashed `belongs_to` edges and solid `depends_on` edges)**.
   - Search by title/alias/ID, filter by domain/node-type/stale-status, click node to open side drawer showing summary, maintainers, confidence badge, repositories, dependencies, and raw Markdown preview.
   - Builds cleanly to static assets (`dist/`) consumable by `olw graph serve` and GitHub Pages.
5. **`packages/eval`**:
   - Routing Evaluation Harness: dataset loader, GT coverage classifier (`fully_covered` vs `partially_uncovered` against current wiki catalog), 4-dimension Precision/Recall/F1 calculator, normalized F1 report (Markdown table + JSON).
   - Consumption telemetry log schema & summary reporter (hit rate, adoption rate, mismatch breakdown).
6. **`templates/wiki-starter/` & `examples/demo-wiki/`**:
   - Complete, high-signal, modular Skills (`wiki-consume`, `wiki-bootstrap`, `wiki-incremental-update`, `wiki-full-review`) — concise and actionable, no bloated 134KB monoliths.
   - Working GitHub Actions workflows (`wiki-ci.yml`, `wiki-daily-sync.yml`, `wiki-weekly-review.yml`).
   - Runnable `examples/demo-wiki/` with synthetic `demo-growth/daily-check-in`, `business-infrastructure/demo-config-sdk`, a second realistic business domain/scene demonstrating cross-domain shared dependency, mock git repo fixture script for testing `diff-impact`, and sample routing eval dataset + predictions.
7. **Documentation**:
   - Polished `README.md` (with architecture diagram, quickstart, CLI reference, MCP setup snippet for Claude Code / Cursor / Antigravity, Git governance rules, and acknowledgments to LiveX Wiki, OKF, and Karpathy's LLM Wiki).

---

## 6. Standard Verification & Quality Commands

Once workspace scaffolding is in place, every PR / milestone / final completion MUST pass all of the following with exit code `0`:

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm build
pnpm test
pnpm demo:verify
```

Where `pnpm demo:verify` executes an automated end-to-end smoke suite against `examples/demo-wiki/`:
1. `olw validate --wiki examples/demo-wiki --strict`
2. `olw discover --wiki examples/demo-wiki --json`
3. `olw relations demo-growth/daily-check-in --wiki examples/demo-wiki --json`
4. `olw diff-impact` against a generated temporary git fixture demonstrating real pinned-SHA → HEAD change detection
5. `olw graph build --wiki examples/demo-wiki` producing valid static bundle + `graph.json`
6. `olw eval route` against `examples/demo-wiki/eval/` producing a 4D F1 + coverage-split report
7. `olw init` into a temp directory followed by `olw validate` passing cleanly on the freshly scaffolded repo

---

## 7. Swarm & Multi-Agent Execution Rules

When running under `/goal` and `/swarm`:

1. **Phase 1 — Foundation First (Coordinator / Core Architect)**:
   - Bootstrap monorepo (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, Biome, Vitest) and lock down `packages/core` public types & Zod schemas first.
   - Do NOT fan out parallel downstream workers until `packages/core` types compile and pass initial unit tests.
2. **Phase 2 — Parallel Package Ownership (Isolated Worktrees / Non-Overlapping Paths)**:
   - **Worker `core`**: Complete `packages/core` (`diff-impact`, `gate`, `graph`, anchor checker, comprehensive unit tests).
   - **Worker `cli-mcp`**: Implement `packages/cli` + `packages/mcp` + MCP client integration tests.
   - **Worker `graph-ui`**: Implement `packages/graph-ui` (Vite + React + Cytoscape/ELK dual-layout viewer + build integration).
   - **Worker `eval-templates`**: Implement `packages/eval`, `templates/wiki-starter/` (Skills, `AGENTS.md`, GitHub Actions), and `examples/demo-wiki/` (with fixtures & eval dataset).
3. **Phase 3 — Integration, Verification & Polish**:
   - Dedicated **Verifier** worker runs `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test`, `pnpm demo:verify`, tests `olw graph serve` visually in a browser (checking console errors and both layout modes), and audits `README.md` against real CLI output.
4. **No Fake Passing**:
   - Never mock away real filesystem/git behavior in integration tests when a temporary local git repo can be created in milliseconds.
   - Never silently swallow errors or lower strict TypeScript checks to make builds pass.
   - Never touch `ref/`.
