---
schema: domain-index/v1
domainId: olw-architecture
title: OLW Core Architecture & Contracts
aliases:
  - olw-core
  - package-architecture
  - runtime-contracts
summary: Cross-package contracts, runtime boundaries, derived SQLite engine, citation grounding, MCP/CLI adapters, and Graph UI / Eval subsystems.
maintainers:
  - AndersonBY
---

## Domain Identity & Boundaries

- **Owns**: Authoritative cross-package invariants across `packages/core`, `packages/cli`, `packages/mcp`, `packages/graph-ui`, and `packages/eval`.
- **Does Not Own**: CI release automation, tarball smoke verification, and version bumping (owned by `olw-engineering`).
- **In-Repo Governance Note**: Scene `commitId` baselines are refreshed on release milestones (`v0.5.0` = `3cf9fa0`), while every PR verifies live file and symbol anchors via `olw validate --wiki docs/wiki --strict --check-anchors`.
