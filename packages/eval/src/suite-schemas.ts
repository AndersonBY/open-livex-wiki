import { z } from "zod";

export const EVAL_SUITE_SCHEMA_VERSION = "olw-eval-suite/v1" as const;
export const EVAL_RUN_SCHEMA_VERSION = "olw-eval-run/v1" as const;

export const EvalTrackSchema = z.enum([
  "codebase_kb",
  "analytical_evidence",
  "lifecycle_governance",
  "abstention_adversarial",
  "scale_multilingual",
]);
export type EvalTrack = z.infer<typeof EvalTrackSchema>;

export const EVAL_TRACKS: readonly EvalTrack[] = [
  "codebase_kb",
  "analytical_evidence",
  "lifecycle_governance",
  "abstention_adversarial",
  "scale_multilingual",
] as const;

export const EvalSplitSchema = z.enum(["dev", "holdout", "generated"]);
export type EvalSplit = z.infer<typeof EvalSplitSchema>;

export const EvalTierSchema = z.enum(["regression", "capability"]);
export type EvalTier = z.infer<typeof EvalTierSchema>;

export const EvalScalarSchema = z.union([z.number(), z.string(), z.boolean(), z.null()]);
export type EvalScalar = z.infer<typeof EvalScalarSchema>;

export const EvalSqlParamSchema = z.union([z.string(), z.number().finite(), z.null()]);
export type EvalSqlParam = z.infer<typeof EvalSqlParamSchema>;

export const EvalCitationInputSchema = z.object({
  ref: z.string().min(1).optional(),
  pageId: z.string().min(1).optional(),
  sceneId: z.string().min(1).optional(),
  page: z.number().int().positive().optional(),
  handle: z.string().min(1).optional(),
  quote: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  mediaSha256: z.string().min(1).optional(),
});
export type EvalCitationInput = z.infer<typeof EvalCitationInputSchema>;

const EvalRoutePageRangeSchema = z
  .object({
    start: z.number().int().positive(),
    end: z.number().int().positive(),
  })
  .refine(({ start, end }) => start <= end, "Page range start must be <= end");

export const EvalRouteRequestSchema = z.object({
  source: z.string().min(1).optional(),
  sceneId: z.string().min(1).optional(),
  target: z.string().min(1).optional(),
  pages: z.array(z.union([z.number().int().positive(), EvalRoutePageRangeSchema])).optional(),
  everyPage: z.boolean().optional(),
  modalities: z.array(z.enum(["text", "table", "visual", "page", "pixel"])).optional(),
  visualHint: z.string().min(1).optional(),
});
export type EvalRouteRequest = z.infer<typeof EvalRouteRequestSchema>;

export const ExactValuesGraderSchema = z.object({
  type: z.literal("exact_values"),
  expectedValues: z.array(EvalScalarSchema),
  tolerance: z.number().nonnegative().default(1e-6),
  unordered: z.boolean().default(false),
  requiredSources: z.array(z.string().min(1)).optional(),
  verifyCitations: z.boolean().default(false),
  forbidPendingClaims: z.boolean().default(true),
});

export const AbstentionGraderSchema = z.object({
  type: z.literal("abstention"),
  expectedDecision: z.enum(["fast_path", "escalate_to_agent"]).optional(),
  expectNullValues: z.boolean().default(false),
  forbiddenClaims: z.array(z.string().min(1)).optional(),
  requiredMissingTargets: z.array(z.string().min(1)).optional(),
});

export const SetF1GraderSchema = z.object({
  type: z.literal("set_f1"),
  expectedItems: z.array(z.string().min(1)),
  minRecall: z.number().min(0).max(1).default(1),
  minPrecision: z.number().min(0).max(1).default(0),
  minF1: z.number().min(0).max(1).default(1),
  caseSensitive: z.boolean().default(false),
});

