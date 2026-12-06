import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  analyzeConsumptionLogFile,
  compareEvalRuns,
  compareScaleBenchmarks,
  createDeterministicSutAdapter,
  createExternalCommandSutAdapter,
  createPredictionsSutAdapter,
  EVAL_PACKAGE_VERSION,
  type EvalSutAdapter,
  evaluateRoutingFiles,
  formatConsumptionSummaryMarkdown,
  formatEvalCompareMarkdown,
  formatEvalRunMarkdown,
  formatRoutingReportMarkdown,
  formatScaleBenchmarkMarkdown,
  formatScaleCompareMarkdown,
  generateProceduralEvalSuite,
  loadEvalSuiteFile,
  parseEvalRunReport,
  parseScaleBenchmarkReport,
  type ProceduralPreset,
  runEvalSuite,
  runScaleBenchmark,
} from "@open-livex-wiki/eval";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";

export interface EvalRouteCommandOptions {
  dataset: string;
  predictions: string;
  wiki?: string;
  json?: boolean;
}

export interface EvalLogsCommandOptions {
  file: string;
  wiki?: string;
  json?: boolean;
}

export interface EvalRunCommandOptions {
  suite: string;
  sut?: "deterministic" | "external" | "predictions";
  cmd?: string;
  arg?: string[];
  predictions?: string;
  sutName?: string;
  model?: string;
  trials?: string;
  timeoutMs?: string;
  wiki?: string;
  out?: string;
  failBelow?: string;
  json?: boolean;
}

export interface EvalCompareCommandOptions {
  baseline: string;
  candidate: string;
  alpha?: string;
  epsilon?: string;
  failOnRegression?: boolean;
  out?: string;
  json?: boolean;
}

export interface EvalGenerateCommandOptions {
  preset?: string;
  seed: string;
  count?: string;
  out: string;
  json?: boolean;
}

export interface EvalScaleCommandOptions {
  pages?: string;
  scenes?: string;
  iterations?: string;
  seed?: string;
  out?: string;
  compare?: string;
  failOnRegression?: boolean;
  json?: boolean;
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function resolveInputFilePath(inputPath: string, wikiDir: string): Promise<string> {
  const fromCwd = path.resolve(process.cwd(), inputPath);
  if (path.isAbsolute(inputPath) || (await fileExists(fromCwd))) {
    return fromCwd;
  }
  const fromWiki = path.resolve(wikiDir, inputPath);
  if (await fileExists(fromWiki)) {
    return fromWiki;
  }
  return fromCwd;
}

function tryReadGitShortCommit(cwd: string): string | undefined {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return sha || undefined;
  } catch {
    return undefined;
  }
}

export async function runEvalRouteCommand(
  options: EvalRouteCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  const datasetPath = await resolveInputFilePath(options.dataset, wikiDir);
  const predictionsPath = await resolveInputFilePath(options.predictions, wikiDir);

  const report = await evaluateRoutingFiles({
    wikiDir,
    datasetPath,
    predictionsPath,
  });

  if (options.json) {
    writeJson(ctx.io, report);
    return;
  }

  writeLine(ctx.io, formatRoutingReportMarkdown(report));
}

export async function runEvalLogsCommand(
  options: EvalLogsCommandOptions,
  ctx: CliContext,
): Promise<void> {
  const wikiDir = path.resolve(options.wiki ?? process.cwd());
  const logPath = await resolveInputFilePath(options.file, wikiDir);
  const summary = await analyzeConsumptionLogFile(logPath);

  if (options.json) {
    writeJson(ctx.io, summary);
    return;
  }

  writeLine(ctx.io, formatConsumptionSummaryMarkdown(summary));
}

