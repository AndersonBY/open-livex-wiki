export const EXPERIMENT_ROLLOUTS = {
  exp_dynamic_hold_2026: {
    enterprise: 100,
    growth: 35,
    starter: 0,
  },
  exp_edge_cache_v3: { enterprise: 50, growth: 20, starter: 0 },
  exp_adaptive_gzip: { enterprise: 100, growth: 100, starter: 50 },
  exp_strict_tls13: { enterprise: 100, growth: 80, starter: 10 },
  exp_shadow_replay: { enterprise: 15, growth: 5, starter: 0 },
  exp_geo_routing_apac: { enterprise: 60, growth: 25, starter: 0 },
  exp_batch_telemetry: { enterprise: 100, growth: 100, starter: 100 },
  exp_canary_headers: { enterprise: 10, growth: 0, starter: 0 },
} as const;
