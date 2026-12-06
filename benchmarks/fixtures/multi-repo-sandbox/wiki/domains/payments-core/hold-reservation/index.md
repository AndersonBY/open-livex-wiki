---
schema: scene-index/v1
sceneId: hold-reservation
title: Checkout Hold Reservation & Retry Policy
aliases:
  - reserve-checkout-hold
  - hold-buffer-bps
summary: Active v2 hold reservation in billing-ledger (185 bps base + 65 bps cross-border, 72h idempotency TTL, 168h hold window, 6400ms max backoff, hold.reserved.v2).
maintainers:
  - payments-team
confidence: 0.85
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 0.85
dependsOn:
  - shared-infra/hold-policy-contract
repositories:
  - repo: acme/billing-ledger
    gitUrl: https://github.com/acme/billing-ledger.git
    branch: main
    commitId: c3d4e5f
    paths:
      - src/holds/reserve-hold.ts
anchors:
  - repo: acme/billing-ledger
    file: src/holds/reserve-hold.ts
    symbol: HOLD_RESERVE_CONFIG
    kind: config
  - repo: acme/billing-ledger
    file: src/holds/reserve-hold.ts
    symbol: reserveCheckoutHold
    kind: function
---

## 1. Business Background

When `edge-gateway` forwards `/internal/v2/holds/reserve`, `billing-ledger` reserves funds under `HoldPolicySchema` v2.4. Note: `src/holds/legacy-hold.ts` (`96` hours / `hold.reserved.v1`) is deprecated and kept only for historical replay.

## 2. Change History

- **2026-Q1**: Migrated active holds from v1 (`96h`, `hold.reserved.v1`) to v2 (`168h`, `hold.reserved.v2`) in `src/holds/reserve-hold.ts`.

## 3. Chain Details

### Chain 1: Buffer Calculation, Idempotency & Event Emission
- `HOLD_RESERVE_CONFIG` defines `baseBufferBps = 185`, `crossBorderSurchargeBps = 65` (total cross-border buffer = `250` bps), `idempotencyTtlHours = 72`, `maxHoldWindowHours = 168`, and `maxRetryBackoffMs = 6400`.
- `reserveCheckoutHold` emits `hold.reserved.v2`.

## 4. Pending Confirmations

- Unverified draft proposal: whether platinum-tier tenants will receive a 0% hold surcharge after Q4 2026 (pending finance sign-off; not implemented in code).
