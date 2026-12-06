export const HOLD_RESERVE_CONFIG = {
  baseBufferBps: 185,
  crossBorderSurchargeBps: 65,
  idempotencyTtlHours: 72,
  maxHoldWindowHours: 168,
  maxRetryBackoffMs: 6400,
  emittedTopic: "hold.reserved.v2",
} as const;

export function reserveCheckoutHold(amountCents: number, crossBorder: boolean) {
  const totalBps =
    HOLD_RESERVE_CONFIG.baseBufferBps +
    (crossBorder ? HOLD_RESERVE_CONFIG.crossBorderSurchargeBps : 0);
  return {
    reservedCents: Math.ceil((amountCents * (10_000 + totalBps)) / 10_000),
    totalBps,
    maxHoldWindowHours: HOLD_RESERVE_CONFIG.maxHoldWindowHours,
    topic: HOLD_RESERVE_CONFIG.emittedTopic,
  };
}
