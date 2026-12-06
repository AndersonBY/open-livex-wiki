---
schema: domain-index/v1
domainId: payments-core
title: Billing Ledger, Holds & Settlement
aliases:
  - billing-core
  - settlement-engine
summary: Checkout hold reservations, idempotent retries, settlement capture rounding, and partial refund rules.
maintainers:
  - payments-team
---

## Domain Identity & Boundaries

- **Owns**: Hold reservation, settlement capture, and refund execution inside `acme/billing-ledger`.
- **Does Not Own**: Edge HTTP throttling (`edge-platform`) or shared error registry definitions (`shared-infra`).