export async function runEvalRunCommand(
  options: EvalRunCommandOptions,
  ctx: CliContext,
): Promise<void> {
  try {
    const suitePath = path.resolve(process.cwd(), options.suite);
    const suite = await loadEvalSuiteFile(suitePath);
    const trials = options.trials ? Number(options.trials) : 1;
    if (!Number.isInteger(trials) || trials < 1 || trials > 20) {
      throw new Error(`Invalid --trials value "${options.trials}": expected integer in [1, 20].`);
    }

    const sutKind =
      options.sut ??
      (options.predictions ? "predictions" : options.cmd ? "external" : "deterministic");
    let sut: EvalSutAdapter;
    if (sutKind === "deterministic") {
      sut = createDeterministicSutAdapter(options.sutName ?? "olw-core-deterministic");
    } else if (sutKind === "predictions") {
      if (!options.predictions) {
        throw new Error("--sut predictions requires --predictions <file>.");
      }
      const predPath = path.resolve(process.cwd(), options.predictions);
      const rawPred = JSON.parse(await fs.readFile(predPath, "utf8"));
      sut = createPredictionsSutAdapter(rawPred, {
        ...(options.sutName ? { name: options.sutName } : {}),
        ...(options.model ? { model: options.model } : {}),
      });
    } else if (sutKind === "external") {
      if (!options.cmd) {
        throw new Error("--sut external requires --cmd <executable>.");
      }
      const timeoutMs = options.timeoutMs ? Number(options.timeoutMs) : undefined;
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
        throw new Error(`Invalid --timeout-ms value "${options.timeoutMs}".`);
      }
      sut = createExternalCommandSutAdapter({
        command: options.cmd,
        ...(options.arg ? { args: options.arg } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(options.sutName ? { name: options.sutName } : {}),
        ...(options.model ? { model: options.model } : {}),
      });
    } else {
      throw new Error(
        `Unsupported --sut "${String(sutKind)}". Use deterministic, external, or predictions.`,
      );
    }

    const report = await runEvalSuite({
      suite,
      suitePath,
      ...(options.wiki ? { wikiDir: path.resolve(options.wiki) } : {}),
      sut,
      trials,
      olwVersion: EVAL_PACKAGE_VERSION,
      gitCommit: tryReadGitShortCommit(process.cwd()),
    });

    if (options.out) {
      const outPath = path.resolve(process.cwd(), options.out);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }

    if (options.failBelow !== undefined) {
      const threshold = Number(options.failBelow);
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
        throw new Error(
          `Invalid --fail-below value "${options.failBelow}": expected number in [0, 1].`,
        );
      }
      if (report.summary.strictPassPowK < threshold) {
        ctx.exitCode = 1;
      }
    }

    if (options.json) {
      writeJson(ctx.io, report);
    } else {
      writeLine(ctx.io, formatEvalRunMarkdown(report));
    }
  } catch (err) {
    ctx.exitCode = 1;
    const message = err instanceof Error ? err.message : String(err);
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: message });
    } else {
      writeErrorLine(ctx.io, `Error: ${message}`);
    }
  }
}

export async function runEvalCompareCommand(
  options: EvalCompareCommandOptions,
  ctx: CliContext,
): Promise<void> {
  try {
    const baselinePath = path.resolve(process.cwd(), options.baseline);
    const candidatePath = path.resolve(process.cwd(), options.candidate);
    const baseline = parseEvalRunReport(JSON.parse(await fs.readFile(baselinePath, "utf8")));
    const candidate = parseEvalRunReport(JSON.parse(await fs.readFile(candidatePath, "utf8")));

    const alpha = options.alpha !== undefined ? Number(options.alpha) : 0.05;
    const epsilon = options.epsilon !== undefined ? Number(options.epsilon) : 0;
    if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
      throw new Error(`Invalid --alpha value "${options.alpha}": expected number in (0, 1).`);
    }
    if (!Number.isFinite(epsilon) || epsilon < 0 || epsilon > 1) {
      throw new Error(`Invalid --epsilon value "${options.epsilon}": expected number in [0, 1].`);
    }

    const comparison = compareEvalRuns(baseline, candidate, {
      alpha,
      epsilon,
      failOnRegression: Boolean(options.failOnRegression),
    });

    if (options.failOnRegression && comparison.verdict === "REGRESSION") {
      ctx.exitCode = 1;
    }

    if (options.out) {
      const outPath = path.resolve(process.cwd(), options.out);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      const content = outPath.toLowerCase().endsWith(".json")
        ? `${JSON.stringify(comparison, null, 2)}\n`
        : `${formatEvalCompareMarkdown(comparison)}\n`;
      await fs.writeFile(outPath, content, "utf8");
    }

    if (options.json) {
      writeJson(ctx.io, comparison);
    } else {
      writeLine(ctx.io, formatEvalCompareMarkdown(comparison));
    }
  } catch (err) {
    ctx.exitCode = 1;
    const message = err instanceof Error ? err.message : String(err);
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: message });
    } else {
      writeErrorLine(ctx.io, `Error: ${message}`);
    }
  }
}

