---
schema: domain-index/v1
domainId: core-business
title: Core Business
aliases:
  - starter-domain
  - sample-features
summary: Starter business domain demonstrating OKF scene structure, core interface chains, and shared infrastructure dependencies.
maintainers:
  - "@wiki-maintainers"
---

# Core Business

## Domain Identity & Boundaries

This starter business domain demonstrates how a real feature domain declares ownership, boundaries, and child business scenes (`scene-index/v1`).

- **In Scope**: End-to-end user-facing business scenes owned by the product team.
- **Out of Scope**: Generic platform SDKs (reference `business-infrastructure/*` via `dependsOn`).
