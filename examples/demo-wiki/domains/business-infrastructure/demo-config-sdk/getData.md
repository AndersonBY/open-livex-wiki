---
title: DemoConfig#getData 读取规范
---

# DemoConfig#getData 读取规范

## 方法签名

```ts
DemoConfig.getData<T>(
  key: { bizCode: string; subBizCode: string; schemaCode: string },
  fallback: T,
): T
```

## 约束与注意事项

1. `bizCode` 对应业务域，`subBizCode` 对应子玩法或页面场景，`schemaCode` 对应配置结构版本（如 `checkin.reward.v1`）。
2. 调用方必须传入与目标 schema 同构的 `fallback` 默认配置对象，确保配置平台不可用时主链路安全降级。
3. 严禁修改返回对象引用，应将读取结果视为只读快照。