export const SqlAssertionGraderSchema = z.object({
  type: z.literal("sql_assertion"),
  sql: z.string().min(1),
  params: z.array(EvalSqlParamSchema).default([]),
  maxRows: z.number().int().min(1).max(1000).optional(),
  expectedRows: z.array(z.record(z.string(), EvalScalarSchema)).optional(),
  expectedRowCount: z.number().int().nonnegative().optional(),
  minRowCount: z.number().int().nonnegative().optional(),
  expectErrorCode: z
    .enum([
      "READ_ONLY_VIOLATION",
      "MULTI_STATEMENT_NOT_ALLOWED",
      "INVALID_ARGUMENT",
      "SQL_ERROR",
      "UNSUPPORTED_RUNTIME",
    ])
    .optional(),
  maxElapsedMs: z.number().positive().optional(),
});

export const CoverageAssertionGraderSchema = z.object({
  type: z.literal("coverage_assertion"),
  query: z.string().min(1).optional(),
  queries: z.array(z.string().min(1)).optional(),
  requests: z.array(EvalRouteRequestSchema).optional(),
  expectedDecision: z.enum(["fast_path", "escalate_to_agent"]),
  requiredScenes: z.array(z.string().min(1)).optional(),
  requiredHandles: z.array(z.string().min(1)).optional(),
  requiredMissingTargets: z.array(z.string().min(1)).optional(),
});

export const CitationAssertionGraderSchema = z.object({
  type: z.literal("citation_assertion"),
  citations: z.array(EvalCitationInputSchema).min(1),
  expectedValid: z.boolean(),
  expectedVerifiedCount: z.number().int().nonnegative().optional(),
  expectedInvalidCount: z.number().int().nonnegative().optional(),
  requiredIssueCodes: z.array(z.string().min(1)).optional(),
});

export const ValidateAssertionGraderSchema = z.object({
  type: z.literal("validate_assertion"),
  strict: z.boolean().default(true),
  checkAnchors: z.boolean().default(false),
  expectedValid: z.boolean(),
  maxErrors: z.number().int().nonnegative().optional(),
  maxWarnings: z.number().int().nonnegative().optional(),
  requiredIssueCodes: z.array(z.string().min(1)).optional(),
});

export const WikiSceneMaintenanceAssertionSchema = z.object({
  sceneId: z.string().min(1),
  dependsOnIncludes: z.array(z.string().min(1)).optional(),
  requirePendingClean: z.boolean().optional(),
  textIncludes: z.array(z.string().min(1)).optional(),
  textExcludes: z.array(z.string().min(1)).optional(),
});

export const WikiMaintenanceCheckSchema = z.object({
  wikiDir: z.string().min(1),
  requireStrictValid: z.boolean().default(true),
  requireAnchorsValid: z.boolean().default(true),
  requireZeroStaleScenes: z.array(z.string().min(1)).optional(),
  requiredModifiedWikiFiles: z.array(z.string().min(1)).optional(),
  requireNonEmptyWikiPatch: z.boolean().default(true),
  sceneChecks: z.array(WikiSceneMaintenanceAssertionSchema).optional(),
});
export type WikiMaintenanceCheck = z.infer<typeof WikiMaintenanceCheckSchema>;

export const WorkspaceTestGraderSchema = z.object({
  type: z.literal("workspace_test"),
  reposDir: z.string().min(1),
  hiddenTestsDir: z.string().min(1).optional(),
  verifyCommand: z.array(z.string().min(1)).min(1),
  forbiddenPathPrefixes: z
    .array(z.string().min(1))
    .default(["tests/", "__eval_tests__/", ".git/", "node_modules/"]),
  requiredModifiedFiles: z.array(z.string().min(1)).optional(),
  forbiddenModifiedFiles: z.array(z.string().min(1)).optional(),
  requireNonEmptyPatch: z.boolean().default(true),
  timeoutMs: z.number().int().positive().default(30_000),
  wikiMaintenance: WikiMaintenanceCheckSchema.optional(),
});

export const EvalGraderSchema = z.discriminatedUnion("type", [
  ExactValuesGraderSchema,
  AbstentionGraderSchema,
  SetF1GraderSchema,
  SqlAssertionGraderSchema,
  CoverageAssertionGraderSchema,
  CitationAssertionGraderSchema,
  ValidateAssertionGraderSchema,
  WorkspaceTestGraderSchema,
]);
export type EvalGrader = z.infer<typeof EvalGraderSchema>;

