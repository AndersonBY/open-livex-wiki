import fs from "node:fs/promises";
import path from "node:path";
import { type LoadedWiki, loadWiki, toPosixPath } from "@open-livex-wiki/core";
import {
  parseRoutingDataset,
  parseRoutingPredictions,
  ROUTING_DIMENSIONS,
  type RouteDecision,
  type RoutingDatasetItem,
  type RoutingDimension,
  type RoutingPredictionItem,
  type RoutingTargetSet,
} from "./schemas.js";

export type CoverageGroup = "fully_covered" | "partially_uncovered" | "unscoped";

export interface DimensionMetrics {
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  normalizedF1: number;
}

export interface GroupEvaluationSummary {
  group: "all" | CoverageGroup;
  label: string;
  taskCount: number;
  dimensions: Record<RoutingDimension, DimensionMetrics>;
  allExpectedScenesHitCount: number;
  allExpectedScenesHitRate: number;
  avgToolCalls?: number;
  avgLatencyMs?: number;
}

export type RoutingSliceMetrics = GroupEvaluationSummary;

export interface EscalationCalibrationSummary {
  evaluatedItems: number;
  matchedDecisionCount: number;
  accuracy: number;
  falseFastPathCount: number;
  unnecessaryEscalationCount: number;
}

export interface TrajectorySummary {
  tasksWithTrajectory: number;
  avgToolCalls?: number;
  avgLatencyMs?: number;
  avgTokensUsed?: number;
  unverifiedSourceCount: number;
  pendingAdoptionViolationCount: number;
}

export interface TaskDimensionResult {
  expected: string[];
  predicted: string[];
  matched: string[];
  missed: string[];
  extra: string[];
  tp: number;
  fp: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface RoutingTaskResult {
  id: string;
  title?: string;
  query: string;
  coverageGroup: CoverageGroup;
  coveredExpectedScenes: string[];
  uncoveredExpectedScenes: string[];
  hasPrediction: boolean;
  dimensions: Record<RoutingDimension, TaskDimensionResult>;
  expectedDecision?: RouteDecision;
  decision?: RouteDecision;
  visitedScenes?: string[];
  toolCalls?: number;
  latencyMs?: number;
  tokensUsed?: number;
  verifiedLiveSources?: boolean;
  adoptedPendingItems?: boolean;
}

export interface UncoveredSceneDiagnostic {
  sceneId: string;
  taskIds: string[];
  count: number;
}

export interface MissedSceneDiagnostic {
  sceneId: string;
  taskIds: string[];
  count: number;
  coveredInWiki: boolean;
}

export interface RoutingEvalReport {
  generatedAt: string;
  wikiName: string;
  wikiStats: {
    domainCount: number;
    sceneCount: number;
  };
  datasetName?: string;
  model?: string;
  taskCount: number;
  coveredTaskCount: number;
  uncoveredTaskCount: number;
  unscopedTaskCount: number;
  groups: {
    all: GroupEvaluationSummary;
    fully_covered: GroupEvaluationSummary;
    partially_uncovered: GroupEvaluationSummary;
  };
  escalationCalibration?: EscalationCalibrationSummary;
  trajectorySummary?: TrajectorySummary;
  tasks: RoutingTaskResult[];
  diagnostics: {
    uncoveredScenes: UncoveredSceneDiagnostic[];
    missedScenes: MissedSceneDiagnostic[];
    tasksMissingPredictions: string[];
  };
}

export interface EvaluateRoutingOptions {
  wiki: LoadedWiki;
  dataset: RoutingDatasetItem[];
  predictions: RoutingPredictionItem[];
  datasetName?: string;
  model?: string;
}

export interface EvaluateRoutingFilesOptions {
  wikiDir: string;
  datasetPath: string;
  predictionsPath: string;
}

const DIMENSION_TO_FIELD: Record<RoutingDimension, keyof RoutingTargetSet> = {
  domain: "domains",
  scene: "scenes",
  repo: "repos",
  chain: "chains",
};

const DIMENSION_LABELS: Record<RoutingDimension, string> = {
  domain: "Domain (业务域)",
  scene: "Scene (场景)",
  repo: "Repo (仓库)",
  chain: "Chain (链路)",
};

function round4(value: number): number {
  return Number(value.toFixed(4));
}

function round2(value: number): number {
  return Number(value.toFixed(2));
}

function normalizeSetValues(values: string[]): string[] {
  const unique = new Set<string>();
  for (const raw of values) {
    const cleaned = toPosixPath(raw.trim());
    if (cleaned.length > 0) {
      unique.add(cleaned);
    }
  }
  return Array.from(unique).sort((a, b) => a.localeCompare(b));
}

function computePrf(
  tp: number,
  fp: number,
  fn: number,
): {
  precision: number;
  recall: number;
  f1: number;
} {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    precision: round4(precision),
    recall: round4(recall),
    f1: round4(f1),
  };
}

