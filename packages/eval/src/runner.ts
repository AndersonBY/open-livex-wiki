import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  type LoadedWiki,
  loadWiki,
  openWikiQueryHandle,
  toPosixPath,
  type WikiQueryHandle,
} from "@open-livex-wiki/core";
import { gradeEvalTask } from "./graders.js";
import { computePercentile } from "./stats.js";
import {
  EVAL_RUN_SCHEMA_VERSION,
  type EvalPredictionsFile,
  EvalPredictionsFileSchema,
  type EvalRunReport,
  type EvalSliceSummary,
  type EvalSuite,
  type EvalTask,
  type EvalTaskSummary,
  type EvalTrialOutput,
  EvalTrialOutputSchema,
  type EvalTrialResult,
  parseEvalSuite,
} from "./suite-schemas.js";

export interface EvalSutTrialContext {
  wikiDir?: string;
  trialIndex: number;
  model?: string;
}

export interface EvalSutAdapter {
  kind: "deterministic" | "external" | "predictions";
  name: string;
  model?: string;
  runTrial: (task: EvalTask, ctx: EvalSutTrialContext) => Promise<EvalTrialOutput | undefined>;
}

export interface RunEvalSuiteOptions {
  suite: EvalSuite;
  suitePath?: string;
  wikiDir?: string;
  sut: EvalSutAdapter;
  trials?: number;
  olwVersion?: string;
  gitCommit?: string;
  runId?: string;
}

const DETERMINISTIC_GRADER_TYPES = new Set([
  "sql_assertion",
  "coverage_assertion",
  "citation_assertion",
  "validate_assertion",
]);

export function createDeterministicSutAdapter(name = "olw-core-deterministic"): EvalSutAdapter {
  return {
    kind: "deterministic",
    name,
    async runTrial(task) {
      if (!DETERMINISTIC_GRADER_TYPES.has(task.grader.type)) {
        return {
          error: `Task "${task.id}" uses grader "${task.grader.type}" which requires an external SUT (--cmd) or --predictions file.`,
        };
      }
      return undefined;
    },
  };
}

export function createPredictionsSutAdapter(
  rawPredictions: EvalPredictionsFile,
  options: { name?: string; model?: string } = {},
): EvalSutAdapter {
  const parsed = EvalPredictionsFileSchema.parse(rawPredictions);
  const records = Array.isArray(parsed) ? parsed : parsed.records;
  const inferredName = Array.isArray(parsed) ? undefined : parsed.sutName;
  const inferredModel = Array.isArray(parsed) ? undefined : parsed.model;

  const byTaskAndTrial = new Map<string, EvalTrialOutput>();
  for (const record of records) {
    byTaskAndTrial.set(`${record.taskId}#${record.trialIndex}`, record.output);
  }

  return {
    kind: "predictions",
    name: options.name ?? inferredName ?? "predictions-file",
    ...((options.model ?? inferredModel) ? { model: options.model ?? inferredModel } : {}),
    async runTrial(task, ctx) {
      const exact = byTaskAndTrial.get(`${task.id}#${ctx.trialIndex}`);
      if (exact) return exact;
      if (ctx.trialIndex === 1) {
        return {
          error: `No prediction record found for task "${task.id}" trial ${ctx.trialIndex}.`,
        };
      }
      return {
        error: `No prediction record found for task "${task.id}" trial ${ctx.trialIndex}.`,
      };
    },
  };
}

export interface ExternalCommandSutOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  name?: string;
  model?: string;
}

export function createExternalCommandSutAdapter(
  options: ExternalCommandSutOptions,
): EvalSutAdapter {
  const timeoutMs = options.timeoutMs ?? 120_000;
  return {
    kind: "external",
    name: options.name ?? path.basename(options.command),
    ...(options.model ? { model: options.model } : {}),
    async runTrial(task, ctx) {
      const payload = JSON.stringify({
        task,
        wikiDir: ctx.wikiDir ? toPosixPath(ctx.wikiDir) : null,
        trialIndex: ctx.trialIndex,
        model: options.model ?? ctx.model ?? null,
      });

      const t0 = performance.now();
      return await new Promise<EvalTrialOutput>((resolve) => {
        const child = spawn(options.command, options.args ?? [], {
          cwd: options.cwd ?? process.cwd(),
          env: options.env ? { ...process.env, ...options.env } : process.env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });

        let stdout = "";
        let stderr = "";
        let settled = false;

        const finish = (out: EvalTrialOutput) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(out);
        };

        const timer = setTimeout(() => {
          child.kill();
          finish({
            error: `External SUT command timed out after ${timeoutMs}ms.`,
            metrics: { latencyMs: performance.now() - t0 },
          });
        }, timeoutMs);

        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (err) => {
          finish({
            error: `Failed to spawn external SUT "${options.command}": ${err.message}`,
            metrics: { latencyMs: performance.now() - t0 },
          });
        });
        child.on("close", (code) => {
          const elapsedMs = performance.now() - t0;
          if (code !== 0) {
            finish({
              error: `External SUT exited with code ${code ?? "null"}: ${stderr.trim() || stdout.trim()}`,
              metrics: { latencyMs: elapsedMs },
            });
            return;
          }
          try {
            const parsed = EvalTrialOutputSchema.parse(JSON.parse(stdout.trim()));
            finish({
              ...parsed,
              metrics: {
                latencyMs: parsed.metrics?.latencyMs ?? elapsedMs,
                ...parsed.metrics,
              },
            });
          } catch (err) {
            finish({
              error: `Invalid JSON output from external SUT: ${err instanceof Error ? err.message : String(err)}`,
              metrics: { latencyMs: elapsedMs },
            });
          }
        });

        child.stdin.end(payload);
      });
    },
  };
}

