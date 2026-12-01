---
title: DemoConfig#initBiz 接入说明
---

# DemoConfig#initBiz 接入说明

## 方法签名

```ts
DemoConfig.initBiz(bizCode: string): void
```

## 约束与注意事项

1. 必须在应用启动完成前针对每个业务域 `bizCode`（如 `demo-growth`、`live-interaction`）调用一次 `initBiz`。
2. 未初始化的 `bizCode` 在调用 `DemoConfig.getData` 时会直接降级返回 `fallback`，不会抛出异常。
3. 禁止在单次请求路径内重复调用 `initBiz`。
