import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function runCmd(cmd, args, cwd) {
  if (process.platform === "win32" && (cmd === "pnpm" || cmd === "npm")) {
    const comspec = process.env.ComSpec || "cmd.exe";
    return execFileSync(comspec, ["/d", "/s", "/c", cmd, ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  }
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function listTarGzEntries(tgzPath) {
  const compressed = fs.readFileSync(tgzPath);
  const tarBuf = zlib.gunzipSync(compressed);
  const entries = [];
  let offset = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) {
      break;
    }
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const entryName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const sizeOctal = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;
    entries.push(entryName);
    offset = offset + 512 + Math.ceil(size / 512) * 512;
  }

  return entries;
}

function readTarGzPackageJson(tgzPath) {
  const compressed = fs.readFileSync(tgzPath);
  const tarBuf = zlib.gunzipSync(compressed);
  let offset = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) {
      break;
    }
    const rawName = header.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const rawPrefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const entryName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const sizeOctal = header.subarray(124, 136).toString("utf8").replace(/\0.*$/, "").trim();
    const size = sizeOctal ? Number.parseInt(sizeOctal, 8) : 0;

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (entryName === "package/package.json") {
      return JSON.parse(tarBuf.subarray(dataStart, dataEnd).toString("utf8"));
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }

  throw new Error(`package/package.json not found inside tarball: ${tgzPath}`);
}

