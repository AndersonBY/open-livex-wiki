import { z } from "zod";

export const RoutingDimensionSchema = z.enum(["domain", "scene", "repo", "chain"]);
export type RoutingDimension = z.infer<typeof RoutingDimensionSchema>;

export const ROUTING_DIMENSIONS: readonly RoutingDimension[] = [
  "domain",
  "scene",
  "repo",
  "chain",
] as const;

export const RouteDecisionSchema = z.enum(["fast_path", "escalate_to_agent"]);
export type RouteDecision = z.infer<typeof RouteDecisionSchema>;

export const RoutingTargetSetSchema = z.object({
  domains: z.array(z.string()).default([]),
  scenes: z.array(z.string()).default([]),
  repos: z.array(z.string()).default([]),
  chains: z.array(z.string()).default([]),
});
export type RoutingTargetSet = z.infer<typeof RoutingTargetSetSchema>;

export const RoutingDatasetItemSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).optional(),
  query: z.string().min(1),
  expected: RoutingTargetSetSchema,
  expectedDecision: RouteDecisionSchema.optional(),
});
export type RoutingDatasetItem = z.infer<typeof RoutingDatasetItemSchema>;

export const RoutingDatasetObjectSchema = z.object({
  version: z.union([z.string().min(1), z.number().int().positive()]).optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  items: z.array(RoutingDatasetItemSchema),
});

export const RoutingDatasetSchema = z.union([
  RoutingDatasetObjectSchema,
  z.array(RoutingDatasetItemSchema),
]);
export type RoutingDatasetFile = z.infer<typeof RoutingDatasetSchema>;

export const RoutingPredictionItemSchema = z.object({
  id: z.string().min(1),
  predicted: RoutingTargetSetSchema,
  decision: RouteDecisionSchema.optional(),
  visitedScenes: z.array(z.string()).optional(),
  toolCalls: z.number().int().nonnegative().optional(),
  latencyMs: z.number().nonnegative().optional(),
  tokensUsed: z.number().int().nonnegative().optional(),
  verifiedLiveSources: z.boolean().optional(),
  adoptedPendingItems: z.boolean().optional(),
});
export type RoutingPredictionItem = z.infer<typeof RoutingPredictionItemSchema>;

export const RoutingPredictionsObjectSchema = z.object({
  model: z.string().min(1).optional(),
  runId: z.string().min(1).optional(),
  timestamp: z.string().min(1).optional(),
  items: z.array(RoutingPredictionItemSchema),
});

export const RoutingPredictionsFileSchema = z.union([
  RoutingPredictionsObjectSchema,
  z.array(RoutingPredictionItemSchema),
]);
export type RoutingPredictionsFile = z.infer<typeof RoutingPredictionsFileSchema>;

export const ConsumptionMismatchKindSchema = z.enum([
  "stale_code",
  "missing_chain",
  "broken_anchor",
  "uncovered_scene",
]);
export type ConsumptionMismatchKind = z.infer<typeof ConsumptionMismatchKindSchema>;

export const CONSUMPTION_MISMATCH_KINDS: readonly ConsumptionMismatchKind[] = [
  "stale_code",
  "missing_chain",
  "broken_anchor",
  "uncovered_scene",
] as const;

export const ConsumptionMismatchSchema = z.object({
  sceneId: z.string().min(1),
  kind: ConsumptionMismatchKindSchema,
  detail: z.string().optional(),
});
export type ConsumptionMismatch = z.infer<typeof ConsumptionMismatchSchema>;

export const ConsumptionLogEntrySchema = z.object({
  taskId: z.string().min(1),
  timestamp: z.string().min(1),
  queriedDomains: z.array(z.string()).default([]),
  selectedScenes: z.array(z.string()).default([]),
  relevantScenes: z.array(z.string()).default([]),
  adoptedScenes: z.array(z.string()).default([]),
  wikiSupportedNeeds: z.number().int().nonnegative(),
  totalNeeds: z.number().int().nonnegative(),
  mismatches: z.array(ConsumptionMismatchSchema).optional().default([]),
});
export type ConsumptionLogEntry = z.infer<typeof ConsumptionLogEntrySchema>;

export const ConsumptionLogsObjectSchema = z.object({
  version: z.union([z.string().min(1), z.number().int().positive()]).optional(),
  entries: z.array(ConsumptionLogEntrySchema),
});

export const ConsumptionLogsFileSchema = z.union([
  ConsumptionLogsObjectSchema,
  z.array(ConsumptionLogEntrySchema),
]);
export type ConsumptionLogsFile = z.infer<typeof ConsumptionLogsFileSchema>;

export function parseRoutingDataset(raw: unknown): {
  name?: string;
  version?: string | number;
  items: RoutingDatasetItem[];
} {
  const parsed = RoutingDatasetSchema.parse(raw);
  if (Array.isArray(parsed)) {
    return { items: parsed };
  }
  return {
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    ...(parsed.version !== undefined ? { version: parsed.version } : {}),
    items: parsed.items,
  };
}

export function parseRoutingPredictions(raw: unknown): {
  model?: string;
  items: RoutingPredictionItem[];
} {
  const parsed = RoutingPredictionsFileSchema.parse(raw);
  if (Array.isArray(parsed)) {
    return { items: parsed };
  }
  return {
    ...(parsed.model !== undefined ? { model: parsed.model } : {}),
    items: parsed.items,
  };
}

export function parseConsumptionLogs(raw: unknown): ConsumptionLogEntry[] {
  const parsed = ConsumptionLogsFileSchema.parse(raw);
  return Array.isArray(parsed) ? parsed : parsed.entries;
}
