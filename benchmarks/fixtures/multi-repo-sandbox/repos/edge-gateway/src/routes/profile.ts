export const PROFILE_CACHE_TTL_SEC = 120;
export const PROFILE_MAX_AVATAR_BYTES = 2_097_152;
export function getTenantProfileRoute(tenantId: string) {
  return { route: `/v2/tenants/${tenantId}/profile`, cacheTtlSec: PROFILE_CACHE_TTL_SEC };
}
