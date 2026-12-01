---
schema: infrastructure-index/v1
sceneId: demo-config-sdk
title: 示例配置接入
aliases:
  - 配置接入
  - DemoConfig
  - 业务配置SDK
summary: 示例配置接入 SDK 的初始化与类型化读取规范。
maintainers:
  - "@infra-maintainers"
dependsOn: []
repositories:
  - repo: demo-team/demo-common-libs
    gitUrl: https://example.com/demo-team/demo-common-libs.git
    branch: main
    commitId: 6eeff0a2ce76bb2d29322e6e716215d9a1380252
    paths:
      - src/config/
confidence: 0.95
anchors:
  - repo: demo-team/demo-common-libs
    file: src/config/DemoConfig.ts
    symbol: DemoConfig
    kind: class
  - repo: demo-team/demo-common-libs
    file: src/config/DemoConfig.ts
    symbol: initBiz
    kind: function
  - repo: demo-team/demo-common-libs
    file: src/config/DemoConfig.ts
    symbol: getData
    kind: function
---

# 示例配置接入

## 适用场景

为业务配置提供初始化与类型化读取能力。应用以 `bizCode`、`subBizCode`、`schemaCode` 定位配置，业务管理器集中组织配置身份与读取方法。

## 服务说明

| 接口类型 | 服务接口 | 能力 | 详情 |
| --- | --- | --- | --- |
| SDK | `DemoConfig#initBiz` | 注册业务场景并预热本地配置快照 | [参考知识](./initBiz.md) |
| SDK | `DemoConfig#getData` | 按三元组键读取类型化业务配置 | [参考知识](./getData.md) |

## 接入指南

1. 在应用启动阶段调用 `DemoConfig.initBiz(bizCode)` 完成业务命名空间注册。
2. 在核心链路中调用 `DemoConfig.getData({ bizCode, subBizCode, schemaCode }, fallback)` 获取配置，并始终提供兜底默认值。
3. 本条目为 synthetic 示例共享知识，用于演示 `infrastructure-index/v1` 与子文档引用。
