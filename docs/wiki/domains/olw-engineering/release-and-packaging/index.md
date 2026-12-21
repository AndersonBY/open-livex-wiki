---
schema: scene-index/v1
sceneId: release-and-packaging
title: Release Gates, Version Sync & Topological npm Publishing
aliases:
  - publish-pipeline
  - version-bump
  - pack-verify
summary: Nine-gate verification pipeline (including self-hosted docs/wiki anchor check, L1 benchmark regression gate, and Track 5 multilingual/graph scale gate), 6-manifest + 3-constant version sync, standalone tarball smoke check, and topological 5-package npm release.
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
  - olw-architecture/mcp-and-cli
  - olw-architecture/graph-ui-and-eval
repositories:
  - repo: AndersonBY/open-livex-wiki
    gitUrl: https://github.com/AndersonBY/open-livex-wiki.git
    branch: main
    commitId: 1b14ffa358a8
    paths:
      - scripts/bump-version.mjs
      - scripts/publish-packages.mjs
      - scripts/pack-verify.mjs
      - .github/workflows/ci.yml
      - .github/workflows/release-npm.yml
anchors:
  - repo: AndersonBY/open-livex-wiki
    file: scripts/bump-version.mjs
    symbol: PACKAGE_JSON_PATHS
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: scripts/publish-packages.mjs
    symbol: PUBLISH_ORDER
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: .github/workflows/ci.yml
    symbol: verify
    kind: config
  - repo: AndersonBY/open-livex-wiki
    file: .github/workflows/release-npm.yml
    symbol: publish
    kind: config
---

## 1. Business Background

`open-livex-wiki` ships 5 interdependent public npm packages from a single pnpm workspace. Any version skew, broken `workspace:*` rewrite, missing bundled template, or Node runtime mismatch breaks fresh `npx open-livex-wiki` installations.

## 2. Change History

- **v0.4.0 (`a40af6d`, `8c26884`)**: Upgraded CI and release workflows to Node 24 (required by `node:sqlite` `setAuthorizer` tests), verified 6 release gates plus `DRY_RUN=true` preflight, and published all 5 packages via tag `v0.4.0`.
- **v0.5.0 (`08ea25f`, `3cf9fa0`)**: Added self-hosted `docs/wiki/` anchor gate (`pnpm wiki:validate`), enclosing-repo fork/mirror support, `olw link` Antigravity plugin generation, `@open-livex-wiki/eval` v2 harness + McNemar/Bootstrap `eval:l1` CI gate, 8.2x batched `git cat-file` `diff-impact` acceleration, and `query_wiki_sql` schema column descriptions.
- **v0.6.0 (`06b1412`, `a379632`, `e9a2cf9`)**: Added capability-adaptive MCP tool profiles (`--profile auto|core|full`, stdio default `auto`, cutting per-turn schema+instruction overhead 53%-63% and end-to-end prompt tokens 43%-48% across `trials=3` paired benchmarks) and Track 5 multilingual/500-scene graph scale benchmark (`olw eval scale` / `pnpm eval:scale`).
- **v0.7.0 (`9e2e468`, `4407cb5`, `c842747`, `97b2a75`)**: Added isolated `workspace_test` code-repair grader with hidden acceptance-test overlay, enforced `pnpm eval:scale` in CI, surfaced inline verified code anchors & `dependsOn` targets in `discover_scenes`, clarified `evaluate_route_coverage` corpus escalation semantics, and achieved 100.00% strict `pass^k` (140/140 trials) across dual-model (`deepseek-flash` + `gpt-6-astra`) enterprise analytical and 470-file multi-repo code-repair suites.
- **v0.8.0 (`b5e02f5`, `e2bccc6`)**: Built two unsaturated Frontier benchmark suites (24-task multimodal PDF/temporal/reversal/adversarial suite & 12-task 6-repo 878-file stale-wiki + bidirectional Code+Wiki maintenance suite) with `wikiMaintenance` grading and multimodal PDF vision adapters; fixed three root-cause gaps uncovered by those runs (`read_scene` row-param schema conflict & blank optional parameter handling in `auto`/`core`, fail-closed `pages.md` physical framing validation in `validateWiki`, and cryptographically pinned `verified_visual_anchor` citation grounding via `mediaSha256`), lifting `gpt-6-astra` Frontier Suite 1 strict `pass^k` from 87.50% to 100.00%, cutting `read_scene` tool errors from 17 to 0, and reducing average latency by 24.2% (-6.03 s).
- **v0.8.1 (`d372fe5`)**: Enabled multimodal vision forwarding by default in the Chat Completions eval adapter and tightened `buildCompactInstructions` in `@open-livex-wiki/mcp` by ~60% (`< 600` chars on pure-codebase wikis) to cut per-tool prompt duplication on MCP clients that replicate server instructions across tools.
- **v0.8.2 (`d765faf`)**: Replaced `gramFallback`'s `Number.POSITIVE_INFINITY` ceiling in `@open-livex-wiki/core` `discoverScenes` with provably sound finite per-term/per-gram upper bounds, precomputed `idRank` tie-breaking, and `thresholdLocked` safe body-only pruning — accelerating CJK n-gram and stripped-stem top-k queries by 6.4x–15.5x at 3,000 scenes with 100% exact Top-K equivalence.

## 3. Chain Details

### Chain 1: Mandatory Pre-Release Verification & Version Synchronization
- Every release candidate must pass all 9 gates: `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test`, `pnpm demo:verify`, `pnpm wiki:validate`, `pnpm eval:l1`, `pnpm eval:scale`, and `pnpm pack:verify`.
- `pnpm version:bump <semver>` (`scripts/bump-version.mjs`) updates all 6 `package.json` manifests (`PACKAGE_JSON_PATHS`) plus the 3 hardcoded runtime version constants (`CLI_VERSION`, `MCP_PACKAGE_VERSION`, `EVAL_PACKAGE_VERSION`).

### Chain 2: Topological Tag-Triggered npm Release
- Pushing an annotated `v<semver>` tag triggers `.github/workflows/release-npm.yml` on Node 24 / pnpm 11.
- `scripts/publish-packages.mjs` checks tag-to-manifest alignment, skips already-published versions idempotently, and publishes in strict `PUBLISH_ORDER`: `@open-livex-wiki/core` -> `@open-livex-wiki/eval` -> `@open-livex-wiki/graph-ui` -> `@open-livex-wiki/mcp` -> `open-livex-wiki`, then creates the GitHub Release via `gh release create`.
- Before pushing a release tag, run `DRY_RUN=true GITHUB_REF_NAME=v<semver> node scripts/publish-packages.mjs` locally as a dry-run preflight.

## 4. Pending Confirmations

None
