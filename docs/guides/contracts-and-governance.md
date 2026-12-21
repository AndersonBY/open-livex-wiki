# OKF Contracts, Git Governance & Evaluation

[← Back to README](../../README.md) · [简体中文首页](../../README_ZH.md)

This guide covers the system architecture, canonical OKF schemas, 5-step progressive consumption rules, tiered Git governance gate (`olw gate`), 4D routing evaluation methodology (`olw eval route`), and local monorepo development walkthrough.

For live code-anchored cross-package contracts, query the self-hosted architecture wiki under [`docs/wiki/`](../wiki/) (indexed in [`AGENTS.md`](../../AGENTS.md)).

---

## 1. Architecture & Division of Labor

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
    CORE["@open-livex-wiki/core (Schemas, Discovery/RRF, Coverage, SQL, Validator, Diff-Impact, Gate)"]
    CLI["olw CLI (--json, Authoring, Coverage, Ingest-Docs, Refs, Graph Server)"]
    MCP["@open-livex-wiki/mcp (Up to 14 Read-Only Stdio Tools)"]
    UI["@open-livex-wiki/graph-ui (Organic + Dependency Hierarchy SPA)"]
    EVAL["@open-livex-wiki/eval (4D Routing F1, Suite Runner, Paired Stats, Scale Gate)"]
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

### Workspace Packages

| Package | Responsibility |
| --- | --- |
| [`@open-livex-wiki/core`](../../packages/core) | Single source of truth for OKF Zod & JSON schemas, parallel `loadWiki`, inverted-index RRF discovery, Tier-0 coverage routing, derived SQLite query engine, citation verification, cycle-safe relations, `analyzeDiffImpact`, and `evaluateGovernanceGate`. |
| [`open-livex-wiki`](../../packages/cli) | `olw` CLI providing authoring scaffolds, `olw link`, multi-format `ingest-docs`, `coverage`, `refs`, `sql`, `verify-citations`, `graph`, `eval`, and `mcp`. |
| [`@open-livex-wiki/mcp`](../../packages/mcp) | Read-only stdio MCP server with capability-adaptive profiles (`auto` / `core` / `full`), tuple-free schemas, and stat-fingerprinted wiki & SQLite caches. |
| [`@open-livex-wiki/graph-ui`](../../packages/graph-ui) | Interactive light-theme knowledge graph SPA with Organic and Dependency Hierarchy layouts, `⌘K`/`Ctrl+K` search, health/staleness filters, and a Markdown detail drawer. |
| [`@open-livex-wiki/eval`](../../packages/eval) | Offline and CI evaluation suite computing 4D routing Precision/Recall/F1, coverage-split Normalized F1, `allExpectedScenesHitRate`, `escalationCalibration`, `pass@1`/`pass^k`, paired McNemar & Bootstrap 95% CIs, and Track 5 scale gates. |

---

## 2. Canonical OKF Data Contracts (`domains/<domainId>/...`)

| Schema | Path Pattern | Purpose & Contract Highlights |
| --- | --- | --- |
| `domain-index/v1` | `domains/<domainId>/index.md` | Declares `domainId` (must match folder name), `title`, business jargon `aliases`, `summary`, `maintainers`, and the required **`Domain Identity & Boundaries`** section. |
| `scene-index/v1` | `domains/<domainId>/<sceneId>/index.md` | Core business or knowledge unit. Declares `confidence` in `[0, 1]` (enforced `=== min(confidenceBreakdown)` when breakdown is present), `dependsOn` (`<domainId>/<sceneId>`), commit-pinned Git `repositories` (`7..40` hex SHA, may be `[]` for pure corpus scenes), optional content-addressed `sources` (`source`, `path`, 64-char `sha256`, `pageCount`), optional code or multimodal `anchors` (`interface`/`class`/`function`/`config`/`table`/`document`/`section`/`figure`/`dataset`, `pageRange`, `sectionTitle`, `assetId`, short `handle` like `FIG-1`, `scopeNote`), and **4 mandatory Markdown sections**:<br/>`1. Business Background`<br/>`2. Change History`<br/>`3. Chain Details` (L1 → L2 → L3 → L4)<br/>`4. Pending Confirmations` (`None` when clean) |
| `infrastructure-index/v1` | `domains/business-infrastructure/<sceneId>/index.md` | Cross-domain SDKs, configuration centers, and experiment frameworks, plus optional sibling detail docs (e.g. `initBiz.md`, `getData.md`). Protected from auto-merge. |

