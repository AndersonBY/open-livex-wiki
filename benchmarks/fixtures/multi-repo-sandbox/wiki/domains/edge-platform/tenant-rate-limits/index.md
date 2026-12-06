---
schema: scene-index/v1
sceneId: tenant-rate-limits
title: Tenant Rate-Limit Tiers & Burst Quotas
aliases:
  - x-tenant-tier
  - burst-multiplier
summary: Per-tier steady requests-per-minute limits (starter=60, growth=300, enterprise=1200) and 2.5x burst multiplier enforced via X-Tenant-Tier.
maintainers:
  - edge-team
confidence: 0.95
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 0.95
dependsOn:
  - shared-infra/hold-policy-contract
repositories:
  - repo: acme/edge-gateway
    gitUrl: https://github.com/acme/edge-gateway.git
    branch: main
    commitId: b2c3d4e
    paths:
      - src/auth/tenant-tier.ts
anchors:
  - repo: acme/edge-gateway
    file: src/auth/tenant-tier.ts
    symbol: TENANT_TIER_LIMITS
    kind: config
  - repo: acme/edge-gateway
    file: src/auth/tenant-tier.ts
    symbol: computePeakBurstLimit
    kind: function
---

## 1. Business Background

Edge gateway throttles callers by tenant tier extracted from the `X-Tenant-Tier` header and rejects burst violations with `ERR_QUOTA_BURST_4293`.

## 2. Change History

- **2026-Q1**: Standardized `burstMultiplier = 2.5` across all three tiers.

## 3. Chain Details

### Chain 1: Steady & Peak Burst Quota Computation
- `TENANT_TIER_LIMITS` configures `starter = 60 req/min`, `growth = 300 req/min`, `enterprise = 1200 req/min`, each with `burstMultiplier = 2.5`.
- `computePeakBurstLimit` returns `Math.round(requestsPerMinute * burstMultiplier)` (`enterprise` peak burst = `3000`).

## 4. Pending Confirmations

None