function runInstalledOlw(binPath, args, cwd) {
  return execFileSync(process.execPath, [binPath, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

async function main() {
  const ts = Date.now();
  const tmpPackDir = path.join(os.tmpdir(), `olw-tarball-verify-${ts}-pack`);
  const tmpConsumerDir = path.join(os.tmpdir(), `olw-tarball-verify-${ts}-consumer`);
  fs.mkdirSync(tmpPackDir, { recursive: true });
  fs.mkdirSync(tmpConsumerDir, { recursive: true });

  console.log(`[pack:verify] Packing all 5 workspace packages into ${tmpPackDir}...`);

  try {
    // 1. Pack all 5 packages via pnpm pack (runs prepack -> build and rewrites workspace:* -> version)
    const cliPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "packages", "cli", "package.json"), "utf8"),
    );
    const pkgVersion = cliPkg.version;
    assert.ok(
      typeof pkgVersion === "string" && pkgVersion.length > 0,
      "CLI package version missing",
    );

    runCmd(
      "pnpm",
      ["-r", "--filter", "./packages/*", "exec", "pnpm", "pack", "--pack-destination", tmpPackDir],
      repoRoot,
    );

    const expectedTarballs = [
      `open-livex-wiki-core-${pkgVersion}.tgz`,
      `open-livex-wiki-eval-${pkgVersion}.tgz`,
      `open-livex-wiki-graph-ui-${pkgVersion}.tgz`,
      `open-livex-wiki-mcp-${pkgVersion}.tgz`,
      `open-livex-wiki-${pkgVersion}.tgz`,
    ];

    const producedFiles = fs.readdirSync(tmpPackDir).sort();
    for (const expected of expectedTarballs) {
      assert.ok(
        producedFiles.includes(expected),
        `Missing expected tarball "${expected}". Found: ${producedFiles.join(", ")}`,
      );
    }
    assert.equal(
      producedFiles.length,
      5,
      `Expected exactly 5 tarballs, got ${producedFiles.length}`,
    );

    // 2. Verify `workspace:*` was rewritten to the exact package version inside every packed package.json
    //    and ensure repository-only `docs/media/*` assets are excluded from npm tarballs.
    for (const tgzName of expectedTarballs) {
      const tgzPath = path.join(tmpPackDir, tgzName);
      const pkgJson = readTarGzPackageJson(tgzPath);
      const serialized = JSON.stringify(pkgJson);
      assert.equal(
        serialized.includes("workspace:"),
        false,
        `Tarball ${tgzName} still contains unresolved workspace:* protocol: ${serialized}`,
      );
      const entries = listTarGzEntries(tgzPath);
      assert.equal(
        entries.some((entry) => entry.includes("docs/media/")),
        false,
        `Tarball ${tgzName} must not include docs/media/* assets`,
      );
    }

    const cliPackedManifest = readTarGzPackageJson(
      path.join(tmpPackDir, `open-livex-wiki-${pkgVersion}.tgz`),
    );
    assert.equal(cliPackedManifest.version, pkgVersion);
    assert.equal(cliPackedManifest.dependencies["@open-livex-wiki/core"], pkgVersion);
    assert.equal(cliPackedManifest.dependencies["@open-livex-wiki/eval"], pkgVersion);
    assert.equal(cliPackedManifest.dependencies["@open-livex-wiki/graph-ui"], pkgVersion);
    assert.equal(cliPackedManifest.dependencies["@open-livex-wiki/mcp"], pkgVersion);
    console.log(
      `[pack:verify] [1/3] Verified 5 tarballs & workspace:* -> ${pkgVersion} manifest rewrite.`,
    );

    // 3. Out-of-workspace consumer installation & full CLI smoke test
    runCmd("npm", ["init", "-y"], tmpConsumerDir);
    const tgzPaths = expectedTarballs.map((name) => path.join(tmpPackDir, name));
    runCmd("npm", ["install", "--no-audit", "--no-fund", ...tgzPaths], tmpConsumerDir);

    const installedBinJs = path.join(
      tmpConsumerDir,
      "node_modules",
      "open-livex-wiki",
      "dist",
      "bin.js",
    );
    assert.equal(
      fs.existsSync(installedBinJs),
      true,
      `Installed CLI bin.js missing at ${installedBinJs}`,
    );

    // 3a. `--version`
    const versionOut = runInstalledOlw(installedBinJs, ["--version"], tmpConsumerDir).trim();
    assert.equal(versionOut, pkgVersion, `Expected version ${pkgVersion}, got "${versionOut}"`);

    // 3b. `init <tmpConsumerDir>/my-wiki` -> assert all 4 skills and all 3 workflows exist
    const consumerWikiDir = path.join(tmpConsumerDir, "my-wiki");
    const initRaw = runInstalledOlw(
      installedBinJs,
      ["init", consumerWikiDir, "--json"],
      tmpConsumerDir,
    );
    const initJson = JSON.parse(initRaw);
    assert.equal(initJson.ok, true);

    const expectedSkills = [
      ".agents/skills/wiki-consume/SKILL.md",
      ".agents/skills/wiki-bootstrap/SKILL.md",
      ".agents/skills/wiki-incremental-update/SKILL.md",
      ".agents/skills/wiki-full-review/SKILL.md",
    ];
    for (const relSkill of expectedSkills) {
      const fullSkill = path.join(consumerWikiDir, ...relSkill.split("/"));
      assert.equal(fs.existsSync(fullSkill), true, `Missing scaffolded skill: ${relSkill}`);
    }

    const expectedWorkflows = [
      ".github/workflows/wiki-ci.yml",
      ".github/workflows/wiki-daily-sync.yml",
      ".github/workflows/wiki-weekly-review.yml",
    ];
    for (const relWf of expectedWorkflows) {
      const fullWf = path.join(consumerWikiDir, ...relWf.split("/"));
      assert.equal(fs.existsSync(fullWf), true, `Missing scaffolded workflow: ${relWf}`);
    }

    // 3c. `validate --wiki <tmpConsumerDir>/my-wiki --strict` (exit 0, 0 errors, 0 warnings)
    const valRaw = runInstalledOlw(
      installedBinJs,
      ["validate", "--wiki", consumerWikiDir, "--strict", "--json"],
      tmpConsumerDir,
    );
    const valJson = JSON.parse(valRaw);
    assert.equal(valJson.valid, true);
    assert.equal(valJson.errorCount, 0);
    assert.equal(valJson.warningCount, 0);

    // 3d. `schema scene-index/v1 --json` (exit 0)
    const schemaRaw = runInstalledOlw(
      installedBinJs,
      ["schema", "scene-index/v1", "--json"],
      tmpConsumerDir,
    );
    const schemaJson = JSON.parse(schemaRaw);
    assert.equal(schemaJson.ok, true);
    assert.equal(schemaJson.contracts["scene-index/v1"].jsonSchema.type, "object");

    // 3e. `graph build --wiki <tmpConsumerDir>/my-wiki --out <tmpConsumerDir>/graph-dist`
    const graphOutDir = path.join(tmpConsumerDir, "graph-dist");
    const graphRaw = runInstalledOlw(
      installedBinJs,
      ["graph", "build", "--wiki", consumerWikiDir, "--out", graphOutDir, "--json"],
      tmpConsumerDir,
    );
    const graphJson = JSON.parse(graphRaw);
    assert.equal(graphJson.ok, true);
    assert.equal(fs.existsSync(path.join(graphOutDir, "index.html")), true);
    assert.equal(fs.existsSync(path.join(graphOutDir, "graph.json")), true);

    const assetsDir = path.join(graphOutDir, "assets");
    assert.equal(fs.existsSync(assetsDir), true);
    const assetFiles = fs.readdirSync(assetsDir);
    assert.equal(
      assetFiles.some((f) => f.endsWith(".js")),
      true,
      "Expected compiled JS bundle in graph-dist/assets",
    );
    assert.equal(
      assetFiles.some((f) => f.endsWith(".css")),
      true,
      "Expected compiled CSS bundle in graph-dist/assets",
    );

    const builtGraph = JSON.parse(fs.readFileSync(path.join(graphOutDir, "graph.json"), "utf8"));
    assert.equal(builtGraph.schema, "livex-graph/v1");

    console.log(
      "[pack:verify] [2/3] Standalone out-of-workspace npm install & CLI smoke suite (--version, init, validate --strict, schema, graph build) passed!",
    );
  } finally {
    fs.rmSync(tmpPackDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(tmpConsumerDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  assert.equal(fs.existsSync(tmpPackDir), false, "tmpPackDir must be completely removed");
  assert.equal(fs.existsSync(tmpConsumerDir), false, "tmpConsumerDir must be completely removed");
  console.log("[pack:verify] [3/3] Cleaned up temporary pack & consumer directories completely.");
}

main().catch((err) => {
  console.error("[pack:verify] FAILED:", err);
  process.exit(1);
});
