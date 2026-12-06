export const SETTLEMENT_CAPTURE_CONFIG = {
  roundingMode: "HALF_EVEN",
  minSettlementFloorCents: 500,
  consumesTopic: "hold.reserved.v2",
  emitsTopic: "settlement.captured.v2",
} as const;

export function captureSettlement(captureCents: number) {
  if (captureCents < SETTLEMENT_CAPTURE_CONFIG.minSettlementFloorCents) {
    throw new Error("ERR_SETTLEMENT_FLOOR_4224");
  }
  return {
    capturedCents: captureCents,
    roundingMode: SETTLEMENT_CAPTURE_CONFIG.roundingMode,
    topic: SETTLEMENT_CAPTURE_CONFIG.emitsTopic,
  };
}
