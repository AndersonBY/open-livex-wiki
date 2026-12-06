---
schema: infrastructure-index/v1
sceneId: hold-policy-contract
title: Shared Hold Policy Schema, Error Codes & Event Topics
aliases:
  - hold-policy-schema
  - shared-error-codes
  - event-topics
summary: Canonical HoldPolicySchema (v2.4, MAX_RESERVE_ATTEMPTS=4), SHARED_ERROR_CODES registry, and EVENT_TOPICS definitions shared across gateway and billing services.
maintainers:
  - platform-team
confidence: 0.96
dependsOn: []
repositories:
  - repo: acme/shared-contracts
    gitUrl: https://github.com/acme/shared-contracts.git
    branch: main
    commitId: a1b2c3d
    paths:
      - src/schemas/hold-policy.ts
      - src/errors/codes.ts
      - src/events/topics.ts
anchors:
  - repo: acme/shared-contracts
    file: src/schemas/hold-policy.ts
    symbol: HoldPolicySchema
    kind: interface
  - repo: acme/shared-contracts
    file: src/schemas/hold-policy.ts
    symbol: MAX_RESERVE_ATTEMPTS
    kind: config
  - repo: acme/shared-contracts
    file: src/errors/codes.ts
    symbol: SHARED_ERROR_CODES
    kind: config
  - repo: acme/shared-contracts
    file: src/events/topics.ts
    symbol: EVENT_TOPICS
    kind: config
---

## Shared Foundation Contract

`acme/shared-contracts` defines the cross-service contract consumed by both `edge-gateway` and `billing-ledger`.

- **Hold Policy**: `HOLD_POLICY_VERSION = "2.4"`, `MAX_RESERVE_ATTEMPTS = 4` (`src/schemas/hold-policy.ts`).
- **Canonical Error Registry**: `SHARED_ERROR_CODES` in `src/errors/codes.ts` (including `ERR_HOLD_EXCEEDED_4091`, `ERR_QUOTA_BURST_4293`, `ERR_IDEMPOTENCY_CONFLICT_4098`, `ERR_SETTLEMENT_FLOOR_4224`; verify live file for exact total count).
- **Event Topics**: `EVENT_TOPICS` in `src/events/topics.ts` (`hold.reserved.v2`, `settlement.captured.v2`, `refund.issued.v1`).