function meanOf(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function summarizeSlice(key: string, tasks: readonly EvalTaskSummary[]): EvalSliceSummary {
  const count = tasks.length;
  const latencies = tasks.map((t) => t.avgLatencyMs).filter((v): v is number => v !== undefined);
  return {
    key,
    taskCount: count,
    passAt1: count === 0 ? 0 : tasks.reduce((acc, t) => acc + t.passAt1, 0) / count,
    strictPassAt1: count === 0 ? 0 : tasks.reduce((acc, t) => acc + t.strictPassAt1, 0) / count,
    strictPassPowK: count === 0 ? 0 : tasks.reduce((acc, t) => acc + t.strictPassPowK, 0) / count,
    ...(latencies.length > 0 ? { avgLatencyMs: meanOf(latencies) } : {}),
  };
}

export async function runEvalSuite(options: RunEvalSuiteOptions): Promise<EvalRunReport> {
  const trialsPerTask = Math.max(1, Math.floor(options.trials ?? 1));
  const suite = options.suite;

  const resolvedSuiteDir = options.suitePath
    ? path.dirname(path.resolve(options.suitePath))
    : process.cwd();

  let resolvedWikiDir: string | undefined;
  if (options.wikiDir) {
    resolvedWikiDir = path.resolve(options.wikiDir);
  } else if (suite.wikiDir) {
    resolvedWikiDir = path.resolve(resolvedSuiteDir, suite.wikiDir);
  }

  let wiki: LoadedWiki | undefined;
  let queryHandle: WikiQueryHandle | undefined;
  const needsSql = suite.tasks.some((t) => t.grader.type === "sql_assertion");

  if (resolvedWikiDir) {
    wiki = await loadWiki(resolvedWikiDir, { strict: false });
    if (needsSql) {
      queryHandle = openWikiQueryHandle(wiki, { inMemory: true });
    }
  }

  const taskSummaries: EvalTaskSummary[] = [];

  try {
    for (const task of suite.tasks) {
      const taskTier = task.tier ?? suite.tier;
      const trials: EvalTrialResult[] = [];
      for (let trialIndex = 1; trialIndex <= trialsPerTask; trialIndex++) {
        const output = await options.sut.runTrial(task, {
          ...(resolvedWikiDir ? { wikiDir: resolvedWikiDir } : {}),
          trialIndex,
          ...(options.sut.model ? { model: options.sut.model } : {}),
        });
        const graded = await gradeEvalTask(task, trialIndex, output, {
          ...(wiki ? { wiki } : {}),
          ...(queryHandle ? { queryHandle } : {}),
          ...(resolvedWikiDir ? { wikiDir: resolvedWikiDir } : {}),
          suiteDir: resolvedSuiteDir,
        });
        trials.push(graded);
      }

      const passCount = trials.filter((t) => t.passed).length;
      const strictPassCount = trials.filter((t) => t.strictPassed).length;
      const latencies = trials.map((t) => t.latencyMs).filter((v): v is number => v !== undefined);
      const toolLatencies = trials
        .map((t) => t.toolLatencyMs)
        .filter((v): v is number => v !== undefined);
      const promptTokens = trials
        .map((t) => t.promptTokens)
        .filter((v): v is number => v !== undefined);
      const utils = trials
        .map((t) => t.contextUtilization)
        .filter((v): v is number => v !== undefined);

      taskSummaries.push({
        taskId: task.id,
        ...(task.title ? { title: task.title } : {}),
        track: task.track,
        category: task.category,
        tier: taskTier,
        trialCount: trialsPerTask,
        passCount,
        strictPassCount,
        passAt1: passCount / trialsPerTask,
        passAtK: passCount > 0 ? 1 : 0,
        passPowK: passCount === trialsPerTask ? 1 : 0,
        strictPassAt1: strictPassCount / trialsPerTask,
        strictPassPowK: strictPassCount === trialsPerTask ? 1 : 0,
        ...(latencies.length > 0 ? { avgLatencyMs: meanOf(latencies) } : {}),
        ...(toolLatencies.length > 0 ? { avgToolLatencyMs: meanOf(toolLatencies) } : {}),
        ...(promptTokens.length > 0 ? { avgPromptTokens: meanOf(promptTokens) } : {}),
        ...(utils.length > 0 ? { avgContextUtilization: meanOf(utils) } : {}),
        trials,
      });
    }
  } finally {
    queryHandle?.close();
  }

  const allTrials = taskSummaries.flatMap((t) => t.trials);
  const regressionTasks = taskSummaries.filter((t) => t.tier === "regression");
  const capabilityTasks = taskSummaries.filter((t) => t.tier === "capability");

  const valueTrials = allTrials.filter((t) => t.valuePassed !== undefined);
  const citationTrials = allTrials.filter((t) => t.citationPassed !== undefined);
  const abstentionTrials = allTrials.filter((t) => t.abstentionPassed !== undefined);
  const allLatencies = allTrials
    .map((t) => t.latencyMs)
    .filter((v): v is number => v !== undefined);
  const allToolLatencies = allTrials
    .map((t) => t.toolLatencyMs)
    .filter((v): v is number => v !== undefined);
  const allUtils = allTrials
    .map((t) => t.contextUtilization)
    .filter((v): v is number => v !== undefined);

  const count = taskSummaries.length;
  const trackMap = new Map<string, EvalTaskSummary[]>();
  const categoryMap = new Map<string, EvalTaskSummary[]>();
  for (const ts of taskSummaries) {
    const byTrackList = trackMap.get(ts.track) ?? [];
    byTrackList.push(ts);
    trackMap.set(ts.track, byTrackList);

    const byCatList = categoryMap.get(ts.category) ?? [];
    byCatList.push(ts);
    categoryMap.set(ts.category, byCatList);
  }

  const byTrack = [...trackMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => summarizeSlice(key, items));
  const byCategory = [...categoryMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, items]) => summarizeSlice(key, items));

  const latencyP50Ms = computePercentile(allLatencies, 0.5);
  const latencyP95Ms = computePercentile(allLatencies, 0.95);
  const toolLatencyP50Ms = computePercentile(allToolLatencies, 0.5);

  return {
    schema: EVAL_RUN_SCHEMA_VERSION,
    runId: options.runId ?? `run-${Date.now()}`,
    timestamp: new Date().toISOString(),
    olwVersion: options.olwVersion ?? "0.8.0",
    ...(options.gitCommit ? { gitCommit: options.gitCommit } : {}),
    suiteId: suite.suiteId,
    suiteName: suite.name,
    split: suite.split,
    tier: suite.tier,
    ...(suite.seed ? { seed: suite.seed } : {}),
    sut: {
      kind: options.sut.kind,
      name: options.sut.name,
      ...(options.sut.model ? { model: options.sut.model } : {}),
    },
    trialsPerTask,
    summary: {
      taskCount: count,
      regressionTaskCount: regressionTasks.length,
      capabilityTaskCount: capabilityTasks.length,
      passAt1: count === 0 ? 0 : taskSummaries.reduce((a, t) => a + t.passAt1, 0) / count,
      passAtK: count === 0 ? 0 : taskSummaries.reduce((a, t) => a + t.passAtK, 0) / count,
      passPowK: count === 0 ? 0 : taskSummaries.reduce((a, t) => a + t.passPowK, 0) / count,
      strictPassAt1:
        count === 0 ? 0 : taskSummaries.reduce((a, t) => a + t.strictPassAt1, 0) / count,
      strictPassPowK:
        count === 0 ? 0 : taskSummaries.reduce((a, t) => a + t.strictPassPowK, 0) / count,
      ...(regressionTasks.length > 0
        ? {
            regressionStrictPassPowK:
              regressionTasks.reduce((a, t) => a + t.strictPassPowK, 0) / regressionTasks.length,
          }
        : {}),
      ...(capabilityTasks.length > 0
        ? {
            capabilityStrictPassPowK:
              capabilityTasks.reduce((a, t) => a + t.strictPassPowK, 0) / capabilityTasks.length,
          }
        : {}),
      ...(valueTrials.length > 0
        ? { valuePassRate: valueTrials.filter((t) => t.valuePassed).length / valueTrials.length }
        : {}),
      ...(citationTrials.length > 0
        ? {
            citationGroundRate:
              citationTrials.filter((t) => t.citationPassed).length / citationTrials.length,
          }
        : {}),
      ...(abstentionTrials.length > 0
        ? {
            abstentionPassRate:
              abstentionTrials.filter((t) => t.abstentionPassed).length / abstentionTrials.length,
          }
        : {}),
      ...(latencyP50Ms !== undefined ? { latencyP50Ms } : {}),
      ...(latencyP95Ms !== undefined ? { latencyP95Ms } : {}),
      ...(toolLatencyP50Ms !== undefined ? { toolLatencyP50Ms } : {}),
      totalPromptTokens: allTrials.reduce((a, t) => a + (t.promptTokens ?? 0), 0),
      totalCompletionTokens: allTrials.reduce((a, t) => a + (t.completionTokens ?? 0), 0),
      totalCachedTokens: allTrials.reduce((a, t) => a + (t.cachedTokens ?? 0), 0),
      ...(allUtils.length > 0 ? { avgContextUtilization: meanOf(allUtils) } : {}),
    },
    byTrack,
    byCategory,
    tasks: taskSummaries,
  };
}

