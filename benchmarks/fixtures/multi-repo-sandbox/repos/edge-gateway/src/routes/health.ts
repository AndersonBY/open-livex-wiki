export const HEALTH_CHECK_TIMEOUT_MS = 1500;
export function checkEdgeHealth() {
  return { status: "ok", timeoutMs: HEALTH_CHECK_TIMEOUT_MS };
}
