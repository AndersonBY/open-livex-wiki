export const EVAL_PACKAGE_VERSION = "0.7.0";

export {
  CONSUMPTION_MISMATCH_KINDS,
  ConsumptionLogEntrySchema,
  ConsumptionLogsFileSchema,
  ConsumptionLogsObjectSchema,
  ConsumptionMismatchKindSchema,
  ConsumptionMismatchSchema,
  parseConsumptionLogs,
  parseRoutingDataset,
  parseRoutingPredictions,
  ROUTING_DIMENSIONS,
  RouteDecisionSchema,
  RoutingDatasetItemSchema,
  RoutingDatasetObjectSchema,
  RoutingDatasetSchema,
  RoutingDimensionSchema,
  RoutingPredictionItemSchema,
  RoutingPredictionsFileSchema,
  RoutingPredictionsObjectSchema,
  RoutingTargetSetSchema,
} from "./schemas.js";
export type {
  ConsumptionLogEntry,
  ConsumptionLogsFile,
  ConsumptionMismatch,
  ConsumptionMismatchKind,
  RouteDecision,
  RoutingDatasetFile,
  RoutingDatasetItem,
  RoutingDimension,
  RoutingPredictionItem,
  RoutingPredictionsFile,
  RoutingTargetSet,
} from "./schemas.js";

export {
  evaluateRouting,
  evaluateRoutingFiles,
  formatRoutingReportMarkdown,
} from "./routing.js";
export type {
  CoverageGroup,
  DimensionMetrics,
  EscalationCalibrationSummary,
  EvaluateRoutingFilesOptions,
  EvaluateRoutingOptions,
  GroupEvaluationSummary,
  MissedSceneDiagnostic,
  RoutingEvalReport,
  RoutingSliceMetrics,
  RoutingTaskResult,
  TaskDimensionResult,
  TrajectorySummary,
  UncoveredSceneDiagnostic,
} from "./routing.js";

export {
  analyzeConsumptionLogFile,
  analyzeConsumptionLogs,
  formatConsumptionSummaryMarkdown,
} from "./telemetry.js";
export type {
  ConsumptionTelemetrySummary,
  MismatchedSceneSummary,
} from "./telemetry.js";

export {
  AbstentionGraderSchema,
  CitationAssertionGraderSchema,
  CoverageAssertionGraderSchema,
  EVAL_RUN_SCHEMA_VERSION,
  EVAL_SUITE_SCHEMA_VERSION,
  EVAL_TRACKS,
  EvalCitationInputSchema,
  EvalGraderSchema,
  EvalPredictionRecordSchema,
  EvalPredictionsFileSchema,
  EvalRouteRequestSchema,
  EvalRunReportSchema,
  EvalRunSummarySchema,
  EvalScalarSchema,
  EvalSliceSummarySchema,
  EvalSplitSchema,
  EvalSqlParamSchema,
  EvalSuiteSchema,
  EvalTaskSchema,
  EvalTaskSummarySchema,
  EvalTierSchema,
  EvalTrackSchema,
  EvalTrialMetricsSchema,
  EvalTrialOutputSchema,
  EvalTrialResultSchema,
  ExactValuesGraderSchema,
  parseEvalRunReport,
  parseEvalSuite,
  SetF1GraderSchema,
  SqlAssertionGraderSchema,
  ValidateAssertionGraderSchema,
  WikiMaintenanceCheckSchema,
  WikiSceneMaintenanceAssertionSchema,
  WorkspaceTestGraderSchema,
} from "./suite-schemas.js";
export type {
  EvalCitationInput,
  EvalGrader,
  EvalPredictionRecord,
  EvalPredictionsFile,
  EvalRouteRequest,
  EvalRunReport,
  EvalRunSummary,
  EvalScalar,
  EvalSliceSummary,
  EvalSplit,
  EvalSqlParam,
  EvalSuite,
  EvalTask,
  EvalTaskSummary,
  EvalTier,
  EvalTrack,
  EvalTrialMetrics,
  EvalTrialOutput,
  EvalTrialResult,
  WikiMaintenanceCheck,
} from "./suite-schemas.js";

export { gradeEvalTask, type GraderRuntimeContext } from "./graders.js";

export {
  compareEvalRuns,
  computeMcNemarTest,
  computePairedBootstrapCI,
  computePercentile,
  formatEvalCompareMarkdown,
} from "./stats.js";
export type {
  CompareEvalRunsOptions,
  EvalComparisonReport,
  EvalTaskDelta,
  McNemarResult,
  PairedBootstrapResult,
} from "./stats.js";

export {
  createDeterministicSutAdapter,
  createExternalCommandSutAdapter,
  createPredictionsSutAdapter,
  formatEvalRunMarkdown,
  loadEvalSuiteFile,
  runEvalSuite,
} from "./runner.js";
export type {
  EvalSutAdapter,
  EvalSutTrialContext,
  ExternalCommandSutOptions,
  RunEvalSuiteOptions,
} from "./runner.js";

export {
  generateProceduralEvalSuite,
  type GenerateProceduralSuiteOptions,
  type GenerateProceduralSuiteResult,
  type ProceduralPreset,
} from "./generator.js";

export {
  compareScaleBenchmarks,
  EVAL_SCALE_SCHEMA_VERSION,
  formatScaleBenchmarkMarkdown,
  formatScaleCompareMarkdown,
  parseScaleBenchmarkReport,
  runScaleBenchmark,
  ScaleBenchmarkReportSchema,
  ScaleGraphTierResultSchema,
  ScalePageTierResultSchema,
} from "./scale.js";
export type {
  RunScaleBenchmarkOptions,
  ScaleBenchmarkReport,
  ScaleComparisonReport,
  ScaleGraphTierResult,
  ScaleMetricDiff,
  ScalePageTierResult,
} from "./scale.js";
