---
schema: domain-index/v1
domainId: shared-infra
title: Shared Contracts & Platform Schemas
aliases:
  - shared-schemas
  - canonical-errors
summary: Shared cross-repository schema definitions, canonical error codes, and asynchronous event topics.
maintainers:
  - platform-team
---

## Domain Identity & Boundaries

- **Owns**: Shared contract definitions (`HoldPolicySchema`, `SHARED_ERROR_CODES`, `EVENT_TOPICS`) inside `acme/shared-contracts`.
- **Does Not Own**: HTTP gateway routing (`edge-platform`) or ledger persistence (`payments-core`).
