export const TENANT_TIER_LIMITS = {
  starter: { requestsPerMinute: 60, burstMultiplier: 2.5 },
  growth: { requestsPerMinute: 300, burstMultiplier: 2.5 },
  enterprise: { requestsPerMinute: 1200, burstMultiplier: 2.5 },
} as const;

export const TENANT_TIER_HEADER = "X-Tenant-Tier";

export function computePeakBurstLimit(tier: keyof typeof TENANT_TIER_LIMITS): number {
  const cfg = TENANT_TIER_LIMITS[tier];
  return Math.round(cfg.requestsPerMinute * cfg.burstMultiplier);
}