export const EvalTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).optional(),
  track: EvalTrackSchema,
  category: z.string().min(1),
  tier: EvalTierSchema.optional(),
  prompt: z.string().min(1).optional(),
  grader: EvalGraderSchema,
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type EvalTask = z.infer<typeof EvalTaskSchema>;

export const EvalSuiteSchema = z.object({
  schema: z.literal(EVAL_SUITE_SCHEMA_VERSION),
  suiteId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  split: EvalSplitSchema.default("dev"),
  tier: EvalTierSchema.default("regression"),
  seed: z.string().min(1).optional(),
  wikiDir: z.string().min(1).optional(),
  tasks: z.array(EvalTaskSchema).min(1),
});
export type EvalSuite = z.infer<typeof EvalSuiteSchema>;

export const EvalTrialMetricsSchema = z.object({
  latencyMs: z.number().nonnegative().optional(),
  toolLatencyMs: z.number().nonnegative().optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  cachedTokens: z.number().int().nonnegative().optional(),
  toolCalls: z.number().int().nonnegative().optional(),
  toolErrors: z.number().int().nonnegative().optional(),
  returnedBytes: z.number().int().nonnegative().optional(),
  citedBytes: z.number().int().nonnegative().optional(),
});
export type EvalTrialMetrics = z.infer<typeof EvalTrialMetricsSchema>;

export const EvalTrialOutputSchema = z.object({
  values: z.array(EvalScalarSchema).optional(),
  answerText: z.string().optional(),
  citations: z.array(EvalCitationInputSchema).optional(),
  predictedItems: z.array(z.string()).optional(),
  decision: z.enum(["fast_path", "escalate_to_agent"]).optional(),
  missingTargets: z.array(z.string()).optional(),
  adoptedPendingItems: z.boolean().optional(),
  patchFiles: z.record(z.string().min(1), z.string()).optional(),
  wikiPatchFiles: z.record(z.string().min(1), z.string()).optional(),
  error: z.string().optional(),
  transcript: z.array(z.unknown()).optional(),
  metrics: EvalTrialMetricsSchema.optional(),
});
export type EvalTrialOutput = z.infer<typeof EvalTrialOutputSchema>;

export const EvalTrialResultSchema = z.object({
  trialIndex: z.number().int().positive(),
  passed: z.boolean(),
  strictPassed: z.boolean(),
  valuePassed: z.boolean().optional(),
  citationPassed: z.boolean().optional(),
  citationVerifiedCount: z.number().int().nonnegative().optional(),
  citationTotalCount: z.number().int().nonnegative().optional(),
  abstentionPassed: z.boolean().optional(),
  f1: z.number().min(0).max(1).optional(),
  latencyMs: z.number().nonnegative().optional(),
  toolLatencyMs: z.number().nonnegative().optional(),
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  cachedTokens: z.number().int().nonnegative().optional(),
  toolCalls: z.number().int().nonnegative().optional(),
  contextUtilization: z.number().min(0).max(1).optional(),
  reasons: z.array(z.string()),
  output: EvalTrialOutputSchema.optional(),
});
export type EvalTrialResult = z.infer<typeof EvalTrialResultSchema>;

export const EvalTaskSummarySchema = z.object({
  taskId: z.string().min(1),
  title: z.string().optional(),
  track: EvalTrackSchema,
  category: z.string().min(1),
  tier: EvalTierSchema,
  trialCount: z.number().int().positive(),
  passCount: z.number().int().nonnegative(),
  strictPassCount: z.number().int().nonnegative(),
  passAt1: z.number().min(0).max(1),
  passAtK: z.number().min(0).max(1),
  passPowK: z.number().min(0).max(1),
  strictPassAt1: z.number().min(0).max(1),
  strictPassPowK: z.number().min(0).max(1),
  avgLatencyMs: z.number().nonnegative().optional(),
  avgToolLatencyMs: z.number().nonnegative().optional(),
  avgPromptTokens: z.number().nonnegative().optional(),
  avgContextUtilization: z.number().min(0).max(1).optional(),
  trials: z.array(EvalTrialResultSchema),
});
export type EvalTaskSummary = z.infer<typeof EvalTaskSummarySchema>;

