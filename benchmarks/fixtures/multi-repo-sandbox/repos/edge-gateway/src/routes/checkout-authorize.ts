export const CHECKOUT_AUTHORIZE_ROUTE = "POST /v2/checkout/authorize";
export const BILLING_HOLD_ENDPOINT = "/internal/v2/holds/reserve";
export const UPSTREAM_HOLD_TIMEOUT_MS = 4200;

export const GATEWAY_ERROR_HTTP_MAP = {
  ERR_HOLD_EXCEEDED_4091: 409,
  ERR_QUOTA_BURST_4293: 429,
  ERR_IDEMPOTENCY_CONFLICT_4098: 409,
  ERR_UPSTREAM_TIMEOUT_5041: 504,
} as const;

export function handleCheckoutAuthorize(tenantTier: string, amountCents: number) {
  return {
    route: CHECKOUT_AUTHORIZE_ROUTE,
    upstream: BILLING_HOLD_ENDPOINT,
    timeoutMs: UPSTREAM_HOLD_TIMEOUT_MS,
    experimentFlag: "exp_dynamic_hold_2026",
    tenantTier,
    amountCents,
  };
}
