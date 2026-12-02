---
name: wiki-bootstrap
description: Cold-start production of a new OKF-compliant domain, business scene, or shared infrastructure knowledge entry via CLI scaffolding, two-round cross-repo investigation, forward/reverse tracing, and strict validation.
---

# Skill: `wiki-bootstrap` (Cold-Start Knowledge Production)

Use this skill ONLY in an explicit maintenance session to initialize a wiki or author new `domain-index/v1`, `scene-index/v1`, or `infrastructure-index/v1` entries.

## 1. Human Boundary Confirmation & CLI Scaffolding First

Before investigating code or document corpora, confirm `<domainId>`, `<sceneId>`, `maintainers`, authoritative local source checkouts/corpora, and whether the entry is a business scene (`scene-index/v1`) or shared capability (`infrastructure-index/v1`).

**Always scaffold via `olw` CLI commands instead of manually deleting starter demo files or guessing YAML fields:**

```bash
# 1. Initialize an empty wiki pre-wired to real local Git repos (zero fake demo domains/repos):
olw init <wikiDir> --bare --repo <localRepoDir1> --repo <localRepoDir2>

# 2. View canonical YAML+Markdown examples and JSON Schemas anytime (no need to read framework source code):
olw schema
olw schema scene-index/v1

# 3. Create domains (pass --infra for shared infrastructure domains):
olw domain new <domainId> --title "<Domain Title>" --aliases "alias1,alias2" --maintainers "@team" --wiki <wikiDir>
olw domain new business-infrastructure --title "Business Infrastructure" --infra --maintainers "@infra-maintainers" --wiki <wikiDir>

# 4. Create code-backed scenes (auto-pins 40-char HEAD commitId, gitUrl, branch, localPath, and auto-detects infrastructure-index/v1 in infra domains; always pass --paths when multiple scenes share a repo!):
olw scene new <domainId>/<sceneId> --title "<Scene Title>" --repo <localRepoDir1> --paths "src/<module>/" --depends-on "business-infrastructure/<sdk>" --wiki <wikiDir>

# 5. Scaffold document/dataset corpus scenes (auto-pins sha256 + localPath + TOC-aligned pageRange anchors instead of fragmented 1-page-per-scene folders):
olw ingest-docs <corpusDir> --domain <domainId> --source <sourceId> --wiki <wikiDir>
```

## 2. Four-Step Production Workflow

1. **Pin Source Versions (Hybrid: Git Repos + Content-Addressed Corpora)**
   - **Git code repositories (`repositories`)**: `olw scene new --repo <localRepoDir>` automatically pins the immutable 40-char `HEAD` SHA (`git rev-parse HEAD`) and registers `localPath` in `wiki.config.yaml`.
   - **Document / dataset corpora (`sources`)**: Pin non-Git PDFs, reports, or datasets via `sources` (`{ source, path, sha256, pageCount? }`) in scene frontmatter and register `sources[].localPath` in `wiki.config.yaml` (or scaffold automatically with `olw ingest-docs`). Never mix findings across unpinned commits or file hashes.
2. **Two-Round Search Across Jargon Gaps**
   - **Round 1 (Business Terms)**: Search PRDs, UI copy, routes, report titles, and domain jargon (`aliases`) to find initial candidate entry points.
   - **Round 2 (Code Symbols & Designators)**: Pivot from confirmed interfaces, class names, config keys, event topics, table names, and document/program designators to find cross-repo callers, clients, and sidecar figures/tables missed in Round 1.
3. **Top-Down & Bottom-Up Tracing**
   - **Top-Down**: Trace `L1 Entry (HTTP/RPC/MQ/Job) -> L2 Orchestration -> L3 Core Business Module -> L4 Downstream Services / Config / Experiments / DB Tables` (or document TOC -> section -> sidecar figures/tables).
   - **Bottom-Up**: Check callers, strategy registries, extension points, and fallback/compensation branches so secondary paths are not missed.
4. **Compile OKF Markdown & Enforce Critical Authoring Rules** (Do **NOT** inspect `olw` CLI or `node_modules` dist files — the complete validator & anchor rules are specified right below):
   - **Infrastructure Schema Rule**: Every entry inside `business-infrastructure` (or any domain listed in `wiki.config.yaml` `infrastructureDomains`) **MUST** use `schema: infrastructure-index/v1` (never `scene-index/v1`). `infrastructure-index/v1` supports `repositories` (including `paths`), `sources`, `anchors`, `dependsOn`, and `confidence`, with free-form `##` Markdown sections (no 4-section requirement).
   - **Explicit `###` Chain Subheadings & Pending Clean Marker**: Under `## 3. Chain Details` (`## 3. 链路详解`), **every** call flow MUST start with a level-3 `### Chain N: <Name> (<API / Handler>)` subheading (parenthesized `<API / Handler>` is extracted as `entryPoint`). Under `## 4. Pending Confirmations` (`## 4. 待确认项`), write `None` or `无` (with no bullet items) when there are zero unresolved items.
   - **Deterministic Code & Multimodal Sidecar `anchors`**:
     - **Code anchors** (`repo` + `file`, optional `symbol`, `kind: "interface" | "class" | "function" | "config" | "table"`): `symbol` accepts a plain identifier (`doCheckin`, `CheckinService`) OR `Owner#member` / `Owner.member`. `--check-anchors` resolves checkouts via `wiki.config.yaml` `repositories[].localPath` -> `<reposDir>/<org>/<name>` -> `<reposDir>/<name>`.
     - **Document / multimodal sidecar anchors** (`source` + `file`, `kind: "document" | "section" | "figure" | "dataset"`): attach `pageRange: [start, end]` aligned to **native TOC/bookmark boundaries** (never create fragmented 1-page-per-scene folders), plus `sectionTitle`, canonical `assetId`, deterministic short `handle` (`FIG-1`, `SEC-1`), and `scopeNote` whenever a figure/table measures a scoped subset (e.g. `"R&D + procurement only, excludes O&S"`).
   - **Bilingual & Designator `aliases` Hygiene**: Include BOTH Chinese/multilingual business terms and English identifiers, AND record punctuation variants for alphanumeric designators (e.g. `"FFG-62"` and `"FFG 62"`, `"SSBN-826"` and `"SSBN 826"`) so routing never misses hyphen/space mismatches.
   - **Confidence Breakdown Math**: `confidence` MUST strictly equal `min(architecture, chain, config, experiment)`.
   - **Windows PowerShell UTF-8 & Heredoc Pitfall Warning**: Never use single-quoted PowerShell `` '`n' `` substitutions or legacy ANSI redirection (`>`) that corrupt YAML block sequences or CJK UTF-8 text. Scaffold with `olw domain new` / `olw scene new` / `olw ingest-docs`, and when scripting edits on Windows use `[System.IO.File]::WriteAllText($path, $text, [System.Text.UTF8Encoding]::new($false))` or Node `fs.writeFileSync(path, text, "utf8")`.