function evaluateTaskDimension(expectedRaw: string[], predictedRaw: string[]): TaskDimensionResult {
  const expected = normalizeSetValues(expectedRaw);
  const predicted = normalizeSetValues(predictedRaw);
  const expectedSet = new Set(expected);
  const predictedSet = new Set(predicted);

  const matched = expected.filter((item) => predictedSet.has(item));
  const missed = expected.filter((item) => !predictedSet.has(item));
  const extra = predicted.filter((item) => !expectedSet.has(item));

  const tp = matched.length;
  const fp = extra.length;
  const fn = missed.length;
  const { precision, recall, f1 } = computePrf(tp, fp, fn);

  return {
    expected,
    predicted,
    matched,
    missed,
    extra,
    tp,
    fp,
    fn,
    precision,
    recall,
    f1,
  };
}

function aggregateGroup(
  group: "all" | CoverageGroup,
  label: string,
  tasks: RoutingTaskResult[],
  baselineF1?: Record<RoutingDimension, number>,
): GroupEvaluationSummary {
  const dimensions = {} as Record<RoutingDimension, DimensionMetrics>;

  for (const dim of ROUTING_DIMENSIONS) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const task of tasks) {
      tp += task.dimensions[dim].tp;
      fp += task.dimensions[dim].fp;
      fn += task.dimensions[dim].fn;
    }

    const { precision, recall, f1 } = computePrf(tp, fp, fn);
    const allDimF1 = baselineF1 ? baselineF1[dim] : f1;
    const normalizedF1 = allDimF1 > 0 ? round2(f1 / allDimF1) : 0;

    dimensions[dim] = {
      tp,
      fp,
      fn,
      precision,
      recall,
      f1,
      normalizedF1,
    };
  }

  const tasksWithExpectedScenes = tasks.filter((t) => t.dimensions.scene.expected.length > 0);
  const allExpectedScenesHitCount = tasksWithExpectedScenes.filter(
    (t) => t.dimensions.scene.missed.length === 0,
  ).length;
  const allExpectedScenesHitRate =
    tasksWithExpectedScenes.length > 0
      ? round4(allExpectedScenesHitCount / tasksWithExpectedScenes.length)
      : 0;

  const toolCallsValues = tasks
    .map((t) => t.toolCalls)
    .filter((v): v is number => typeof v === "number");
  const latencyValues = tasks
    .map((t) => t.latencyMs)
    .filter((v): v is number => typeof v === "number");

  const avgToolCalls =
    toolCallsValues.length > 0
      ? round2(toolCallsValues.reduce((acc, v) => acc + v, 0) / toolCallsValues.length)
      : undefined;
  const avgLatencyMs =
    latencyValues.length > 0
      ? round2(latencyValues.reduce((acc, v) => acc + v, 0) / latencyValues.length)
      : undefined;

  return {
    group,
    label,
    taskCount: tasks.length,
    dimensions,
    allExpectedScenesHitCount,
    allExpectedScenesHitRate,
    ...(avgToolCalls !== undefined ? { avgToolCalls } : {}),
    ...(avgLatencyMs !== undefined ? { avgLatencyMs } : {}),
  };
}

