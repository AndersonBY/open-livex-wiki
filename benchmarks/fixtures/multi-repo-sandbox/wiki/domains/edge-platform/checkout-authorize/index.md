---
schema: scene-index/v1
sceneId: checkout-authorize
title: Checkout Authorize Gateway Chain
aliases:
  - v2-checkout-authorize
  - dynamic-hold-experiment
summary: Public POST /v2/checkout/authorize route forwarding to billing-ledger /internal/v2/holds/reserve with 4200ms timeout, exp_dynamic_hold_2026 rollout, and HTTP error mapping.
maintainers:
  - edge-team
confidence: 0.95
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 0.95
dependsOn:
  - payments-core/hold-reservation
  - shared-infra/hold-policy-contract
repositories:
  - repo: acme/edge-gateway
    gitUrl: https://github.com/acme/edge-gateway.git
    branch: main
    commitId: b2c3d4e
    paths:
      - src/routes/checkout-authorize.ts
      - src/flags/experiments.ts
anchors:
  - repo: acme/edge-gateway
    file: src/routes/checkout-authorize.ts
    symbol: handleCheckoutAuthorize
    kind: function
  - repo: acme/edge-gateway
    file: src/routes/checkout-authorize.ts
    symbol: UPSTREAM_HOLD_TIMEOUT_MS
    kind: config
  - repo: acme/edge-gateway
    file: src/flags/experiments.ts
    symbol: EXPERIMENT_ROLLOUTS
    kind: config
---

## 1. Business Background

External clients initiate payment authorization via `POST /v2/checkout/authorize` on `edge-gateway`, which evaluates rollout flags and calls `billing-ledger` synchronously.

## 2. Change History

- **2026-Q2**: Raised `UPSTREAM_HOLD_TIMEOUT_MS` to `4200` ms and rolled out `exp_dynamic_hold_2026` to `enterprise=100%`, `growth=35%`, `starter=0%`.

## 3. Chain Details

### Chain 1: Upstream Call & Experiment Rollout
- `handleCheckoutAuthorize` forwards requests to `/internal/v2/holds/reserve` with `UPSTREAM_HOLD_TIMEOUT_MS = 4200`.
- `EXPERIMENT_ROLLOUTS.exp_dynamic_hold_2026` sets rollout percentages: `enterprise = 100`, `growth = 35`, `starter = 0`.

### Chain 2: Upstream Error Code to HTTP Status Mapping
- `GATEWAY_ERROR_HTTP_MAP` maps `ERR_HOLD_EXCEEDED_4091 -> 409`, `ERR_QUOTA_BURST_4293 -> 429`, `ERR_IDEMPOTENCY_CONFLICT_4098 -> 409`, and `ERR_UPSTREAM_TIMEOUT_5041 -> 504`.

## 4. Pending Confirmations

None