export async function loadEvalSuiteFile(suitePath: string): Promise<EvalSuite> {
  const raw = await fs.readFile(suitePath, "utf8");
  return parseEvalSuite(JSON.parse(raw));
}

function pct(v: number): string {
  return `${(v * 100).toFixed(2)}%`;
}

export function formatEvalRunMarkdown(report: EvalRunReport): string {
  const s = report.summary;
  const lines: string[] = [
    `# OLW Eval Run: ${report.suiteName} (\`${report.suiteId}\`)`,
    "",
    `- **Run ID**: \`${report.runId}\` | **OLW**: \`${report.olwVersion}\`${report.gitCommit ? ` (\`${report.gitCommit}\`)` : ""}`,
    `- **SUT**: \`${report.sut.kind}:${report.sut.name}\`${report.sut.model ? ` (model: \`${report.sut.model}\`)` : ""} | **Split**: \`${report.split}\` | **Trials/Task**: ${report.trialsPerTask}`,
    `- **Overall**: strict pass^k = **${pct(s.strictPassPowK)}**, strict pass@1 = **${pct(s.strictPassAt1)}**, pass@k = **${pct(s.passAtK)}** (${s.taskCount} tasks: ${s.regressionTaskCount} regression, ${s.capabilityTaskCount} capability)`,
  ];

  if (s.latencyP50Ms !== undefined) {
    lines.push(
      `- **Latency**: P50 = ${s.latencyP50Ms.toFixed(2)} ms, P95 = ${(s.latencyP95Ms ?? s.latencyP50Ms).toFixed(2)} ms${s.toolLatencyP50Ms !== undefined ? ` (tool P50 = ${s.toolLatencyP50Ms.toFixed(2)} ms)` : ""}`,
    );
  }
  if (s.totalPromptTokens > 0) {
    lines.push(
      `- **Tokens**: prompt=${s.totalPromptTokens.toLocaleString()}, completion=${s.totalCompletionTokens.toLocaleString()}, cached=${s.totalCachedTokens.toLocaleString()}${s.avgContextUtilization !== undefined ? ` | context utilization=${pct(s.avgContextUtilization)}` : ""}`,
    );
  }

  lines.push(
    "",
    "## Breakdown by Track",
    "",
    "| Track | Tasks | Strict pass@1 | Strict pass^k | Avg Latency (ms) |",
    "| --- | ---: | ---: | ---: | ---: |",
  );
  for (const row of report.byTrack) {
    lines.push(
      `| \`${row.key}\` | ${row.taskCount} | ${pct(row.strictPassAt1)} | ${pct(row.strictPassPowK)} | ${row.avgLatencyMs !== undefined ? row.avgLatencyMs.toFixed(2) : "-"} |`,
    );
  }

  const failedTasks = report.tasks.filter((t) => t.strictPassPowK < 1);
  if (failedTasks.length > 0) {
    lines.push("", "## Failed Tasks", "");
    for (const t of failedTasks) {
      const reasons = t.trials
        .flatMap((tr) => tr.reasons)
        .filter((r, i, arr) => arr.indexOf(r) === i)
        .slice(0, 3);
      lines.push(
        `- \`${t.taskId}\` (${t.track}/${t.category}, ${t.strictPassCount}/${t.trialCount}): ${reasons.join(" ; ")}`,
      );
    }
  }

  return lines.join("\n");
}