- **Bilingual heading compatibility**: Canonical Chinese section headings (`域身份与边界`, `1. 业务背景`, `2. 变更历史`, `3. 链路详解`, `4. 待确认项`) are supported alongside English headings.
- **JSON Schema export**: Run `olw schema` or call `exportJsonSchemas()` from `@open-livex-wiki/core`.
- **Repository `localPath` resolution (`wiki.config.yaml`)**: Relative `repositories[].localPath` values (POSIX `/` recommended, e.g. `../repos/core-service`) resolve relative to the **directory containing `wiki.config.yaml`**, while absolute paths resolve as-is. When `localPath` is omitted, `--repos-dir <dir>` falls back to `<reposDir>/<org/repo>`, `<reposDir>/<org/repo>.git`, `<reposDir>/<repoName>`, and `<reposDir>/<repoName>.git`.

---

## 3. 5-Step Progressive Consumption Protocol

Both `@open-livex-wiki/mcp` and `.agents/skills/wiki-consume/SKILL.md` enforce a strictly read-only progressive flow:

```mermaid
flowchart LR
  S1["1. Discover Domains"] --> S2["2. Select Scene"]
  S2 --> S3["3. Select Core Chain (L1-L4)"]
  S3 --> S4["4. Expand Direct Deps"]
  S4 --> S5["5. Verify Live Sources"]
```

**Hard Stop & Grounding Rules**:
1. **Stop on sufficient evidence**: Stop expanding once entry points, constraints, and direct dependencies are confirmed.
2. **Stop on cycle or miss**: Track `visited` scenes; if a domain or scene is missing, report a **knowledge coverage gap** instead of guessing.
3. **Never trust `4. Pending Confirmations`**: Unverified items are strictly isolated and must never be cited as established facts.
4. **Never infer "no impact" on unreachable sources**: Broken code anchors or missing checkouts surface explicit verification warnings.
5. **Decompose claims & preserve verbatim units**: Issue one focused sub-query per required claim in `queries: [...]`, honor `scopeNote` footnote qualifiers, and retain verbatim source figures and units alongside any conversion (e.g. ``$126,495 million (1,264.95 亿美元)``).

For JS and TS code anchors, point `file` at a declaration or an explicit named export. Qualify a method as `Owner#member` to distinguish it from names in other classes. A call site alone produces `ANCHOR_REFERENCE_ONLY`. An unresolved wildcard export or a parse error produces `ANCHOR_SYMBOL_UNVERIFIED`. Reference-only errors and unverified warnings both block `validate --strict --check-anchors`. Use a named export or point directly at the implementation to make the check conclusive.

---

## 4. Tiered Git Governance Gate (`olw gate`)

`olw gate --base <ref> --head <ref>` combines structural and graph validation with Git diff inspection (evaluating baseline thresholds from `baseRef`) to output one of three deterministic CI decisions (`wiki-ci.yml`):

| Decision | Exit Code | Trigger Conditions |
| --- | --- | --- |
| **`blocked`** | `1` | Any Zod frontmatter error, folder/ID mismatch, missing required Markdown section, dangling `dependsOn`, broken anchor (with `--check-anchors`), or strict warning. |
| **`maintainer_review`** | `0` | Any file deletion or rename, any edit to governance files (`wiki.config.yaml`, `AGENTS.md`, `MAINTENANCE.md`, `CODEOWNERS`, `.github/`, `.agents/`), any `domain-index/v1` or `infrastructure-index/v1` edit, any touched scene with `confidence < 0.9`, or any touched scene with unresolved items under `4. Pending Confirmations`. |
| **`auto_merge`** | `0` | Diff only adds or updates `scene-index/v1` documents, all touched scenes satisfy `confidence >= 0.9` with zero unresolved pending confirmations, and all structural and graph checks pass. |

