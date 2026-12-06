---
schema: domain-index/v1
domainId: olw-engineering
title: OLW Engineering, CI & Release Operations
aliases:
  - olw-release
  - ci-gates
  - npm-publishing
summary: Monorepo quality gates, version synchronization, standalone tarball verification, and topological npm publishing pipeline.
maintainers:
  - AndersonBY
---

## Domain Identity & Boundaries

- **Owns**: Workspace release gates, version bumping (`scripts/bump-version.mjs`), standalone tarball smoke verification (`scripts/pack-verify.mjs`), topological npm publishing (`scripts/publish-packages.mjs`), and GitHub Actions workflows (`.github/workflows/`).
- **Does Not Own**: Runtime parsing, SQL querying, MCP protocol handling, or UI rendering (owned by `olw-architecture`).