function summarizeEscalationCalibration(
  tasks: RoutingTaskResult[],
): EscalationCalibrationSummary | undefined {
  const calibratedTasks = tasks.filter((t) => t.expectedDecision !== undefined);
  if (calibratedTasks.length === 0) {
    return undefined;
  }

  let matchedDecisionCount = 0;
  let falseFastPathCount = 0;
  let unnecessaryEscalationCount = 0;

  for (const task of calibratedTasks) {
    if (task.decision === task.expectedDecision) {
      matchedDecisionCount += 1;
    } else if (task.expectedDecision === "escalate_to_agent" && task.decision === "fast_path") {
      falseFastPathCount += 1;
    } else if (task.expectedDecision === "fast_path" && task.decision === "escalate_to_agent") {
      unnecessaryEscalationCount += 1;
    }
  }

  const evaluatedItems = calibratedTasks.length;
  const accuracy = evaluatedItems > 0 ? round4(matchedDecisionCount / evaluatedItems) : 0;

  return {
    evaluatedItems,
    matchedDecisionCount,
    accuracy,
    falseFastPathCount,
    unnecessaryEscalationCount,
  };
}

function summarizeTrajectory(tasks: RoutingTaskResult[]): TrajectorySummary | undefined {
  const trajectoryTasks = tasks.filter(
    (t) =>
      t.toolCalls !== undefined ||
      t.latencyMs !== undefined ||
      t.tokensUsed !== undefined ||
      t.verifiedLiveSources !== undefined ||
      t.adoptedPendingItems !== undefined,
  );
  if (trajectoryTasks.length === 0) {
    return undefined;
  }

  const toolCallsValues = trajectoryTasks
    .map((t) => t.toolCalls)
    .filter((v): v is number => typeof v === "number");
  const latencyValues = trajectoryTasks
    .map((t) => t.latencyMs)
    .filter((v): v is number => typeof v === "number");
  const tokenValues = trajectoryTasks
    .map((t) => t.tokensUsed)
    .filter((v): v is number => typeof v === "number");

  const avgToolCalls =
    toolCallsValues.length > 0
      ? round2(toolCallsValues.reduce((acc, v) => acc + v, 0) / toolCallsValues.length)
      : undefined;
  const avgLatencyMs =
    latencyValues.length > 0
      ? round2(latencyValues.reduce((acc, v) => acc + v, 0) / latencyValues.length)
      : undefined;
  const avgTokensUsed =
    tokenValues.length > 0
      ? round2(tokenValues.reduce((acc, v) => acc + v, 0) / tokenValues.length)
      : undefined;

  const unverifiedSourceCount = trajectoryTasks.filter(
    (t) => t.verifiedLiveSources === false,
  ).length;
  const pendingAdoptionViolationCount = trajectoryTasks.filter(
    (t) => t.adoptedPendingItems === true,
  ).length;

  return {
    tasksWithTrajectory: trajectoryTasks.length,
    ...(avgToolCalls !== undefined ? { avgToolCalls } : {}),
    ...(avgLatencyMs !== undefined ? { avgLatencyMs } : {}),
    ...(avgTokensUsed !== undefined ? { avgTokensUsed } : {}),
    unverifiedSourceCount,
    pendingAdoptionViolationCount,
  };
}

/**
 * Evaluates 4-dimension routing accuracy (`domain`, `scene`, `repo`, `chain`) and splits
 * tasks by ground-truth scene coverage against the target LiveX Wiki catalog.
 */
