---
schema: scene-index/v1
sceneId: sqlite-analytical-engine
title: Derived Read-Only SQLite Analytical Layer
aliases:
  - query-sqlite
  - trigram-fts5
  - readonly-authorizer
summary: Derived .olw/query.sqlite builder, trigram FTS5 full-text index, strict read-only setAuthorizer guard, and lazy Node 24 runtime boundary.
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
  - olw-architecture/citation-grounding
repositories:
  - repo: AndersonBY/open-livex-wiki
    gitUrl: https://github.com/AndersonBY/open-livex-wiki.git
    branch: main
    commitId: 1b14ffa358a8
    paths:
      - packages/core/src/sqlite/
anchors:
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/sqlite/index.ts
    symbol: openWikiQueryHandle
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/sqlite/readonly-guard.ts
    symbol: installGuard
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/sqlite/readonly-guard.ts
    symbol: prepareRead
    kind: function
  - repo: AndersonBY/open-livex-wiki
    file: packages/core/src/sqlite/projection.ts
    symbol: snapshotFingerprint
    kind: function
---

## 1. Business Background

Markdown files under `domains/` remain the sole source of truth. To support exact multi-hop aggregations, cross-table CSV/TSV joins, untruncated long-page scanning (>10k chars), and CJK substring search without introducing an external database, `packages/core/src/sqlite/` compiles a disposable local cache at `.olw/query.sqlite` (gitignored in user wikis).

## 2. Change History

- **v0.4.0 (`a40af6d`)**: Added derived Schema v2 SQLite engine (`meta`, `scenes`, `pages`, `pages_fts`, `table_rows`, `assets`, `relations`), trigram FTS5 indexing, 4-action `setAuthorizer` sandbox, atomic file publish, and verbatim `rows.md` single-page projection.

## 3. Chain Details

### Chain 1: Snapshot Fingerprinting & Atomic Projection
- `snapshotFingerprint(wiki)` hashes config, domain files, scene files, cached media manifests, and sibling detail docs (including `pages.md` and `rows.md`) into a deterministic SHA-256 key.
- `openWikiQueryHandle` / `buildWikiQueryDb` checks stored schema version (`WIKI_SQL_SCHEMA_VERSION`) and fingerprint; on mismatch it rebuilds into a temp file and atomically replaces `.olw/query.sqlite`.
- `pages_fts` uses `tokenize='trigram'` backed by `pages(raw_text)` so 3+ char CJK/Latin `MATCH` uses the index while 1-2 char CJK terms (`表一`, `附注`) match cleanly via `pages_fts.raw_text LIKE '%...%'`.

### Chain 2: Strict Read-Only Execution Sandbox
- `node:sqlite` is lazy-loaded inside SQL code paths so non-SQL CLI commands keep Node 22 compatibility; SQL queries fail closed with `UNSUPPORTED_RUNTIME` if `DatabaseSync.setAuthorizer` is absent (requires Node 24.10+).
- `installGuard` sets `PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;`, installs a 4-action allowlist (`SQLITE_SELECT`, `SQLITE_READ`, `SQLITE_FUNCTION`, `SQLITE_RECURSIVE`), and runs a single scoped FTS5 warm-up read where only `PRAGMA data_version` on `main` is momentarily permitted before `warming = false` locks down permanently.
- `prepareRead` rejects NUL bytes, non-`SELECT`/`WITH` prefixes, writable statements (`stmt.readonly === false`), and multi-statement payloads (`MULTI_STATEMENT_NOT_ALLOWED`).

## 4. Pending Confirmations

None
