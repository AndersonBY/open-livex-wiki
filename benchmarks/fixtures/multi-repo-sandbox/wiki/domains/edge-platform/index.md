---
schema: domain-index/v1
domainId: edge-platform
title: Edge Gateway & Tenant Controls
aliases:
  - api-gateway
  - edge-routing
summary: Public HTTP API routing, tenant rate-limit tiers, experiment rollout buckets, and upstream error mapping.
maintainers:
  - edge-team
---

## Domain Identity & Boundaries

- **Owns**: Edge HTTP endpoints, rate limiting, and experiment flag evaluation inside `acme/edge-gateway`.
- **Does Not Own**: Settlement fee math or ledger holds (`payments-core`).