export function evaluateRouting(options: EvaluateRoutingOptions): RoutingEvalReport {
  const { wiki, dataset, predictions, datasetName, model } = options;

  const seenDatasetIds = new Set<string>();
  for (const item of dataset) {
    if (seenDatasetIds.has(item.id)) {
      throw new Error(`Duplicate task ID "${item.id}" in routing dataset`);
    }
    seenDatasetIds.add(item.id);
  }

  const predictionMap = new Map<string, RoutingPredictionItem>();
  for (const pred of predictions) {
    if (predictionMap.has(pred.id)) {
      throw new Error(`Duplicate prediction ID "${pred.id}" in routing predictions`);
    }
    predictionMap.set(pred.id, pred);
  }

  const tasks: RoutingTaskResult[] = [];
  const uncoveredSceneMap = new Map<string, Set<string>>();
  const missedSceneMap = new Map<string, Set<string>>();
  const tasksMissingPredictions: string[] = [];

  for (const item of dataset) {
    const pred = predictionMap.get(item.id);
    const hasPrediction = pred !== undefined;
    if (!hasPrediction) {
      tasksMissingPredictions.push(item.id);
    }

    const expectedScenes = normalizeSetValues(item.expected.scenes);
    const coveredExpectedScenes: string[] = [];
    const uncoveredExpectedScenes: string[] = [];

    for (const sceneId of expectedScenes) {
      if (wiki.scenes.has(sceneId)) {
        coveredExpectedScenes.push(sceneId);
      } else {
        uncoveredExpectedScenes.push(sceneId);
        let taskSet = uncoveredSceneMap.get(sceneId);
        if (!taskSet) {
          taskSet = new Set<string>();
          uncoveredSceneMap.set(sceneId, taskSet);
        }
        taskSet.add(item.id);
      }
    }

    const coverageGroup: CoverageGroup =
      expectedScenes.length === 0
        ? "unscoped"
        : uncoveredExpectedScenes.length === 0
          ? "fully_covered"
          : "partially_uncovered";

    const predictedTargets: RoutingTargetSet = pred?.predicted ?? {
      domains: [],
      scenes: [],
      repos: [],
      chains: [],
    };

    const dimensions = {} as Record<RoutingDimension, TaskDimensionResult>;
    for (const dim of ROUTING_DIMENSIONS) {
      const field = DIMENSION_TO_FIELD[dim];
      dimensions[dim] = evaluateTaskDimension(item.expected[field], predictedTargets[field]);
    }

    for (const missedSceneId of dimensions.scene.missed) {
      let taskSet = missedSceneMap.get(missedSceneId);
      if (!taskSet) {
        taskSet = new Set<string>();
        missedSceneMap.set(missedSceneId, taskSet);
      }
      taskSet.add(item.id);
    }

    tasks.push({
      id: item.id,
      ...(item.title !== undefined ? { title: item.title } : {}),
      query: item.query,
      coverageGroup,
      coveredExpectedScenes,
      uncoveredExpectedScenes,
      hasPrediction,
      dimensions,
      ...(item.expectedDecision !== undefined ? { expectedDecision: item.expectedDecision } : {}),
      ...(pred?.decision !== undefined ? { decision: pred.decision } : {}),
      ...(pred?.visitedScenes !== undefined
        ? { visitedScenes: normalizeSetValues(pred.visitedScenes) }
        : {}),
      ...(pred?.toolCalls !== undefined ? { toolCalls: pred.toolCalls } : {}),
      ...(pred?.latencyMs !== undefined ? { latencyMs: pred.latencyMs } : {}),
      ...(pred?.tokensUsed !== undefined ? { tokensUsed: pred.tokensUsed } : {}),
      ...(pred?.verifiedLiveSources !== undefined
        ? { verifiedLiveSources: pred.verifiedLiveSources }
        : {}),
      ...(pred?.adoptedPendingItems !== undefined
        ? { adoptedPendingItems: pred.adoptedPendingItems }
        : {}),
    });
  }

  const allSummary = aggregateGroup("all", "All Tasks (全量任务基准)", tasks);
  const baselineF1: Record<RoutingDimension, number> = {
    domain: allSummary.dimensions.domain.f1,
    scene: allSummary.dimensions.scene.f1,
    repo: allSummary.dimensions.repo.f1,
    chain: allSummary.dimensions.chain.f1,
  };

  const coveredTasks = tasks.filter((t) => t.coverageGroup === "fully_covered");
  const uncoveredTasks = tasks.filter((t) => t.coverageGroup === "partially_uncovered");
  const unscopedTasks = tasks.filter((t) => t.coverageGroup === "unscoped");

  const fullyCoveredSummary = aggregateGroup(
    "fully_covered",
    "GT Fully Covered (GT 全部已覆盖组)",
    coveredTasks,
    baselineF1,
  );
  const partiallyUncoveredSummary = aggregateGroup(
    "partially_uncovered",
    "GT Partially Uncovered (GT 含未覆盖组)",
    uncoveredTasks,
    baselineF1,
  );
  const escalationCalibration = summarizeEscalationCalibration(tasks);
  const trajectorySummary = summarizeTrajectory(tasks);

  const uncoveredScenes: UncoveredSceneDiagnostic[] = Array.from(uncoveredSceneMap.entries())
    .map(([sceneId, taskSet]) => {
      const taskIds = Array.from(taskSet).sort((a, b) => a.localeCompare(b));
      return { sceneId, taskIds, count: taskIds.length };
    })
    .sort((a, b) => b.count - a.count || a.sceneId.localeCompare(b.sceneId));

  const missedScenes: MissedSceneDiagnostic[] = Array.from(missedSceneMap.entries())
    .map(([sceneId, taskSet]) => {
      const taskIds = Array.from(taskSet).sort((a, b) => a.localeCompare(b));
      return {
        sceneId,
        taskIds,
        count: taskIds.length,
        coveredInWiki: wiki.scenes.has(sceneId),
      };
    })
    .sort((a, b) => b.count - a.count || a.sceneId.localeCompare(b.sceneId));

  return {
    generatedAt: new Date().toISOString(),
    wikiName: wiki.config.name,
    wikiStats: {
      domainCount: wiki.domains.size,
      sceneCount: wiki.scenes.size,
    },
    ...(datasetName !== undefined ? { datasetName } : {}),
    ...(model !== undefined ? { model } : {}),
    taskCount: tasks.length,
    coveredTaskCount: coveredTasks.length,
    uncoveredTaskCount: uncoveredTasks.length,
    unscopedTaskCount: unscopedTasks.length,
    groups: {
      all: allSummary,
      fully_covered: fullyCoveredSummary,
      partially_uncovered: partiallyUncoveredSummary,
    },
    ...(escalationCalibration !== undefined ? { escalationCalibration } : {}),
    ...(trajectorySummary !== undefined ? { trajectorySummary } : {}),
    tasks,
    diagnostics: {
      uncoveredScenes,
      missedScenes,
      tasksMissingPredictions,
    },
  };
}