---

## 5. 4D Routing Evaluation & Coverage-Split Normalized F1 (`olw eval route`)

To separate **knowledge coverage gaps** from **agent routing accuracy**, `@open-livex-wiki/eval` classifies every benchmark task against the current wiki catalog before scoring across four dimensions (**`domain`**, **`scene`**, **`repo`**, **`chain`**):

- **`fully_covered`**: Every expected ground-truth scene exists in the wiki.
- **`partially_uncovered`**: At least one expected ground-truth scene is not yet modeled in the wiki.
- **`unscoped`**: Tasks with empty `expected.scenes` are isolated so they never distort coverage-split Precision/Recall/F1.
- **`normalizedF1`**: Computed per dimension as $\text{Group } F_1 \div \text{All-Tasks } F_1$ (`all` = `1.00`), reproducing the LiveX Wiki evaluation methodology.

Live CLI results on `examples/demo-wiki/eval/` (8 tasks: 5 fully covered, 3 partially uncovered):

| Dimension | All F1 (Base) | Fully Covered F1 | Fully Covered Norm F1 | Partially Uncovered F1 | Partially Uncovered Norm F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `domain` | 86.7% (1.00) | 100.0% | **1.15** | 50.0% | **0.58** |
| `scene` | 81.1% (1.00) | 100.0% | **1.23** | 22.2% | **0.27** |
| `repo` | 96.8% (1.00) | 100.0% | **1.03** | 88.9% | **0.92** |
| `chain` | 80.0% (1.00) | 100.0% | **1.25** | 40.0% | **0.50** |

Additional metrics reported by `olw eval route`:
- **`allExpectedScenesHitRate`** (`allExpectedScenesHitCount` / `taskCount`) on `all`, `fully_covered`, and `partially_uncovered` slices — strict multi-entity completeness where every expected scene must be retrieved.
- **`escalationCalibration`** (when items annotate `expectedDecision` and `decision` in `"fast_path" | "escalate_to_agent"`) — reports `evaluatedItems`, `matchedDecisionCount`, `accuracy`, `falseFastPathCount`, and `unnecessaryEscalationCount`.
- **`trajectorySummary`** — aggregates optional agent telemetry (`toolCalls`, `latencyMs`, `tokensUsed`, `verifiedLiveSources`, `adoptedPendingItems`) to flag unverified live sources or prohibited adoption of `4. Pending Confirmations`.

---

## 6. Exploring the Demo Wiki Locally

After running `pnpm install && pnpm build` from the monorepo root (see [`AGENTS.md`](../../AGENTS.md) for all 8 CI verification gates):

```bash
# Progressive domain discovery & keyword routing
node packages/cli/dist/bin.js discover --wiki examples/demo-wiki
node packages/cli/dist/bin.js discover --wiki examples/demo-wiki --query check-in

# Inspect upstream dependencies and downstream dependents
node packages/cli/dist/bin.js relations demo-growth/daily-check-in --wiki examples/demo-wiki --direction both

# Strict validation of OKF schemas, required sections, and graph integrity
node packages/cli/dist/bin.js validate --wiki examples/demo-wiki --strict

# Generate local mock Git repos (real Commit-1 -> Commit-2 diff), check anchors, and detect impact
node examples/demo-wiki/fixtures/setup-mock-repos.mjs .tmp-demo-repos
node packages/cli/dist/bin.js validate --wiki examples/demo-wiki --strict --check-anchors --repos-dir .tmp-demo-repos
node packages/cli/dist/bin.js diff-impact --wiki examples/demo-wiki --repos-dir .tmp-demo-repos

# Launch the interactive Knowledge Graph Viewer with live staleness status at http://127.0.0.1:4173
node packages/cli/dist/bin.js graph serve --wiki examples/demo-wiki --repos-dir .tmp-demo-repos --port 4173
```
