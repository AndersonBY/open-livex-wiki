import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const cliBin = path.join(repoRoot, "packages", "cli", "dist", "bin.js");

const SUITES = [
  {
    name: "l1-analytical-dev",
    suite: path.join(repoRoot, "benchmarks", "suites", "l1-analytical-dev.json"),
    baseline: path.join(repoRoot, "benchmarks", "baselines", "v0.4.0-l1-analytical.json"),
  },
  {
    name: "l1-codebase-selfhost",
    suite: path.join(repoRoot, "benchmarks", "suites", "l1-codebase-selfhost.json"),
    baseline: path.join(repoRoot, "benchmarks", "baselines", "v0.4.0-l1-codebase.json"),
  },
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "olw-eval-l1-"));

try {
  for (const entry of SUITES) {
    const candidatePath = path.join(tmpDir, `${entry.name}.json`);
    console.log(`[eval:l1] Running ${entry.name}...`);
    execFileSync(
      process.execPath,
      [cliBin, "eval", "run", "--suite", entry.suite, "--out", candidatePath, "--fail-below", "1"],
      { cwd: repoRoot, stdio: "inherit" },
    );

    console.log(`[eval:l1] Comparing ${entry.name} against baseline...`);
    execFileSync(
      process.execPath,
      [
        cliBin,
        "eval",
        "compare",
        "--baseline",
        entry.baseline,
        "--candidate",
        candidatePath,
        "--fail-on-regression",
      ],
      { cwd: repoRoot, stdio: "inherit" },
    );
  }
  console.log("[eval:l1] Validating Track 1 multi-repo sandbox wiki (strict + live anchors)...");
  execFileSync(
    process.execPath,
    [
      cliBin,
      "validate",
      "--wiki",
      path.join(repoRoot, "benchmarks", "fixtures", "multi-repo-sandbox", "wiki"),
      "--strict",
      "--check-anchors",
    ],
    { cwd: repoRoot, stdio: "inherit" },
  );
  console.log(
    "[eval:l1] Running Track 5 multilingual & graph scale smoke (100 pages + 100 scenes)...",
  );
  execFileSync(
    process.execPath,
    [cliBin, "eval", "scale", "--pages", "100", "--scenes", "100", "--iterations", "5"],
    { cwd: repoRoot, stdio: "inherit" },
  );
  console.log("[eval:l1] ALL L1 DETERMINISTIC REGRESSION SUITES PASSED WITH ZERO REGRESSION.");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
