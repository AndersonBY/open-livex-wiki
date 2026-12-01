import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const REGISTRY_URL = "https://registry.npmjs.org";

/**
 * Strict topological publish order matching workspace:* dependencies:
 *   core -> eval, graph-ui, mcp -> cli
 */
const PUBLISH_ORDER = [
  { dir: "packages/core", name: "@open-livex-wiki/core" },
  { dir: "packages/eval", name: "@open-livex-wiki/eval" },
  { dir: "packages/graph-ui", name: "@open-livex-wiki/graph-ui" },
  { dir: "packages/mcp", name: "@open-livex-wiki/mcp" },
  { dir: "packages/cli", name: "open-livex-wiki" },
];

function isTruthy(value) {
  return /^(1|true|yes)$/i.test((value ?? "").trim());
}

function buildChildEnv() {
  const env = { ...process.env };
  if (typeof env.NODE_AUTH_TOKEN === "string" && env.NODE_AUTH_TOKEN.trim() === "") {
    delete env.NODE_AUTH_TOKEN;
  }
  return env;
}

function execTool(cmd, args, options = {}) {
  const cwd = options.cwd ?? repoRoot;
  const env = options.env ?? buildChildEnv();
  if (process.platform === "win32" && (cmd === "pnpm" || cmd === "npm")) {
    const comspec = process.env.ComSpec || "cmd.exe";
    return spawnSync(comspec, ["/d", "/s", "/c", cmd, ...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }
  return spawnSync(cmd, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function readPackageManifest(entry) {
  const pkgJsonPath = path.join(repoRoot, entry.dir, "package.json");
  const raw = fs.readFileSync(pkgJsonPath, "utf8");
  const manifest = JSON.parse(raw);
  if (manifest.name !== entry.name) {
    throw new Error(
      `Expected package "${entry.name}" in ${entry.dir}/package.json, found "${manifest.name}".`,
    );
  }
  if (typeof manifest.version !== "string" || manifest.version.trim() === "") {
    throw new Error(`Missing or invalid version in ${entry.dir}/package.json.`);
  }
  return {
    dir: entry.dir,
    name: manifest.name,
    version: manifest.version.trim(),
  };
}

function isAlreadyPublished(name, version) {
  const spec = `${name}@${version}`;
  const result = execTool("npm", ["view", spec, "version", "--registry", REGISTRY_URL]);
  if (result.status === 0 && (result.stdout ?? "").trim() === version) {
    return true;
  }
  const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (/E404|404 Not Found|is not in this registry/i.test(combined)) {
    return false;
  }
  if (result.error) {
    throw result.error;
  }
  console.warn(
    `[warn] Could not confirm registry status for ${spec} (exit ${result.status ?? "unknown"}); proceeding to publish.`,
  );
  return false;
}

function publishPackage(pkg, { dryRun, useProvenance }) {
  const args = ["--filter", pkg.name, "publish", "--access", "public", "--no-git-checks"];
  if (useProvenance) {
    args.push("--provenance");
  }
  if (dryRun) {
    args.push("--dry-run");
  }

  console.log(
    `[publish] ${dryRun ? "(dry-run) " : ""}${pkg.name}@${pkg.version} via: pnpm ${args.join(" ")}`,
  );

  const result = execTool("pnpm", args, { inherit: true });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Failed to publish ${pkg.name}@${pkg.version} (exit code ${result.status}).`);
  }
}

function main() {
  const dryRun = isTruthy(process.env.DRY_RUN);
  const refName = (process.env.GITHUB_REF_NAME ?? "").trim();
  const isGitHubActions = process.env.GITHUB_ACTIONS === "true";

  const packages = PUBLISH_ORDER.map(readPackageManifest);

  // 1. Strict tag/version alignment check before publishing anything
  if (refName.startsWith("v")) {
    const expectedVersion = refName.slice(1);
    const mismatches = packages.filter((pkg) => pkg.version !== expectedVersion);
    if (mismatches.length > 0) {
      const detail = mismatches.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ");
      throw new Error(
        `Release tag "${refName}" requires all 5 packages to have version "${expectedVersion}", ` +
          `but found: ${detail}. Run \`pnpm version:bump ${expectedVersion}\` and re-tag.`,
      );
    }
    console.log(`[check] All 5 workspace packages match tag ${refName} (${expectedVersion}).`);
  }

  // 2. Verify auth is configured for real publishes (NPM_TOKEN or GitHub OIDC Trusted Publisher)
  const hasToken = Boolean(process.env.NODE_AUTH_TOKEN?.trim() || process.env.NPM_TOKEN?.trim());
  const hasOidc = Boolean(
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL && process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  );
  if (!dryRun && !hasToken && !hasOidc) {
    throw new Error(
      "npm authentication is not configured. Set the NPM_TOKEN repository secret (granular/automation token) " +
        "or configure npm Trusted Publishing (OIDC) for this repository on npmjs.com before publishing.",
    );
  }

  const useProvenance = isGitHubActions;
  if (dryRun) {
    console.log("[mode] DRY_RUN=true — running full publish simulation without uploading to npm.");
  }

  // 3. Publish in strict topological order (idempotent across partial-failure retries)
  let publishedCount = 0;
  let skippedCount = 0;

  for (const pkg of packages) {
    if (isAlreadyPublished(pkg.name, pkg.version)) {
      console.log(`[skip] ${pkg.name}@${pkg.version} already published`);
      skippedCount += 1;
      continue;
    }
    publishPackage(pkg, { dryRun, useProvenance });
    publishedCount += 1;
  }

  console.log(
    `[done] ${dryRun ? "Dry-run simulated" : "Published"} ${publishedCount} package(s), skipped ${skippedCount} already-published package(s).`,
  );
}

try {
  main();
} catch (error) {
  console.error(
    `[publish-packages] ERROR: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
