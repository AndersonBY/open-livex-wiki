---
schema: infrastructure-index/v1
sceneId: core-contracts
title: Core OKF Schemas, Loader & Browser Boundary
aliases:
  - okf-schemas
  - browser-boundary
  - validator-anchors
summary: Single source of truth for OKF Zod schemas, wiki loading, strict validation, anchor resolution, and the Node-vs-Browser export split.
maintainers:
  - AndersonBY
confidence: 0.95
dependsOn: []
repositories:
  - repo: AndersonBY/open-livex-wiki
    gitUrl: https://github.com/AndersonBY/open-livex-wiki.git
    branch: main
    commitId: 1b14ffa358a8
    paths:
      - packages/core/src/schemas.ts
      - packages/core/src/browser.ts
      - packages/core/src/validator.ts
      - packages/core/src/validator/source-resolver.ts
anchors:
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/schemas.ts
    symbol: WikiConfigSchema
    kind: interface
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/browser.ts
    symbol: exportJsonSchemas
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/validator.ts
    symbol: validateWiki
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/validator/source-resolver.ts
    symbol: resolveLocalRepoDir
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/git-utils.ts
    symbol: inspectGitFilesAtRefBatch
    kind: function
---

## Shared Foundation Contract

`packages/core` is the sole authoritative definition of OKF frontmatter schemas, directory loading, validation, dependency graph traversal, diff-impact analysis, and governance gates. Downstream packages (`cli`, `mcp`, `graph-ui`, `eval`) MUST import contracts from `@open-livex-wiki/core` rather than duplicating schemas.

## Committed evidence

`inspectSceneDrift` in `packages/core/src/scene-drift.ts` compares each selected scene's pinned commit with local HEAD. The scope includes the repository's watched paths and all declared anchor files. An omitted or empty path list covers the whole repository. A request shares one HEAD per checkout and one comparison per baseline. Unavailable repositories and missing commits remain unverified, even when another repository has known changes. The comparison excludes uncommitted edits and leaves the authored confidence unchanged.

The Node-only `evaluateLiveRouteCoverage` checks the scenes supplying evidence before allowing a fast path, including structured requests before result truncation. Committed drift or an unverifiable baseline requires live verification. The synchronous `evaluateRouteCoverage` remains available for metadata-only evaluation and browser use.

## Code symbol anchors

Node-based anchor validation and `diff-impact` share `createSymbolInspector`. It loads Babel only for JavaScript and TypeScript repository files. Both callers pass the exact source text being checked. Working-tree validation reads the current file, bare validation uses HEAD, and impact analysis reads the requested Git snapshot. Each invocation reuses parsed bindings for identical sources.

A local declaration or a named export establishes an entry point in that file. For a specific method, use `Owner#member` or `Owner.member`. An import followed by a call is only a reference. A wildcard export cannot establish a specific name without looking in another module. Reference-only and missing symbols are errors. Unverified symbols produce warnings that block strict validation. Other languages and document anchors retain lexical checks.

## Reviewing changes

`analyzeDiffImpact` groups anchor reads by checkout and resolved commit. For changed JS and TS anchor files, `symbolImpacts` compares each declaration or named export with its pinned source range. The report identifies changes to the signature, implementation, initializer, declaration or export entry and records one-based line numbers for unique matches. A comparison can also report an added, removed, reference-only or unverified symbol. Unchanged ranges still leave the file and direct dependents in scope. These comparisons describe source text and do not establish runtime behavior.

## Non-Negotiable Invariants

1. **Browser Entry Purity (`packages/core/src/browser.ts`)**:
   - `@open-livex-wiki/core/browser` is bundled into `@open-livex-wiki/graph-ui` by Vite.
   - It MUST NOT import Node-only built-ins (`node:fs`, `node:child_process`, `node:sqlite`, or `./sqlite/*`). Any Node-only export belongs exclusively in `packages/core/src/index.ts`.
2. **POSIX Logical Paths**:
   - All canonical IDs (`<domainId>/<sceneId>`), relative Markdown paths, and `graph.json` paths MUST use `/` on Windows and POSIX hosts alike.
3. **Path Containment & Repo Identity Guards**:
   - `domainsDir` and `reposDir` lookups reject absolute paths, drive prefixes, and `..` escapes (`isSafeContainedRelativePath`).
   - `resolveLocalRepoDir` validates `.git/config` origin remotes against declared network `gitUrl` keys (`hasConflictingOriginRemote`) to prevent cross-repo spoofing, with a single-entry self-hosted exception when `localPath` points to the wiki's own nearest enclosing Git root (enabling fork/mirror validation without relaxing sibling or `reposDir` checks).
4. **Governance Gate Strictness & Fail-Closed Validation**:
   - Edits to `domain-index/v1` and `infrastructure-index/v1` are never `auto_merge`; they always escalate to `maintainer_review`.
   - `validateWiki` validates `pages.md` physical page framing (`INVALID_PAGES_FRAMING`) and single-source `pageCount` consistency (`PAGES_COUNT_MISMATCH`) via `sourcePagesWithRawMap` so malformed page frames fail closed during validation/CI rather than crashing `olw sql`.
