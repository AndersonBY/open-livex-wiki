---
schema: domain-index/v1
domainId: business-infrastructure
title: 业务基建
aliases:
  - 共享基建
  - 基础SDK
  - 平台能力
summary: 示例互动与直播场景共同依赖的基础配置 SDK、AB 实验分流 SDK 等可复用平台能力。
maintainers:
  - "@infra-maintainers"
---

# 业务基建

## 域身份与边界

本域用于承载跨业务域复用的平台接入规范、基础 SDK 与通用约束（`infrastructure-index/v1`），由各业务场景通过 `dependsOn` 显式引用，避免复制后各自过期。

- **域内职责**：配置读取规范、AB 实验分流接入、共享约束与子文档（如 `initBiz.md`、`getData.md`）。
- **域外边界**：具体页面交互或业务玩法编排属于对应业务域，不得直接写入本域。
- **治理规则**：对本域及下属基建知识的变更一律进入 `maintainer_review`，不允许自动合并。
