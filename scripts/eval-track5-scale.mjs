import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const cliBin = path.join(repoRoot, "packages", "cli", "dist", "bin.js");
const baselinePath = path.join(repoRoot, "benchmarks", "baselines", "v0.5.0-track5-scale.json");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "olw-eval-scale-"));
try {
  const outArgIdx = process.argv.indexOf("--out");
  const outPath =
    outArgIdx !== -1 && process.argv[outArgIdx + 1]
      ? path.resolve(process.cwd(), process.argv[outArgIdx + 1])
      : path.join(tmpDir, "scale-report.json");

  const args = [
    cliBin,
    "eval",
    "scale",
    "--pages",
    "100,1000,3000",
    "--scenes",
    "500",
    "--iterations",
    "15",
    "--seed",
    "olw-scale-v1",
    "--out",
    outPath,
  ];
  if (fs.existsSync(baselinePath) && outPath !== baselinePath) {
    args.push("--compare", baselinePath, "--fail-on-regression");
  }

  console.log(
    "[eval:scale] Running Track 5 full scale & multilingual benchmark (100/1000/3000 pages + 500 scenes)...",
  );
  execFileSync(process.execPath, args, { cwd: repoRoot, stdio: "inherit" });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
