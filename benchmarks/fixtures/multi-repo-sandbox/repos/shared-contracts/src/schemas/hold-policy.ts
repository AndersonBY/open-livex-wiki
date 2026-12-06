export const HOLD_POLICY_VERSION = "2.4";
export const MAX_RESERVE_ATTEMPTS = 4;

export interface HoldPolicySchema {
  version: string;
  maxReserveAttempts: number;
  baseBufferBps: number;
  crossBorderSurchargeBps: number;
  maxHoldWindowHours: number;
  idempotencyTtlHours: number;
}
