---
schema: scene-index/v1
sceneId: vouchers
title: Multi-Page Settlement Voucher Register
aliases: [voucher-register]
summary: Multi-page framed settlement vouchers with CJK notes and spoofed heading guard.
maintainers: [eval-generator]
confidence: 0.95
dependsOn: []
repositories: []
sources:
  - source: procedural
    path: vouchers.md
    pageCount: 6
anchors:
  - source: procedural
    file: vouchers.md
    kind: document
    pageRange: [1, 6]
---

## 1. Business Background

Generated multi-page settlement register stored verbatim in `pages.md`.

## 2. Change History

- Generated with seed `olw-dev-v1`.

## 3. Chain Details

### Chain 1: Verbatim Page Storage
- Full page text resides in `pages.md`.

## 4. Pending Confirmations

None