/**
 * Loads a wiki, routing dataset JSON file, and predictions JSON file from disk and runs
 * 4D routing evaluation.
 */
export async function evaluateRoutingFiles(
  options: EvaluateRoutingFilesOptions,
): Promise<RoutingEvalReport> {
  const wiki = await loadWiki(path.resolve(options.wikiDir), { strict: false });

  const [datasetRawText, predictionsRawText] = await Promise.all([
    fs.readFile(path.resolve(options.datasetPath), "utf8"),
    fs.readFile(path.resolve(options.predictionsPath), "utf8"),
  ]);

  const parsedDataset = parseRoutingDataset(JSON.parse(datasetRawText) as unknown);
  const parsedPredictions = parseRoutingPredictions(JSON.parse(predictionsRawText) as unknown);

  return evaluateRouting({
    wiki,
    dataset: parsedDataset.items,
    predictions: parsedPredictions.items,
    ...(parsedDataset.name !== undefined ? { datasetName: parsedDataset.name } : {}),
    ...(parsedPredictions.model !== undefined ? { model: parsedPredictions.model } : {}),
  });
}

function fmtPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function fmtNorm(value: number): string {
  return value.toFixed(2);
}

/**
 * Formats a `RoutingEvalReport` as a GitHub-flavored Markdown report including 4D
 * Precision/Recall/F1, Normalized F1 coverage split comparison, and gap diagnostics.
 */