export async function runEvalGenerateCommand(
  options: EvalGenerateCommandOptions,
  ctx: CliContext,
): Promise<void> {
  try {
    const preset = (options.preset ?? "analytical-ledger") as ProceduralPreset;
    if (preset !== "analytical-ledger") {
      throw new Error(`Unsupported preset "${String(preset)}". Supported: analytical-ledger.`);
    }
    const count = options.count !== undefined ? Number(options.count) : undefined;
    if (count !== undefined && (!Number.isInteger(count) || count < 6 || count > 24)) {
      throw new Error(`Invalid --count value "${options.count}": expected integer in [6, 24].`);
    }

    const result = await generateProceduralEvalSuite({
      preset,
      seed: options.seed,
      outputDir: path.resolve(process.cwd(), options.out),
      ...(count !== undefined ? { count } : {}),
    });

    if (options.json) {
      writeJson(ctx.io, result);
    } else {
      writeLine(
        ctx.io,
        `Generated procedural eval benchmark (${result.preset}, seed=${result.seed})`,
      );
      writeLine(ctx.io, `  Wiki:          ${result.wikiDir}`);
      writeLine(
        ctx.io,
        `  L1 Suite:      ${result.deterministicSuitePath} (${result.deterministicTaskCount} tasks)`,
      );
      writeLine(
        ctx.io,
        `  L2 AgentSuite: ${result.agentSuitePath} (${result.agentTaskCount} tasks)`,
      );
    }
  } catch (err) {
    ctx.exitCode = 1;
    const message = err instanceof Error ? err.message : String(err);
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: message });
    } else {
      writeErrorLine(ctx.io, `Error: ${message}`);
    }
  }
}

export async function runEvalScaleCommand(
  options: EvalScaleCommandOptions,
  ctx: CliContext,
): Promise<void> {
  try {
    const pageCounts = options.pages
      ? options.pages
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => Number(s))
      : [100, 1000, 3000];
    if (pageCounts.length === 0 || pageCounts.some((n) => !Number.isInteger(n) || n < 3)) {
      throw new Error(
        `Invalid --pages value "${options.pages ?? ""}": expected comma-separated integers >= 3.`,
      );
    }

    const sceneCount = options.scenes !== undefined ? Number(options.scenes) : 500;
    if (!Number.isInteger(sceneCount) || (sceneCount !== 0 && sceneCount < 10)) {
      throw new Error(
        `Invalid --scenes value "${options.scenes ?? ""}": expected 0 or integer >= 10.`,
      );
    }

    const queryIterations = options.iterations !== undefined ? Number(options.iterations) : 15;
    if (!Number.isInteger(queryIterations) || queryIterations < 3 || queryIterations > 100) {
      throw new Error(
        `Invalid --iterations value "${options.iterations ?? ""}": expected integer in [3, 100].`,
      );
    }

    const report = await runScaleBenchmark({
      pageCounts,
      sceneCount,
      queryIterations,
      ...(options.seed ? { seed: options.seed } : {}),
      olwVersion: EVAL_PACKAGE_VERSION,
      gitCommit: tryReadGitShortCommit(process.cwd()),
    });

    if (options.out) {
      const outPath = path.resolve(process.cwd(), options.out);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    }

    let comparison: ReturnType<typeof compareScaleBenchmarks> | undefined;
    if (options.compare) {
      const basePath = path.resolve(process.cwd(), options.compare);
      const baseline = parseScaleBenchmarkReport(JSON.parse(await fs.readFile(basePath, "utf8")));
      comparison = compareScaleBenchmarks(baseline, report);
      if (options.failOnRegression && comparison.verdict === "REGRESSION") {
        ctx.exitCode = 1;
      }
    }

    if (!report.allPassed) {
      ctx.exitCode = 1;
    }

    if (options.json) {
      writeJson(ctx.io, comparison ? { report, comparison } : report);
    } else {
      writeLine(ctx.io, formatScaleBenchmarkMarkdown(report));
      if (comparison) {
        writeLine(ctx.io, "");
        writeLine(ctx.io, formatScaleCompareMarkdown(comparison));
      }
    }
  } catch (err) {
    ctx.exitCode = 1;
    const message = err instanceof Error ? err.message : String(err);
    if (options.json) {
      writeJson(ctx.io, { ok: false, error: message });
    } else {
      writeErrorLine(ctx.io, `Error: ${message}`);
    }
  }
}
