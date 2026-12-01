---
schema: domain-index/v1
domainId: business-infrastructure
title: Business Infrastructure
aliases:
  - shared-infra
  - platform-capabilities
summary: Reusable platform SDKs, runtime configuration patterns, and shared engineering constraints referenced by business scenes.
maintainers:
  - "@infra-maintainers"
---

# Business Infrastructure

## Domain Identity & Boundaries

This domain holds reusable cross-domain capabilities (`infrastructure-index/v1`) such as shared configuration SDKs, experiment routing, and messaging conventions.

- **In Scope**: Shared SDK integration contracts, reusable platform rules, and cross-team constraints.
- **Out of Scope**: Feature-specific business flows (those belong under business domains and reference entries here via `dependsOn`).
- **Governance**: Changes to this domain or its infrastructure entries always require explicit maintainer review (`maintainer_review`).
