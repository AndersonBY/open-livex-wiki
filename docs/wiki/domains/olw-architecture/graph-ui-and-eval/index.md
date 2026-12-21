---
schema: scene-index/v1
sceneId: graph-ui-and-eval
title: Static Graph Viewer & Routing Eval Harness
aliases:
  - graph-ui-viewer
  - routing-eval
  - consumption-telemetry
summary: Static React/Cytoscape dependency graph SPA (Organic + Hierarchy layouts) and 4D routing Precision/Recall/F1 evaluation harness.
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
repositories:
  - repo: AndersonBY/open-livex-wiki
    gitUrl: https://github.com/AndersonBY/open-livex-wiki.git
    branch: main
    commitId: 1b14ffa358a8
    paths:
      - packages/graph-ui/src/
      - packages/eval/src/
anchors:
  - repo: AndersonBY/open-livex-wiki
    file: packages/graph-ui/src/index.ts
    symbol: getGraphUiDistDir
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/graph-ui/src/index.ts
    symbol: computeHierarchyLayout
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: evaluateRouting
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: analyzeConsumptionLogs
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: runEvalSuite
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: compareEvalRuns
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: generateProceduralEvalSuite
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: runScaleBenchmark
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: WorkspaceTestGraderSchema
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: packages/eval/src/index.ts
    symbol: WikiMaintenanceCheckSchema
    kind: config
---

## 1. Business Background

`@open-livex-wiki/graph-ui` renders `graph.json` as a static zero-backend web bundle (served by `olw graph serve` or deployed to GitHub Pages). `@open-livex-wiki/eval` quantifies wiki routing accuracy and consumption telemetry so teams can measure knowledge coverage objectively.

## 2. Change History

- **v0.1.0–v0.4.0**: Dual-layout Cytoscape viewer (Organic force layout + domain-grouped Dependency Hierarchy layout), lazy Markdown drawer fetching, and 4D F1 routing eval with `fully_covered` vs `partially_uncovered` coverage splitting.
- **v0.8.0 (`e2bccc6`)**: Extended `WorkspaceTestGraderSchema` with bidirectional Code + OKF Wiki maintenance grading (`WikiMaintenanceCheckSchema`, `wikiPatchFiles`, isolated `validateWiki --strict`, scoped anchor check, and `analyzeDiffImpact` zero-drift verification), added `mediaSha256` to `EvalCitationInputSchema`, and added Frontier benchmark generators (`build-frontier-multimodal-corpus.mjs` and `build-frontier-code-evolution.mjs`) plus native multimodal PDF vision forwarding in the benchmark harness.

## 3. Chain Details

### Chain 1: Graph UI Build & Browser-Safe Core Consumption
- `packages/graph-ui` builds both the static Vite SPA (`dist/`) and the Node helper entry (`dist-lib/index.js` exporting `getGraphUiDistDir`) consumed by `packages/cli` (`olw graph build` / `olw graph serve`).
- All browser code in `graph-ui` MUST import core types and helpers solely via `@open-livex-wiki/core/browser`, keeping the production Vite bundle completely free of Node built-ins.

### Chain 2: 4D Routing Evaluation, V2 Multi-Track Harness & Statistical Gating
- `evaluateRouting` scores predictions across `domain`, `scene`, `repo`, and `chain` dimensions, partitioning tasks against the live wiki catalog into `fully_covered` vs `partially_uncovered` slices; `analyzeConsumptionLogs` aggregates telemetry.
- `runEvalSuite` executes `olw-eval-suite/v1` benchmarks across 5 tracks using deterministic core graders, `workspace_test` isolated code-patch + hidden acceptance-test + bidirectional `wikiMaintenance` verification (`patchFiles`, `wikiPatchFiles`, `hiddenTestsDir`), pre-recorded predictions, or agent-agnostic `external-cmd` stdin/stdout SUT adapters (including multimodal PDF vision forwarding), computing `pass@1`, `pass@k`, `pass^k`, latency P50/P95, and context utilization.
- `compareEvalRuns` runs exact/continuity-corrected paired McNemar tests and seeded paired bootstrap 95% confidence intervals against versioned baseline snapshots (`benchmarks/baselines/`), blocking CI on regressions (`pnpm eval:l1`); `generateProceduralEvalSuite` produces fresh anti-contamination seeded wikis and L1/L2 tasks.
- `runScaleBenchmark` (`olw eval scale` / `pnpm eval:scale`) executes Track 5 deterministic multilingual corpus tiers (100/1,000/3,000 Latin+ZH+JA+KO pages: cold/warm SQLite, FTS5 trigram `MATCH`, 2-char CJK `LIKE`, citation & spoof guard) plus a 500-scene 3-hop reverse dependency graph tier (`getRelations` & SQL `WITH RECURSIVE`).

## 4. Pending Confirmations

None
