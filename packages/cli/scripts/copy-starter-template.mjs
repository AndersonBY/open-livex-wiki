import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const cliPackageRoot = path.resolve(scriptDir, "..");
const sourceTemplateDir = path.resolve(cliPackageRoot, "../../templates/wiki-starter");
const destTemplatesRoot = path.resolve(cliPackageRoot, "dist/templates");
const destTemplateDir = path.resolve(destTemplatesRoot, "wiki-starter");
const destStarterBundlePath = path.resolve(destTemplatesRoot, "starter-bundle.json");

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

async function collectFiles(baseDir, currentDir = baseDir, acc = {}) {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === ".olw" || entry.name === "node_modules") {
      continue;
    }
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(baseDir, absPath, acc);
    } else if (entry.isFile()) {
      const relPosix = toPosix(path.relative(baseDir, absPath));
      const raw = await fs.readFile(absPath, "utf8");
      acc[relPosix] = raw.replace(/\r\n/g, "\n");
    }
  }
  return acc;
}

async function main() {
  const [configStat, domainsStat] = await Promise.all([
    fs.stat(path.join(sourceTemplateDir, "wiki.config.yaml")),
    fs.stat(path.join(sourceTemplateDir, "domains")),
  ]);

  if (!configStat.isFile() || !domainsStat.isDirectory()) {
    throw new Error(`Invalid starter template source at "${sourceTemplateDir}"`);
  }

  await fs.rm(destTemplateDir, { recursive: true, force: true });
  await fs.mkdir(destTemplatesRoot, { recursive: true });
  await fs.cp(sourceTemplateDir, destTemplateDir, {
    recursive: true,
    force: true,
    filter: (file) => path.basename(file) !== ".olw",
  });

  const bundledFiles = await collectFiles(sourceTemplateDir);
  const requiredDotfiles = [
    ".agents/skills/wiki-consume/SKILL.md",
    ".agents/skills/wiki-bootstrap/SKILL.md",
    ".agents/skills/wiki-incremental-update/SKILL.md",
    ".agents/skills/wiki-full-review/SKILL.md",
    ".github/workflows/wiki-ci.yml",
    ".github/workflows/wiki-daily-sync.yml",
    ".github/workflows/wiki-weekly-review.yml",
  ];
  for (const rel of requiredDotfiles) {
    if (!(rel in bundledFiles)) {
      throw new Error(`Starter template bundle is missing required dotfile "${rel}"`);
    }
  }

  await fs.writeFile(
    destStarterBundlePath,
    `${JSON.stringify({ version: 1, files: bundledFiles }, null, 2)}\n`,
    "utf8",
  );
}

await main();
