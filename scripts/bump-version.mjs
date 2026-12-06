import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const PACKAGE_JSON_PATHS = [
  "package.json",
  "packages/core/package.json",
  "packages/eval/package.json",
  "packages/graph-ui/package.json",
  "packages/mcp/package.json",
  "packages/cli/package.json",
];

const SOURCE_VERSION_UPDATES = [
  {
    relPath: "packages/cli/src/index.ts",
    pattern: /export const CLI_VERSION = "[^"]+";/,
    replacement: (version) => `export const CLI_VERSION = "${version}";`,
  },
  {
    relPath: "packages/eval/src/index.ts",
    pattern: /export const EVAL_PACKAGE_VERSION = "[^"]+";/,
    replacement: (version) => `export const EVAL_PACKAGE_VERSION = "${version}";`,
  },
  {
    relPath: "packages/eval/src/runner.ts",
    pattern: /olwVersion: options\.olwVersion \?\? "[^"]+",/,
    replacement: (version) => `olwVersion: options.olwVersion ?? "${version}",`,
  },
  {
    relPath: "packages/eval/src/scale.ts",
    pattern: /olwVersion: options\.olwVersion \?\? "[^"]+",/,
    replacement: (version) => `olwVersion: options.olwVersion ?? "${version}",`,
  },
  {
    relPath: "packages/mcp/src/server.ts",
    pattern: /export const MCP_PACKAGE_VERSION = "[^"]+";/,
    replacement: (version) => `export const MCP_PACKAGE_VERSION = "${version}";`,
  },
];

function main() {
  const nextVersion = (process.argv[2] ?? "").trim();
  if (!nextVersion || !SEMVER_RE.test(nextVersion)) {
    console.error("Usage: pnpm version:bump <semver>  (example: pnpm version:bump 0.1.1)");
    process.exit(1);
  }

  const updated = [];

  for (const relPath of PACKAGE_JSON_PATHS) {
    const absPath = path.join(repoRoot, relPath);
    const pkg = JSON.parse(fs.readFileSync(absPath, "utf8"));
    const prevVersion = pkg.version;
    pkg.version = nextVersion;
    fs.writeFileSync(absPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    updated.push(`${relPath}: ${prevVersion} -> ${nextVersion}`);
  }

  for (const target of SOURCE_VERSION_UPDATES) {
    const absPath = path.join(repoRoot, target.relPath);
    const content = fs.readFileSync(absPath, "utf8");
    if (!target.pattern.test(content)) {
      throw new Error(`Could not find version constant in ${target.relPath}`);
    }
    const nextContent = content.replace(target.pattern, target.replacement(nextVersion));
    fs.writeFileSync(absPath, nextContent, "utf8");
    updated.push(`${target.relPath}: updated constant -> ${nextVersion}`);
  }

  console.log(`[version:bump] Updated all workspace versions to ${nextVersion}:`);
  for (const line of updated) {
    console.log(`  - ${line}`);
  }
  console.log("");
  console.log("Next steps:");
  console.log("  1. pnpm build && pnpm test && pnpm pack:verify");
  console.log(`  2. git commit -am "chore(release): v${nextVersion}"`);
  console.log(`  3. git tag v${nextVersion} && git push origin main --follow-tags`);
}

try {
  main();
} catch (error) {
  console.error(`[version:bump] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