## 3. Canonical Copy-Paste Examples

### Business Scene (`scene-index/v1` — `domains/<domainId>/<sceneId>/index.md`)

```markdown
---
schema: scene-index/v1
sceneId: daily-check-in
title: Daily Check-In
aliases:
  - check-in
  - user-attendance
summary: Handles daily check-in eligibility, streak calculation, and reward dispatch.
maintainers:
  - "@growth-maintainers"
confidence: 0.95
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 1.0
dependsOn:
  - business-infrastructure/shared-config
repositories:
  - repo: example/core-service
    gitUrl: https://example.com/example/core-service.git
    branch: main
    commitId: "222222222222222222222222222222222222222b"
    paths:
      - src/checkin/
anchors:
  - repo: example/core-service
    file: src/checkin/CheckinController.ts
    symbol: postDailyCheckin
    kind: function
---

# Daily Check-In

## 1. Business Background

Core retention scene rewarding daily active users.

## 2. Change History

| Date | Summary | Source Baseline |
| --- | --- | --- |
| 2026-01-01 | Initial bootstrap | `example/core-service@22222222` |

## 3. Chain Details

### Chain 1: Submit Check-In (POST /api/v1/checkin)

- **L1 Entry Interface**: `POST /api/v1/checkin` (`src/checkin/CheckinController.ts#postDailyCheckin`)
- **L2 Service Orchestration**: `CheckinService#execute` validates idempotency and streak state.
- **L3 Core Module**: `RewardGrantEngine#dispatch` issues streak points.
- **L4 Downstream / Config / Experiment / DB**: Reads `checkin.rules` via `business-infrastructure/shared-config`; writes `user_checkin_log`.

## 4. Pending Confirmations

None
```

### Shared Infrastructure (`infrastructure-index/v1` — `domains/business-infrastructure/<sceneId>/index.md`)

```markdown
---
schema: infrastructure-index/v1
sceneId: shared-config
title: Shared Config SDK
aliases:
  - config-sdk
summary: Typed runtime configuration client with local snapshot fallback.
maintainers:
  - "@infra-maintainers"
confidence: 0.95
dependsOn: []
repositories:
  - repo: example/shared-sdk
    gitUrl: https://example.com/example/shared-sdk.git
    branch: main
    commitId: "111111111111111111111111111111111111111a"
    paths:
      - src/config/
anchors:
  - repo: example/shared-sdk
    file: src/config/SharedConfig.ts
    symbol: getData
    kind: function
---

# Shared Config SDK

## Integration Guide

Call `SharedConfig.initBiz(bizCode)` on startup and `SharedConfig.getData(key, fallback)` on reads.

## Shared Constraints

1. Always pass a deterministic fallback value so config-center outages do not break primary flows.
```

## 4. Document / Corpus Scene Snippet (Hybrid Pinning + Multimodal Sidecar Anchors)

When indexing PDFs, reports, or datasets (scaffolded via `olw ingest-docs`), align each scene to native TOC/bookmark boundaries (avoid 1-page-per-scene folders), pin content-addressed `sources` with `sha256`, and attach rich `anchors` with `pageRange`, `sectionTitle`, `assetId`, `handle`, and `scopeNote`:

```yaml
aliases:
  - FFG-62
  - FFG 62
  - constellation-class-frigate
repositories: []
sources:
  - source: gao-reports
    path: reports/GAO-25-107569.pdf
    sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    pageCount: 184
anchors:
  - source: gao-reports
    file: reports/GAO-25-107569.pdf
    kind: section
    pageRange: [42, 47]
    sectionTitle: "Constellation-Class Frigate (FFG 62) Assessment"
    handle: SEC-1
  - source: gao-reports
    file: reports/GAO-25-107569.pdf
    kind: figure
    pageRange: [45, 45]
    sectionTitle: "Program Cost and Schedule"
    assetId: "gao-25-107569:fig-ffg62-cost"
    handle: FIG-1
    scopeNote: "Bars show R&D + procurement only (excludes operations & sustainment)."
```

## 5. Mandatory Validation Before Opening PR

```bash
olw validate --wiki <wikiDir> --strict --check-anchors
olw relations <domainId>/<sceneId> --wiki <wikiDir> --direction both --depth 1 --json
```

All validation checks must pass with zero errors and zero warnings before proposing the branch/PR.