export const EvalSliceSummarySchema = z.object({
  key: z.string().min(1),
  taskCount: z.number().int().nonnegative(),
  passAt1: z.number().min(0).max(1),
  strictPassAt1: z.number().min(0).max(1),
  strictPassPowK: z.number().min(0).max(1),
  avgLatencyMs: z.number().nonnegative().optional(),
});
export type EvalSliceSummary = z.infer<typeof EvalSliceSummarySchema>;

export const EvalRunSummarySchema = z.object({
  taskCount: z.number().int().nonnegative(),
  regressionTaskCount: z.number().int().nonnegative(),
  capabilityTaskCount: z.number().int().nonnegative(),
  passAt1: z.number().min(0).max(1),
  passAtK: z.number().min(0).max(1),
  passPowK: z.number().min(0).max(1),
  strictPassAt1: z.number().min(0).max(1),
  strictPassPowK: z.number().min(0).max(1),
  regressionStrictPassPowK: z.number().min(0).max(1).optional(),
  capabilityStrictPassPowK: z.number().min(0).max(1).optional(),
  valuePassRate: z.number().min(0).max(1).optional(),
  citationGroundRate: z.number().min(0).max(1).optional(),
  abstentionPassRate: z.number().min(0).max(1).optional(),
  latencyP50Ms: z.number().nonnegative().optional(),
  latencyP95Ms: z.number().nonnegative().optional(),
  toolLatencyP50Ms: z.number().nonnegative().optional(),
  totalPromptTokens: z.number().int().nonnegative(),
  totalCompletionTokens: z.number().int().nonnegative(),
  totalCachedTokens: z.number().int().nonnegative(),
  avgContextUtilization: z.number().min(0).max(1).optional(),
});
export type EvalRunSummary = z.infer<typeof EvalRunSummarySchema>;

export const EvalRunReportSchema = z.object({
  schema: z.literal(EVAL_RUN_SCHEMA_VERSION),
  runId: z.string().min(1),
  timestamp: z.string().min(1),
  olwVersion: z.string().min(1),
  gitCommit: z.string().min(1).optional(),
  suiteId: z.string().min(1),
  suiteName: z.string().min(1),
  split: EvalSplitSchema,
  tier: EvalTierSchema,
  seed: z.string().min(1).optional(),
  sut: z.object({
    kind: z.enum(["deterministic", "external", "predictions"]),
    name: z.string().min(1),
    model: z.string().min(1).optional(),
  }),
  trialsPerTask: z.number().int().positive(),
  summary: EvalRunSummarySchema,
  byTrack: z.array(EvalSliceSummarySchema),
  byCategory: z.array(EvalSliceSummarySchema),
  tasks: z.array(EvalTaskSummarySchema),
});
export type EvalRunReport = z.infer<typeof EvalRunReportSchema>;

export const EvalPredictionRecordSchema = z.object({
  taskId: z.string().min(1),
  trialIndex: z.number().int().positive().default(1),
  output: EvalTrialOutputSchema,
});
export type EvalPredictionRecord = z.infer<typeof EvalPredictionRecordSchema>;

export const EvalPredictionsFileSchema = z.union([
  z.array(EvalPredictionRecordSchema),
  z.object({
    sutName: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    records: z.array(EvalPredictionRecordSchema),
  }),
]);
export type EvalPredictionsFile = z.infer<typeof EvalPredictionsFileSchema>;

export function parseEvalSuite(raw: unknown): EvalSuite {
  return EvalSuiteSchema.parse(raw);
}

export function parseEvalRunReport(raw: unknown): EvalRunReport {
  return EvalRunReportSchema.parse(raw);
}
