import fs from "node:fs/promises";
import path from "node:path";
import {
  analyzeConsumptionLogFile,
  evaluateRoutingFiles,
  formatConsumptionSummaryMarkdown,
  formatRoutingReportMarkdown,
} from "@open-livex-wiki/eval";
import { type CliContext, writeJson, writeLine } from "../io.js";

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