export function formatRoutingReportMarkdown(report: RoutingEvalReport): string {
  const lines: string[] = [];

  lines.push("# Routing Evaluation Report");
  lines.push("");
  lines.push(
    `- **Wiki**: \`${report.wikiName}\` (${report.wikiStats.domainCount} domains, ${report.wikiStats.sceneCount} scenes/shared entries)`,
  );
  if (report.datasetName) {
    lines.push(`- **Dataset**: ${report.datasetName}`);
  }
  if (report.model) {
    lines.push(`- **Model / System**: \`${report.model}\``);
  }
  const unscopedPart =
    report.unscopedTaskCount > 0
      ? `, **${report.unscopedTaskCount}** unscoped (\`expected.scenes\` empty — excluded from coverage split)`
      : "";
  lines.push(
    `- **Tasks**: ${report.taskCount} total — **${report.coveredTaskCount}** fully covered (\`GT 全部已覆盖组\`), **${report.uncoveredTaskCount}** partially uncovered (\`GT 含未覆盖组\`)${unscopedPart}`,
  );
  if (
    report.groups.all.avgToolCalls !== undefined ||
    report.groups.all.avgLatencyMs !== undefined ||
    report.trajectorySummary?.avgTokensUsed !== undefined
  ) {
    const perfParts: string[] = [];
    if (report.groups.all.avgToolCalls !== undefined) {
      perfParts.push(`avg tool calls: ${report.groups.all.avgToolCalls}`);
    }
    if (report.groups.all.avgLatencyMs !== undefined) {
      perfParts.push(`avg latency: ${report.groups.all.avgLatencyMs} ms`);
    }
    if (report.trajectorySummary?.avgTokensUsed !== undefined) {
      perfParts.push(`avg tokens: ${report.trajectorySummary.avgTokensUsed}`);
    }
    lines.push(`- **Efficiency**: ${perfParts.join(" | ")}`);
  }
  lines.push("");

  lines.push("## 1. Overall 4-Dimension Precision / Recall / F1");
  lines.push("");
  lines.push("| Dimension | TP | FP | FN | Precision | Recall | F1 |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const dim of ROUTING_DIMENSIONS) {
    const m = report.groups.all.dimensions[dim];
    lines.push(
      `| ${DIMENSION_LABELS[dim]} | ${m.tp} | ${m.fp} | ${m.fn} | ${fmtPct(m.precision)} | ${fmtPct(m.recall)} | ${fmtPct(m.f1)} |`,
    );
  }
  lines.push("");

  lines.push("## 2. Coverage Split Comparison (Normalized F1 vs. All Tasks = 1.00)");
  lines.push("");
  lines.push(
    "> `Normalized F1 = Group Dimension F1 / All-Tasks Dimension F1` (values > 1.00 outperform the all-task baseline; values < 1.00 reflect uncovered knowledge gaps).",
  );
  lines.push("");
  lines.push(
    "| Dimension | All F1 (Base) | GT Fully Covered F1 | Fully Covered Norm F1 | GT Partially Uncovered F1 | Partially Uncovered Norm F1 |",
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
  for (const dim of ROUTING_DIMENSIONS) {
    const allDim = report.groups.all.dimensions[dim];
    const covDim = report.groups.fully_covered.dimensions[dim];
    const uncovDim = report.groups.partially_uncovered.dimensions[dim];
    const hasNonZeroBase = allDim.f1 > 0;
    const allBaseNormLabel = hasNonZeroBase ? `(${fmtNorm(allDim.normalizedF1)})` : "N/A (0.00)";
    const covNormLabel = hasNonZeroBase ? `**${fmtNorm(covDim.normalizedF1)}**` : "N/A (0.00)";
    const uncovNormLabel = hasNonZeroBase ? `**${fmtNorm(uncovDim.normalizedF1)}**` : "N/A (0.00)";
    lines.push(
      `| ${DIMENSION_LABELS[dim]} | ${fmtPct(allDim.f1)} ${allBaseNormLabel} | ${fmtPct(covDim.f1)} | ${covNormLabel} | ${fmtPct(uncovDim.f1)} | ${uncovNormLabel} |`,
    );
  }
  lines.push("");

  const allEligibleScenes = report.coveredTaskCount + report.uncoveredTaskCount;
  lines.push("### All-Scenes Complete Recall");
  lines.push("");
  lines.push("| Group | All-Scenes Hit | Rate |");
  lines.push("| --- | ---: | ---: |");
  lines.push(
    `| All Tasks | ${report.groups.all.allExpectedScenesHitCount} / ${allEligibleScenes} | ${fmtPct(report.groups.all.allExpectedScenesHitRate)} |`,
  );
  lines.push(
    `| GT Fully Covered | ${report.groups.fully_covered.allExpectedScenesHitCount} / ${report.coveredTaskCount} | ${fmtPct(report.groups.fully_covered.allExpectedScenesHitRate)} |`,
  );
  lines.push(
    `| GT Partially Uncovered | ${report.groups.partially_uncovered.allExpectedScenesHitCount} / ${report.uncoveredTaskCount} | ${fmtPct(report.groups.partially_uncovered.allExpectedScenesHitRate)} |`,
  );
  lines.push("");

  lines.push("## 3. Knowledge Coverage & Routing Diagnostics");
  lines.push("");

  if (report.diagnostics.uncoveredScenes.length > 0) {
    lines.push("### Uncovered GT Scenes (Missing from Wiki)");
    lines.push("");
    lines.push("| Missing Scene ID | Tasks Affected | Task IDs |");
    lines.push("| --- | ---: | --- |");
    for (const item of report.diagnostics.uncoveredScenes) {
      lines.push(
        `| \`${item.sceneId}\` | ${item.count} | ${item.taskIds.map((id) => `\`${id}\``).join(", ")} |`,
      );
    }
    lines.push("");
  } else {
    lines.push("- **Uncovered GT Scenes**: None (100% GT scene coverage).");
    lines.push("");
  }

  const coveredMissed = report.diagnostics.missedScenes.filter((m) => m.coveredInWiki);
  if (coveredMissed.length > 0) {
    lines.push("### Missed Covered Scenes (Routing / Alias Calibration Needed)");
    lines.push("");
    lines.push("| Scene ID | Miss Count | Task IDs |");
    lines.push("| --- | ---: | --- |");
    for (const item of coveredMissed) {
      lines.push(
        `| \`${item.sceneId}\` | ${item.count} | ${item.taskIds.map((id) => `\`${id}\``).join(", ")} |`,
      );
    }
    lines.push("");
  } else {
    lines.push("- **Missed Covered Scenes**: None.");
    lines.push("");
  }

  if (report.diagnostics.tasksMissingPredictions.length > 0) {
    lines.push(
      `- **Tasks Missing Predictions**: ${report.diagnostics.tasksMissingPredictions.map((id) => `\`${id}\``).join(", ")}`,
    );
    lines.push("");
  }

  let nextSection = 4;

  if (report.trajectorySummary) {
    const ts = report.trajectorySummary;
    lines.push(`## ${nextSection++}. Agent Execution Trajectory Summary`);
    lines.push("");
    lines.push("| Metric | Value |");
    lines.push("| --- | ---: |");
    lines.push(
      `| Tasks With Trajectory Telemetry | ${ts.tasksWithTrajectory} / ${report.taskCount} |`,
    );
    if (ts.avgToolCalls !== undefined) {
      lines.push(`| Avg Tool Calls | ${ts.avgToolCalls} |`);
    }
    if (ts.avgLatencyMs !== undefined) {
      lines.push(`| Avg Latency (ms) | ${ts.avgLatencyMs} |`);
    }
    if (ts.avgTokensUsed !== undefined) {
      lines.push(`| Avg Tokens Used | ${ts.avgTokensUsed} |`);
    }
    lines.push(
      `| Unverified Live Sources (\`verifiedLiveSources: false\`) | ${ts.unverifiedSourceCount} |`,
    );
    lines.push(
      `| Pending Confirmations Adoption Violations (\`adoptedPendingItems: true\`) | ${ts.pendingAdoptionViolationCount} |`,
    );
    lines.push("");
  }

  if (report.escalationCalibration && report.escalationCalibration.evaluatedItems > 0) {
    const ec = report.escalationCalibration;
    lines.push(`## ${nextSection++}. Escalation Calibration`);
    lines.push("");
    lines.push("| Metric | Value |");
    lines.push("| --- | ---: |");
    lines.push(`| Evaluated Items | ${ec.evaluatedItems} |`);
    lines.push(
      `| Matched Decisions | ${ec.matchedDecisionCount} / ${ec.evaluatedItems} (${fmtPct(ec.accuracy)}) |`,
    );
    lines.push(
      `| False Fast-Path Count (\`expected: escalate_to_agent\`, \`actual: fast_path\`) | ${ec.falseFastPathCount} |`,
    );
    lines.push(
      `| Unnecessary Escalation Count (\`expected: fast_path\`, \`actual: escalate_to_agent\`) | ${ec.unnecessaryEscalationCount} |`,
    );
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}
