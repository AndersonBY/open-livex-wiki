---
schema: scene-index/v1
sceneId: settlement-capture
title: Settlement Capture Rounding & Floor Enforcement
aliases:
  - capture-settlement
  - settlement-floor
summary: Captures reserved holds using HALF_EVEN rounding, enforces 500-cent minimum settlement floor (ERR_SETTLEMENT_FLOOR_4224), and emits settlement.captured.v2.
maintainers:
  - payments-team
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
  - repo: acme/billing-ledger
    gitUrl: https://github.com/acme/billing-ledger.git
    branch: main
    commitId: c3d4e5f
    paths:
      - src/settlement/capture.ts
anchors:
  - repo: acme/billing-ledger
    file: src/settlement/capture.ts
    symbol: SETTLEMENT_CAPTURE_CONFIG
    kind: config
  - repo: acme/billing-ledger
    file: src/settlement/capture.ts
    symbol: captureSettlement
    kind: function
---

## 1. Business Background

Consumes `hold.reserved.v2` events to finalize payment settlement in `billing-ledger`.

## 2. Change History

- **2026-Q1**: Enforced `minSettlementFloorCents = 500` and standardized `roundingMode = "HALF_EVEN"`.

## 3. Chain Details

### Chain 1: Capture Validation & Event Publication
- `captureSettlement` rejects amounts below `500` cents with `ERR_SETTLEMENT_FLOOR_4224`, applies `HALF_EVEN` rounding, and emits `settlement.captured.v2`.

## 4. Pending Confirmations

None
