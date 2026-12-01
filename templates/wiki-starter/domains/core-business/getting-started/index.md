---
schema: scene-index/v1
sceneId: getting-started
title: Getting Started Feature
aliases:
  - sample-scene
  - onboarding-flow
summary: Minimal starter business scene illustrating the 4-part OKF structure, L1-L4 interface chain, and direct shared dependency.
maintainers:
  - "@wiki-maintainers"
confidence: 0.9
confidenceBreakdown:
  architecture: 0.95
  chain: 0.9
  config: 0.92
  experiment: 0.95
dependsOn:
  - business-infrastructure/shared-config
repositories:
  - repo: example/core-service
    gitUrl: https://example.com/example/core-service.git
    branch: main
    commitId: "222222222222222222222222222222222222222b"
    paths:
      - src/onboarding/
anchors:
  - repo: example/core-service
    file: src/onboarding/OnboardingController.ts
    symbol: getOnboardingStatus
    kind: function
---

# Getting Started Feature

## 1. Business Background

### Business Positioning

Template business scene showing how Coding Agents progressively discover a feature, inspect its interface chains, traverse `dependsOn`, and verify assertions against live source repositories.

### Core Architecture

```mermaid
flowchart LR
  Client["Client App"] --> API["GET /api/v1/onboarding/status"]
  API --> Service["OnboardingService"]
  Service --> Config["business-infrastructure/shared-config"]
  Service --> DB[("onboarding_state")]
```

## 2. Change History

| Date | Summary | Source Baseline |
| --- | --- | --- |
| 2026-01-01 | Initial starter scene scaffolded via `olw init` | `example/core-service@22222222` |

## 3. Chain Details

### Chain 1: Query Onboarding Status (/api/v1/onboarding/status)

- **L1 Entry Interface**: `GET /api/v1/onboarding/status` (`src/onboarding/OnboardingController.ts#getOnboardingStatus`)
- **L2 Service Orchestration**: `OnboardingService#loadUserProgress` validates user identity and merges default steps.
- **L3 Core Module**: `StepEvaluator#computeNextStep` computes completion flags and reward eligibility.
- **L4 Downstream / Config / Experiment / DB**:
  - **Config**: Reads `onboarding.steps.v1` via `business-infrastructure/shared-config` (`SharedConfig.getData`).
  - **Experiment**: None.
  - **Database**: Reads `onboarding_state` keyed by `user_id`.

## 4. Pending Confirmations

None
