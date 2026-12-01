---
schema: infrastructure-index/v1
sceneId: shared-config
title: Shared Config SDK
aliases:
  - config-sdk
  - runtime-config
summary: Standard initialization and typed read contract for runtime feature configuration across services.
maintainers:
  - "@infra-maintainers"
dependsOn: []
repositories:
  - repo: example/shared-sdk
    gitUrl: https://example.com/example/shared-sdk.git
    branch: main
    commitId: "111111111111111111111111111111111111111a"
    paths:
      - src/config/
confidence: 0.95
---

# Shared Config SDK

## Applicable Scenarios

Provides typed, namespace-isolated runtime configuration reads (`bizCode`, `subBizCode`, `schemaCode`) for backend services.

## Service Contract

| Type | Interface | Responsibility |
| --- | --- | --- |
| SDK | `SharedConfig.initBiz(bizCode)` | Register namespace and warm local snapshot cache during startup |
| SDK | `SharedConfig.getData(key, fallback)` | Read typed config payload with safe fallback on cache miss |

## Integration Constraints

1. Call `SharedConfig.initBiz(...)` once during service boot before serving traffic.
2. Always provide a deterministic fallback value so config-center outages do not break primary user flows.
