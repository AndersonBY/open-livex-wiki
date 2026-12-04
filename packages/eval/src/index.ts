export const EVAL_PACKAGE_VERSION = "0.2.11";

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
