import type { RoutingEvalReport } from "./routing.js";
import { type RoutingDimension, ROUTING_DIMENSIONS } from "./schemas.js";

const DIMENSION_LABELS: Record<RoutingDimension, string> = {
  domain: "Domain (业务域)",
  scene: "Scene (场景)",
  repo: "Repo (仓库)",
  chain: "Chain (链路)",
};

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
