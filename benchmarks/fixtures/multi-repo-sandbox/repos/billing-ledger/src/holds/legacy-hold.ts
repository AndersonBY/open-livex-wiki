// DEPRECATED v1 hold implementation retired in 2025-Q3. Kept only for historical audit log replay.
export const LEGACY_V1_HOLD_CONFIG = {
  baseBufferBps: 140,
  crossBorderSurchargeBps: 40,
  idempotencyTtlHours: 24,
  maxHoldWindowHours: 96,
  maxRetryBackoffMs: 3200,
  emittedTopic: "hold.reserved.v1",
} as const;
