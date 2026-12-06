---
schema: scene-index/v1
sceneId: refund-processing
title: Partial Refund Splits & Cross-Border Fee Rebate Rules
aliases:
  - issue-refund
  - partial-refund-splits
summary: Processes post-capture refunds up to 5 partial splits (ERR_REFUND_SPLITS_4222), enforces non_refundable cross-border fee rebate rule, and emits refund.issued.v1.
maintainers:
  - payments-team
confidence: 0.95
confidenceBreakdown:
  architecture: 0.95
  chain: 0.95
  config: 0.95
  experiment: 0.95
dependsOn:
  - payments-core/settlement-capture
  - shared-infra/hold-policy-contract
repositories:
  - repo: acme/billing-ledger
    gitUrl: https://github.com/acme/billing-ledger.git
    branch: main
    commitId: c3d4e5f
    paths:
      - src/settlement/refund.ts
anchors:
  - repo: acme/billing-ledger
    file: src/settlement/refund.ts
    symbol: REFUND_POLICY_CONFIG
    kind: config
  - repo: acme/billing-ledger
    file: src/settlement/refund.ts
    symbol: issueRefund
    kind: function
---

## 1. Business Background

Handles full and partial merchant refunds after settlement capture.

## 2. Change History

- **2026-Q2**: Locked `maxPartialRefundSplits = 5` and `crossBorderFeeRebateRule = "non_refundable"`.

## 3. Chain Details

### Chain 1: Split Limit & Fee Rebate Policy
- `issueRefund` throws `ERR_REFUND_SPLITS_4222` when `splitIndex > 5`.
- Cross-border refunds apply `crossBorderFeeRebateRule = "non_refundable"` (domestic refunds use `"pro_rata"`), emitting `refund.issued.v1`.

## 4. Pending Confirmations

None
