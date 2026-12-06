#!/usr/bin/env node
/**
 * End-to-end zero-mock verification smoke suite (`pnpm demo:verify`).
 * Exercises the built `olw` CLI binary against `examples/demo-wiki/`, real local Git
 * fixtures, static Graph UI bundle generation (both full & `--no-markdown`), 4D routing eval,
 * `olw init` starter completeness, and `olw gate` (including baseline-config tampering defense).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { setupMockRepos } from "../examples/demo-wiki/fixtures/setup-mock-repos.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const cliBin = path.join(repoRoot, "packages", "cli", "dist", "bin.js");
const demoWikiDir = path.join(repoRoot, "examples", "demo-wiki");

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

function runOlwJson(args) {
  const stdout = execFileSync(process.execPath, [cliBin, ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(stdout);
}

function runGit(cwd, args) {
  return execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Verify Bot",
      GIT_AUTHOR_EMAIL: "verify@example.com",
      GIT_COMMITTER_NAME: "Verify Bot",
      GIT_COMMITTER_EMAIL: "verify@example.com",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: NULL_DEVICE,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function assertPosixPath(value, label) {
  assert.equal(typeof value, "string", `Expected string for ${label}, received ${typeof value}`);
  assert.equal(
    value.includes("\\"),
    false,
    `Expected POSIX forward slashes in ${label}, received "${value}"`,
  );
}

function logStep(stepNum, message) {
  console.log(`[demo:verify] [${stepNum}/9] ${message}`);
}

async function main() {
  if (!fs.existsSync(cliBin)) {
    throw new Error(
      `CLI binary not found at ${cliBin}. Run "pnpm build" before running "pnpm demo:verify".`,
    );
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "olw-demo-verify-"));
  const tmpReposDir = path.join(tmpRoot, "repos");
  const tmpGraphDir = path.join(tmpRoot, "dist-graph");
  const tmpGraphNoMdDir = path.join(tmpRoot, "dist-graph-no-md");
  const tmpStarterDir = path.join(tmpRoot, "verify-starter");
  const tmpBareWikiDir = path.join(tmpRoot, "verify-bare-wiki");
  const tmpConsumerRepoDir = path.join(tmpRoot, "verify-consumer-app");

  try {
    // 1. Validate examples/demo-wiki strictly + check structural invariants
    const valRes = runOlwJson(["validate", "--wiki", demoWikiDir, "--strict", "--json"]);
    assert.equal(valRes.valid, true, "demo-wiki strict validation must pass");
    assert.equal(valRes.errorCount, 0, "demo-wiki must have 0 validation errors");
    assert.equal(valRes.warningCount, 0, "demo-wiki must have 0 validation warnings");
    assert.ok(
      valRes.checkedFiles >= valRes.domainCount + valRes.sceneCount + valRes.infrastructureCount,
      "checkedFiles must be >= domainCount + sceneCount + infrastructureCount",
    );
    assert.equal(valRes.domainCount, 3, "demo-wiki must have 3 domains");
    assert.equal(valRes.sceneCount, 4, "demo-wiki must have 4 scenes");
    assert.equal(valRes.infrastructureCount, 2, "demo-wiki must have 2 infrastructure entries");
    logStep(1, `olw validate --strict passed (${valRes.checkedFiles} files, 0 errors, 0 warnings)`);

    // 2. Progressive discovery (all domains + query "签到" + v0.2.0 designator/figure discovery) + catalog consistency invariants
    const discAll = runOlwJson(["discover", "--wiki", demoWikiDir, "--json"]);
    assert.equal(discAll.mode, "domains");
    assert.equal(discAll.count, discAll.domains.length, "discover count must match domains.length");
    assert.equal(discAll.count, valRes.domainCount, "discover domain count must match validate");
    for (const domain of discAll.domains) {
      assertPosixPath(domain.relativePath, `domain(${domain.domainId}).relativePath`);
    }

    const discQuery = runOlwJson(["discover", "--wiki", demoWikiDir, "--query", "签到", "--json"]);
    const matchedDomainIds = discQuery.domains.map((d) => d.domainId);
    const matchedSceneIds = (discQuery.scenes ?? []).map((s) => s.id);
    assert.ok(
      matchedDomainIds.includes("demo-growth"),
      `Expected query "签到" to match domain demo-growth, got ${JSON.stringify(matchedDomainIds)}`,
    );
    assert.ok(
      matchedSceneIds.includes("demo-growth/daily-check-in"),
      `Expected query "签到" to match scene demo-growth/daily-check-in, got ${JSON.stringify(matchedSceneIds)}`,
    );
    for (const scene of discQuery.scenes ?? []) {
      assertPosixPath(scene.id, `scene(${scene.id}).id`);
      assertPosixPath(scene.relativePath, `scene(${scene.id}).relativePath`);
    }

    const discFigureQuery = runOlwJson([
      "discover",
      "--wiki",
      demoWikiDir,
      "--query",
      "QRA 2025 retention figure",
      "--json",
    ]);
    const retentionHit = (discFigureQuery.scenes ?? []).find(
      (s) => s.id === "demo-growth/retention-cost-audit",
    );
    assert.ok(
      retentionHit,
      "Expected query 'QRA 2025 retention figure' to match demo-growth/retention-cost-audit",
    );
    assert.ok(
      (retentionHit.sources ?? []).includes("retention-reports"),
      "Expected matched scene to include corpus source 'retention-reports'",
    );
    assert.ok(
      (retentionHit.matchedAnchors ?? []).some((a) => a.handle === "FIG-1"),
      "Expected matchedAnchors to include handle FIG-1",
    );
    logStep(
      2,
      `olw discover verified (domains=${discAll.count}, query "签到" & "QRA 2025 retention figure" -> matchedAnchors FIG-1)`,
    );

    // 3. Dependency relations + acyclicity & non-self-dependency invariants
    const relRes = runOlwJson([
      "relations",
      "demo-growth/daily-check-in",
      "--wiki",
      demoWikiDir,
      "--direction",
      "both",
      "--json",
    ]);
    assert.equal(relRes.exists, true);
    assert.equal(relRes.target, "demo-growth/daily-check-in");
    const depIds = relRes.dependencies.map((d) => d.id);
    const revIds = relRes.dependents.map((d) => d.id);
    assert.equal(depIds.includes(relRes.target), false, "No scene may list itself in dependencies");
    assert.equal(revIds.includes(relRes.target), false, "No scene may list itself in dependents");
    assert.ok(depIds.includes("business-infrastructure/demo-config-sdk"));
    assert.ok(depIds.includes("business-infrastructure/experiment-ab-sdk"));
    assert.ok(revIds.includes("demo-growth/points-mall-exchange"));
    assert.ok(revIds.includes("live-interaction/red-packet-rain"));
    assert.equal(relRes.cycles.length, 0);
    assert.equal(relRes.danglingTargets.length, 0);
    for (const edge of relRes.edges) {
      assertPosixPath(edge.from, "relations.edge.from");
      assertPosixPath(edge.to, "relations.edge.to");
    }
    logStep(
      3,
      `olw relations verified (${depIds.length} upstream deps, ${revIds.length} downstream dependents)`,
    );

    // 4. Generate real Git fixtures, verify live code anchors, and assert diff-impact invariants
    setupMockRepos(tmpReposDir);

    const anchorValRes = runOlwJson([
      "validate",
      "--wiki",
      demoWikiDir,
      "--strict",
      "--check-anchors",
      "--repos-dir",
      tmpReposDir,
      "--json",
    ]);
    assert.equal(anchorValRes.valid, true, "--check-anchors validation must pass");
    assert.equal(anchorValRes.errorCount, 0);
    assert.equal(anchorValRes.warningCount, 0);

    const diffRes = runOlwJson([
      "diff-impact",
      "--wiki",
      demoWikiDir,
      "--repos-dir",
      tmpReposDir,
      "--json",
    ]);
    assert.equal(diffRes.hasUnreachableSources, false);
    assert.equal(diffRes.summary.totalReposChecked, diffRes.repoStatuses.length);
    assert.equal(
      diffRes.summary.unreachableRepoCount,
      diffRes.repoStatuses.filter((r) => !r.reachable).length,
    );
    assert.equal(
      diffRes.summary.directImpactedCount,
      diffRes.impactedScenes.filter((s) => s.impactType === "direct").length,
    );
    assert.equal(
      diffRes.summary.dependentImpactedCount,
      diffRes.impactedScenes.filter((s) => s.impactType === "dependent").length,
    );
    assert.equal(diffRes.summary.brokenAnchorCount, diffRes.brokenAnchors.length);
    assert.equal(diffRes.brokenAnchors.length, 0);
    assert.equal(diffRes.summary.directImpactedCount, 1);
    assert.equal(diffRes.summary.dependentImpactedCount, 3);

    const appServerRepo = diffRes.repoStatuses.find((r) => r.repo === "demo-team/demo-app-server");
    assert.ok(appServerRepo, "Expected demo-team/demo-app-server in repoStatuses");
    assert.equal(appServerRepo.reachable, true);
    assert.equal(appServerRepo.upToDate, false);
    assert.ok(appServerRepo.changedFiles.includes("src/checkin/CheckinService.ts"));
    for (const changedFile of appServerRepo.changedFiles) {
      assertPosixPath(changedFile, "repoStatus.changedFile");
    }

    const directCheckin = diffRes.impactedScenes.find(
      (s) => s.sceneId === "demo-growth/daily-check-in",
    );
    assert.ok(directCheckin, "Expected demo-growth/daily-check-in in impactedScenes");
    assert.equal(directCheckin.impactType, "direct");
    assert.ok(
      directCheckin.matchedFiles.includes(
        "demo-team/demo-app-server:src/checkin/CheckinService.ts",
      ),
    );

    const depMall = diffRes.impactedScenes.find(
      (s) => s.sceneId === "demo-growth/points-mall-exchange",
    );
    const depAudit = diffRes.impactedScenes.find(
      (s) => s.sceneId === "demo-growth/retention-cost-audit",
    );
    const depRain = diffRes.impactedScenes.find(
      (s) => s.sceneId === "live-interaction/red-packet-rain",
    );
    assert.equal(depMall?.impactType, "dependent");
    assert.equal(depAudit?.impactType, "dependent");
    assert.equal(depRain?.impactType, "dependent");
    logStep(
      4,
      `olw validate --check-anchors & olw diff-impact verified (1 direct + 3 dependent scenes from real Git SHA diff + sha256 corpus source)`,
    );

    // 5. Build static Graph UI bundle + graph.json (verified freshness + `--no-markdown` invariants)
    const graphBuildRes = runOlwJson([
      "graph",
      "build",
      "--wiki",
      demoWikiDir,
      "--repos-dir",
      tmpReposDir,
      "--out",
      tmpGraphDir,
      "--json",
    ]);
    assert.equal(graphBuildRes.ok, true);
    assert.equal(
      graphBuildRes.staleCount,
      diffRes.summary.directImpactedCount + diffRes.summary.dependentImpactedCount,
      "Graph staleCount must equal direct + dependent impacted scene count",
    );

    const indexHtmlPath = path.join(tmpGraphDir, "index.html");
    assert.equal(fs.existsSync(indexHtmlPath), true, "Graph bundle must include index.html");
    const indexHtml = fs.readFileSync(indexHtmlPath, "utf8");
    assert.ok(indexHtml.includes('<div id="root">'), "index.html must mount #root");

    const assetsDir = path.join(tmpGraphDir, "assets");
    assert.equal(fs.existsSync(assetsDir), true, "Graph bundle must include assets/");
    const assetFiles = fs.readdirSync(assetsDir);
    assert.ok(
      assetFiles.some((f) => f.endsWith(".js")),
      "Graph bundle must include compiled JS asset",
    );
    assert.ok(
      assetFiles.some((f) => f.endsWith(".css")),
      "Graph bundle must include compiled CSS asset",
    );

    const graphData = JSON.parse(fs.readFileSync(path.join(tmpGraphDir, "graph.json"), "utf8"));
    assert.equal(graphData.schema, "livex-graph/v1");
    // Structural graph invariants
    assert.equal(graphData.stats.totalNodes, graphData.nodes.length);
    assert.equal(graphData.stats.totalEdges, graphData.edges.length);
    assert.equal(
      graphData.stats.totalNodes,
      graphData.stats.domainCount +
        graphData.stats.sceneCount +
        graphData.stats.infrastructureCount,
    );
    assert.equal(
      graphData.stats.dependencyEdgeCount,
      graphData.edges.filter((e) => e.type === "depends_on").length,
    );
    assert.equal(graphData.stats.totalNodes, 9);
    assert.equal(graphData.stats.dependencyEdgeCount, 8);

    const nodeIdSet = new Set(graphData.nodes.map((n) => n.id));
    assert.equal(nodeIdSet.size, graphData.nodes.length, "All graph node IDs must be unique");
    for (const edge of graphData.edges) {
      assert.ok(nodeIdSet.has(edge.source), `Edge source "${edge.source}" must exist in nodes`);
      assert.ok(nodeIdSet.has(edge.target), `Edge target "${edge.target}" must exist in nodes`);
    }

    const impactedIdSet = new Set(diffRes.impactedScenes.map((s) => s.sceneId));
    for (const node of graphData.nodes) {
      assertPosixPath(node.id, `graph.node(${node.id}).id`);
      assertPosixPath(node.path, `graph.node(${node.id}).path`);
      assert.equal(
        typeof node.markdown === "string" && node.markdown.length > 0,
        true,
        `Default graph build must inline markdown on node ${node.id}`,
      );
      for (const detailPath of node.detailPaths ?? []) {
        assertPosixPath(detailPath, `graph.node(${node.id}).detailPaths`);
      }
      if (node.type === "scene" || node.type === "infrastructure") {
        if (impactedIdSet.has(node.id)) {
          assert.equal(node.stale, true, `Impacted node ${node.id} must have stale=true`);
          assert.equal(
            node.freshnessStatus,
            "stale",
            `Impacted node ${node.id} must have freshnessStatus="stale"`,
          );
          assert.ok((node.staleReason ?? "").length > 0);
        } else {
          assert.equal(node.stale, false, `Clean verified node ${node.id} must have stale=false`);
          assert.equal(
            node.freshnessStatus,
            "fresh",
            `Clean repo-verified node ${node.id} must have freshnessStatus="fresh"`,
          );
        }
      }
    }

    const configSdkNode = graphData.nodes.find(
      (n) => n.id === "business-infrastructure/demo-config-sdk",
    );
    assert.ok(
      configSdkNode?.detailPaths?.includes(
        "domains/business-infrastructure/demo-config-sdk/initBiz.md",
      ),
    );

    // Verify `--no-markdown` compact build omits inline markdown and marks unverified snapshot honestly
    const noMdBuildRes = runOlwJson([
      "graph",
      "build",
      "--wiki",
      demoWikiDir,
      "--no-markdown",
      "--out",
      tmpGraphNoMdDir,
      "--json",
    ]);
    assert.equal(noMdBuildRes.ok, true);
    const noMdGraph = JSON.parse(fs.readFileSync(path.join(tmpGraphNoMdDir, "graph.json"), "utf8"));
    assert.equal(noMdGraph.stats.totalNodes, noMdGraph.nodes.length);
    assert.equal(noMdGraph.stats.totalEdges, noMdGraph.edges.length);
    for (const node of noMdGraph.nodes) {
      assert.equal(
        node.markdown,
        undefined,
        `--no-markdown graph build must omit markdown on node ${node.id}`,
      );
      if (node.type === "scene" || node.type === "infrastructure") {
        assert.equal(
          node.freshnessStatus,
          "unverified",
          `Static snapshot without --repos-dir must set freshnessStatus="unverified" on ${node.id}`,
        );
      }
    }
    logStep(
      5,
      `olw graph build verified (livex-graph/v1 invariants, stale vs fresh vs unverified, --no-markdown compact bundle)`,
    );

    // 6. Run 4D Routing Evaluation (wiki-relative paths + telemetry log analysis)
    const evalRes = runOlwJson([
      "eval",
      "route",
      "--wiki",
      demoWikiDir,
      "--dataset",
      "eval/routing-dataset.json",
      "--predictions",
      "eval/routing-predictions.json",
      "--json",
    ]);
    assert.equal(
      evalRes.taskCount,
      evalRes.coveredTaskCount + evalRes.uncoveredTaskCount + (evalRes.unscopedTaskCount ?? 0),
      "taskCount must equal covered + uncovered + unscoped counts",
    );
    assert.equal(evalRes.taskCount, 8);
    assert.equal(evalRes.coveredTaskCount, 5);
    assert.equal(evalRes.uncoveredTaskCount, 3);
    assert.equal(evalRes.groups.fully_covered.allExpectedScenesHitRate, 1);
    assert.equal(evalRes.escalationCalibration?.evaluatedItems, 8);
    assert.equal(evalRes.escalationCalibration?.accuracy, 1);
    assert.equal(evalRes.escalationCalibration?.falseFastPathCount, 0);
    for (const dim of ["domain", "scene", "repo", "chain"]) {
      const allDim = evalRes.groups.all.dimensions[dim];
      const covDim = evalRes.groups.fully_covered.dimensions[dim];
      const uncovDim = evalRes.groups.partially_uncovered.dimensions[dim];
      assert.ok(allDim.f1 >= 0 && allDim.f1 <= 1);
      assert.equal(allDim.normalizedF1, 1);
      assert.equal(covDim.f1, 1);
      assert.ok(
        covDim.normalizedF1 > uncovDim.normalizedF1,
        `Expected fully_covered normalizedF1 (${covDim.normalizedF1}) > partially_uncovered (${uncovDim.normalizedF1}) on ${dim}`,
      );
    }

    const logsRes = runOlwJson([
      "eval",
      "logs",
      "--wiki",
      demoWikiDir,
      "--file",
      "eval/consumption-logs.json",
      "--json",
    ]);
    assert.equal(logsRes.totalTasks, 4);
    assert.ok(logsRes.relevanceRate > 0);
    logStep(
      6,
      `olw eval route & logs verified (scene F1: covered=${evalRes.groups.fully_covered.dimensions.scene.f1.toFixed(2)}, normF1=${evalRes.groups.fully_covered.dimensions.scene.normalizedF1.toFixed(2)} vs uncovered normF1=${evalRes.groups.partially_uncovered.dimensions.scene.normalizedF1.toFixed(2)})`,
    );

    // 7. Scaffold starter repo via `olw init` (all 4 skills & 3 workflows), validate, and test `olw gate` + config-tampering defense
    const initRes = runOlwJson(["init", tmpStarterDir, "--name", "verify-starter", "--json"]);
    assert.equal(initRes.ok, true);
    assert.equal(initRes.wikiName, "verify-starter");
    assert.equal(initRes.source, "template");
    for (const relFile of initRes.createdFiles) {
      assertPosixPath(relFile, "init.createdFiles");
    }
    for (const expectedSkill of [
      ".agents/skills/wiki-consume/SKILL.md",
      ".agents/skills/wiki-bootstrap/SKILL.md",
      ".agents/skills/wiki-incremental-update/SKILL.md",
      ".agents/skills/wiki-full-review/SKILL.md",
    ]) {
      assert.ok(
        initRes.createdFiles.includes(expectedSkill),
        `olw init must generate skill ${expectedSkill}`,
      );
    }
    for (const expectedWorkflow of [
      ".github/workflows/wiki-ci.yml",
      ".github/workflows/wiki-daily-sync.yml",
      ".github/workflows/wiki-weekly-review.yml",
    ]) {
      assert.ok(
        initRes.createdFiles.includes(expectedWorkflow),
        `olw init must generate workflow ${expectedWorkflow}`,
      );
    }
    assert.ok(initRes.createdFiles.includes("MAINTENANCE.md"));
    assert.ok(initRes.createdFiles.includes("CODEOWNERS"));
    const starterCodeowners = fs.readFileSync(path.join(tmpStarterDir, "CODEOWNERS"), "utf8");
    assert.ok(
      starterCodeowners.includes("/domains/*/*/index.md"),
      "Starter CODEOWNERS must protect scene-level index.md files",
    );

    const starterValRes = runOlwJson(["validate", "--wiki", tmpStarterDir, "--strict", "--json"]);
    assert.equal(starterValRes.valid, true);
    assert.equal(starterValRes.errorCount, 0);
    assert.equal(starterValRes.warningCount, 0);

    // Initialize real Git repo in tmpStarterDir and test empty-diff, clean `auto_merge`, and config-tampering defense
    runGit(tmpStarterDir, ["init", "-b", "main"]);
    runGit(tmpStarterDir, ["config", "user.name", "Verify Bot"]);
    runGit(tmpStarterDir, ["config", "user.email", "verify@example.com"]);
    runGit(tmpStarterDir, ["add", "-A"]);
    runGit(tmpStarterDir, ["commit", "-m", "chore: initial starter wiki"]);

    // 7a. Empty diff (HEAD..HEAD) -> auto_merge
    const emptyGateRes = runOlwJson([
      "gate",
      "--wiki",
      tmpStarterDir,
      "--base",
      "HEAD",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    assert.equal(
      emptyGateRes.decision,
      "auto_merge",
      `Expected empty diff to return auto_merge, got ${emptyGateRes.decision}`,
    );

    // 7b. Clean scene-index/v1 update (confidence >= 0.9, 0 pending) -> auto_merge
    const starterScenePath = path.join(
      tmpStarterDir,
      "domains",
      "core-business",
      "getting-started",
      "index.md",
    );
    const starterSceneRaw = fs.readFileSync(starterScenePath, "utf8");
    const updatedStarterScene = starterSceneRaw.replace(
      "## 2. Change History\n",
      "## 2. Change History\n\n- 2026-01-20: Verified automated tier-1 governance gate.\n",
    );
    assert.notEqual(
      updatedStarterScene,
      starterSceneRaw,
      "Expected starter scene content update to modify Getting Started index.md",
    );
    fs.writeFileSync(starterScenePath, updatedStarterScene, "utf8");
    runGit(tmpStarterDir, ["add", "-A"]);
    runGit(tmpStarterDir, ["commit", "-m", "docs(core-business): update getting-started history"]);

    const gateRes = runOlwJson([
      "gate",
      "--wiki",
      tmpStarterDir,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    assert.equal(
      gateRes.decision,
      "auto_merge",
      `Expected auto_merge decision, got ${gateRes.decision}: ${JSON.stringify(gateRes.reasons)}`,
    );
    assert.equal(gateRes.changedFiles.length, 1);
    assert.equal(gateRes.changedFiles[0].path, "domains/core-business/getting-started/index.md");
    assertPosixPath(gateRes.changedFiles[0].path, "gate.changedFiles[0].path");

    // 7c. Baseline-config tampering attempt: lower autoMergeMinConfidence to 0.0 AND submit low-confidence scene
    const configPath = path.join(tmpStarterDir, "wiki.config.yaml");
    const configRaw = fs.readFileSync(configPath, "utf8");
    const tamperedConfig = configRaw.replace(
      "autoMergeMinConfidence: 0.9",
      "autoMergeMinConfidence: 0.0",
    );
    assert.notEqual(tamperedConfig, configRaw, "Expected wiki.config.yaml threshold replacement");
    fs.writeFileSync(configPath, tamperedConfig, "utf8");

    const lowConfScene = updatedStarterScene
      .replace(/^confidence:\s*.*$/m, "confidence: 0.5")
      .replace(/^(\s*architecture:\s*).*$/m, "$10.5");
    assert.notEqual(lowConfScene, updatedStarterScene, "Expected scene confidence downgrade");
    fs.writeFileSync(starterScenePath, lowConfScene, "utf8");
    runGit(tmpStarterDir, ["add", "-A"]);
    runGit(tmpStarterDir, ["commit", "-m", "test: attempt config threshold bypass"]);

    const tamperGateRes = runOlwJson([
      "gate",
      "--wiki",
      tmpStarterDir,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    assert.equal(
      tamperGateRes.decision,
      "maintainer_review",
      `Baseline-config tampering attempt must return maintainer_review (never auto_merge), got ${tamperGateRes.decision}`,
    );
    logStep(
      7,
      `olw init (4 skills, 3 workflows) + olw validate --strict + olw gate verified (auto_merge + baseline-config tampering defense -> "${tamperGateRes.decision}")`,
    );

    // 8. Real-world authoring & repo-linking workflow:
    //    olw init --bare --repo -> olw domain new -> olw scene new --repo -> olw validate --strict
    //    -> olw schema scene-index/v1 --json -> olw link <mockCodeRepo> --wiki <dir>
    const mockAppRepoDir = path.join(tmpReposDir, "demo-app-server");
    const mockCommonRepoDir = path.join(tmpReposDir, "demo-common-libs");
    runGit(mockAppRepoDir, [
      "remote",
      "add",
      "origin",
      "https://example.com/demo-team/demo-app-server.git",
    ]);
    runGit(mockCommonRepoDir, [
      "remote",
      "add",
      "origin",
      "https://example.com/demo-team/demo-common-libs.git",
    ]);
    const expectedAppHead = runGit(mockAppRepoDir, ["rev-parse", "HEAD"]);
    const expectedCommonHead = runGit(mockCommonRepoDir, ["rev-parse", "HEAD"]);

    const bareInitRes = runOlwJson([
      "init",
      tmpBareWikiDir,
      "--bare",
      "--name",
      "verify-bare-wiki",
      "--repo",
      mockCommonRepoDir,
      "--repo",
      mockAppRepoDir,
      "--json",
    ]);
    assert.equal(bareInitRes.ok, true);
    assert.equal(bareInitRes.bare, true);
    assert.equal(
      bareInitRes.createdFiles.some((f) => f.startsWith("domains/")),
      false,
      "olw init --bare must not scaffold demo domain files",
    );
    assert.equal(bareInitRes.repositories.length, 2);
    assert.equal(bareInitRes.repositories[0].repo, "demo-team/demo-common-libs");
    assertPosixPath(bareInitRes.repositories[0].localPath, "bareInit.repositories[0].localPath");

    const bareInfraDomainRes = runOlwJson([
      "domain",
      "new",
      "business-infrastructure",
      "--title",
      "Business Infrastructure",
      "--infra",
      "--maintainers",
      "@infra-team",
      "--wiki",
      tmpBareWikiDir,
      "--json",
    ]);
    assert.equal(bareInfraDomainRes.ok, true);
    assert.equal(bareInfraDomainRes.isInfrastructureDomain, true);

    const bareBizDomainRes = runOlwJson([
      "domain",
      "new",
      "growth-engine",
      "--title",
      "用户增长引擎",
      "--aliases",
      "growth,增长",
      "--maintainers",
      "@growth-team",
      "--wiki",
      tmpBareWikiDir,
      "--json",
    ]);
    assert.equal(bareBizDomainRes.ok, true);
    assert.equal(bareBizDomainRes.isInfrastructureDomain, false);

    const bareInfraSceneRes = runOlwJson([
      "scene",
      "new",
      "business-infrastructure/config-sdk",
      "--title",
      "Shared Config SDK",
      "--repo",
      mockCommonRepoDir,
      "--wiki",
      tmpBareWikiDir,
      "--json",
    ]);
    assert.equal(bareInfraSceneRes.ok, true);
    assert.equal(bareInfraSceneRes.schema, "infrastructure-index/v1");
    assert.equal(bareInfraSceneRes.repositories[0].commitId, expectedCommonHead);

    // Commit bare wiki baseline so we can verify `olw gate` on BOTH default 0.85 draft (`maintainer_review`) AND `--verified` (`auto_merge`)
    runGit(tmpBareWikiDir, ["init", "-b", "main"]);
    runGit(tmpBareWikiDir, ["add", "-A"]);
    runGit(tmpBareWikiDir, ["commit", "-m", "chore: initialize bare wiki domains and infra"]);

    // 8a. Default `olw scene new` draft (confidence 0.85 + active pending item) -> `maintainer_review`
    const bareBizSceneRes = runOlwJson([
      "scene",
      "new",
      "growth-engine/daily-checkin",
      "--title",
      "每日签到奖励",
      "--aliases",
      "签到,check-in",
      "--depends-on",
      "business-infrastructure/config-sdk",
      "--repo",
      mockAppRepoDir,
      "--wiki",
      tmpBareWikiDir,
      "--json",
    ]);
    assert.equal(bareBizSceneRes.ok, true);
    assert.equal(bareBizSceneRes.schema, "scene-index/v1");
    assert.equal(bareBizSceneRes.confidence, 0.85);
    assert.equal(bareBizSceneRes.hasPendingConfirmations, true);
    assert.equal(bareBizSceneRes.repositories[0].repo, "demo-team/demo-app-server");
    assert.equal(bareBizSceneRes.repositories[0].commitId, expectedAppHead);

    runGit(tmpBareWikiDir, ["add", "-A"]);
    runGit(tmpBareWikiDir, ["commit", "-m", "docs(growth-engine): scaffold draft daily-checkin"]);

    const bareDraftGateRes = runOlwJson([
      "gate",
      "--wiki",
      tmpBareWikiDir,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    assert.equal(
      bareDraftGateRes.decision,
      "maintainer_review",
      `Default 0.85 scene draft must route to maintainer_review, got ${bareDraftGateRes.decision}`,
    );
    assert.equal(bareDraftGateRes.changedFiles.length, 1);

    // 8b. Live-verified scene (`--verified` / `--confidence 0.95`, 0 pending items) -> `auto_merge`
    const verifiedBizSceneRes = runOlwJson([
      "scene",
      "new",
      "growth-engine/daily-checkin",
      "--title",
      "每日签到奖励",
      "--aliases",
      "签到,check-in",
      "--depends-on",
      "business-infrastructure/config-sdk",
      "--repo",
      mockAppRepoDir,
      "--verified",
      "--confidence",
      "0.95",
      "--force",
      "--wiki",
      tmpBareWikiDir,
      "--json",
    ]);
    assert.equal(verifiedBizSceneRes.ok, true);
    assert.equal(verifiedBizSceneRes.confidence, 0.95);
    assert.equal(verifiedBizSceneRes.hasPendingConfirmations, false);

    runGit(tmpBareWikiDir, ["add", "-A"]);
    runGit(tmpBareWikiDir, ["commit", "-m", "docs(growth-engine): verify daily-checkin scene"]);

    const bareVerifiedGateRes = runOlwJson([
      "gate",
      "--wiki",
      tmpBareWikiDir,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    assert.equal(
      bareVerifiedGateRes.decision,
      "auto_merge",
      `Verified 0.95 scene with 0 pending confirmations must qualify for auto_merge, got ${bareVerifiedGateRes.decision}: ${JSON.stringify(bareVerifiedGateRes.reasons)}`,
    );
    assert.equal(bareVerifiedGateRes.changedFiles.length, 1);

    // 8c. `olw repos list` enumerates declared repositories cleanly
    const reposListRes = runOlwJson(["repos", "list", "--wiki", tmpBareWikiDir, "--json"]);
    assert.equal(reposListRes.ok, true);
    assert.equal(reposListRes.repositories.length, 2);

    const bareValRes = runOlwJson(["validate", "--wiki", tmpBareWikiDir, "--strict", "--json"]);
    assert.equal(bareValRes.valid, true, "Scaffolded bare wiki must pass strict validation");
    assert.equal(bareValRes.errorCount, 0, "Scaffolded bare wiki must have 0 errors");
    assert.equal(bareValRes.warningCount, 0, "Scaffolded bare wiki must have 0 warnings");
    assert.equal(bareValRes.domainCount, 2);
    assert.equal(bareValRes.sceneCount, 1);
    assert.equal(bareValRes.infrastructureCount, 1);

    const schemaSceneRes = runOlwJson(["schema", "scene-index/v1", "--json"]);
    assert.equal(schemaSceneRes.ok, true);
    assert.deepEqual(schemaSceneRes.selected, ["scene-index/v1"]);
    const sceneSchemaContract = schemaSceneRes.contracts["scene-index/v1"];
    assert.ok(sceneSchemaContract, "olw schema scene-index/v1 --json must return contract entry");
    assert.ok(
      sceneSchemaContract.example.includes("### Chain 1:"),
      "scene-index/v1 canonical example must demonstrate ### Chain subheadings",
    );
    assert.equal(sceneSchemaContract.jsonSchema.type, "object");

    fs.mkdirSync(tmpConsumerRepoDir, { recursive: true });
    const preExistingAgents = "# Consumer App AGENTS.md\n\nKeep app-specific instructions.\n";
    fs.writeFileSync(path.join(tmpConsumerRepoDir, "AGENTS.md"), preExistingAgents, "utf8");

    const linkRes = runOlwJson([
      "link",
      tmpConsumerRepoDir,
      "--wiki",
      tmpBareWikiDir,
      "--repos-dir",
      tmpReposDir,
      "--json",
    ]);
    assert.equal(linkRes.ok, true);
    assertPosixPath(linkRes.wikiDir, "link.wikiDir");
    assert.equal(linkRes.linkedRepositories.length, 2);
    for (const linkedRepo of linkRes.linkedRepositories) {
      assert.equal(linkedRepo.existsOnDisk, true);
      assertPosixPath(
        linkedRepo.localPath,
        `link.linkedRepositories(${linkedRepo.repo}).localPath`,
      );
    }

    const linkedSkillPath = path.join(
      tmpConsumerRepoDir,
      ".agents",
      "skills",
      "wiki-consume",
      "SKILL.md",
    );
    const linkedCodexPath = path.join(tmpConsumerRepoDir, ".codex", "config.toml");
    const linkedMcpPath = path.join(tmpConsumerRepoDir, ".mcp.json");
    const linkedAgyPluginPath = path.join(
      tmpConsumerRepoDir,
      ".agents",
      "plugins",
      "open-livex-wiki",
      "plugin.json",
    );
    const linkedAgyMcpPath = path.join(
      tmpConsumerRepoDir,
      ".agents",
      "plugins",
      "open-livex-wiki",
      "mcp_config.json",
    );
    const linkedAgentsPath = path.join(tmpConsumerRepoDir, "AGENTS.md");

    assert.equal(
      fs.existsSync(linkedSkillPath),
      true,
      "olw link must install wiki-consume SKILL.md",
    );
    assert.equal(fs.existsSync(linkedCodexPath), true, "olw link must write .codex/config.toml");
    assert.equal(fs.existsSync(linkedMcpPath), true, "olw link must write .mcp.json");
    assert.equal(
      fs.existsSync(linkedAgyPluginPath),
      true,
      "olw link must write .agents/plugins/open-livex-wiki/plugin.json",
    );
    assert.equal(
      fs.existsSync(linkedAgyMcpPath),
      true,
      "olw link must write .agents/plugins/open-livex-wiki/mcp_config.json",
    );
    assert.equal(fs.existsSync(linkedAgentsPath), true, "olw link must update AGENTS.md");

    const linkedCodexRaw = fs.readFileSync(linkedCodexPath, "utf8");
    assert.ok(linkedCodexRaw.includes("[mcp_servers.open-livex-wiki]"));
    assert.ok(linkedCodexRaw.includes("OLW_WIKI_DIR"));
    assert.ok(linkedCodexRaw.includes("OLW_REPOS_DIR"));

    const linkedMcpParsed = JSON.parse(fs.readFileSync(linkedMcpPath, "utf8"));
    assert.ok(linkedMcpParsed.mcpServers["open-livex-wiki"]);

    const linkedAgyPluginParsed = JSON.parse(fs.readFileSync(linkedAgyPluginPath, "utf8"));
    assert.equal(linkedAgyPluginParsed.name, "open-livex-wiki");
    const linkedAgyMcpParsed = JSON.parse(fs.readFileSync(linkedAgyMcpPath, "utf8"));
    assert.ok(linkedAgyMcpParsed.mcpServers["open-livex-wiki"]);

    const linkedAgentsRaw = fs.readFileSync(linkedAgentsPath, "utf8");
    assert.ok(
      linkedAgentsRaw.startsWith(preExistingAgents),
      "olw link must preserve pre-existing AGENTS.md header content",
    );
    assert.ok(linkedAgentsRaw.includes("<!-- open-livex-wiki:start -->"));
    assert.ok(linkedAgentsRaw.includes("<!-- open-livex-wiki:end -->"));
    assert.ok(linkedAgentsRaw.includes("Query Wiki BEFORE Grepping Code"));

    logStep(
      8,
      "olw init --bare --repo -> domain/scene new -> validate --strict (0 warnings) -> schema -> link verified",
    );

    // 9. v0.2.0 Route Coverage Gate (`olw coverage`) & Document Corpus Ingestion (`olw ingest-docs`)
    const covFastRes = runOlwJson([
      "coverage",
      "QRA 2025 retention figure",
      "--wiki",
      demoWikiDir,
      "--json",
    ]);
    assert.equal(covFastRes.ok, true);
    assert.equal(
      covFastRes.decision,
      "fast_path",
      `Expected fast_path on covered QRA 2025 figure query, got ${covFastRes.decision}: ${JSON.stringify(covFastRes.reasons)}`,
    );
    assert.ok(
      covFastRes.matchedScenes.some((s) => s.id === "demo-growth/retention-cost-audit"),
      "Expected demo-growth/retention-cost-audit in coverage matchedScenes",
    );
    assert.ok(
      covFastRes.evidenceHandles.some(
        (h) =>
          h.handle === "FIG-1" &&
          h.assetId === "img_qra_2025_fig1" &&
          typeof h.scopeNote === "string" &&
          h.scopeNote.length > 0,
      ),
      "Expected FIG-1 evidence handle with assetId img_qra_2025_fig1 and scopeNote",
    );

    const covEscalateRes = runOlwJson([
      "coverage",
      "QRA-2099 missing report chart",
      "--wiki",
      demoWikiDir,
      "--json",
    ]);
    assert.equal(covEscalateRes.ok, true);
    assert.equal(
      covEscalateRes.decision,
      "escalate_to_agent",
      `Expected escalate_to_agent on uncovered QRA-2099 query, got ${covEscalateRes.decision}`,
    );
    assert.ok(
      covEscalateRes.missingTargets.length > 0,
      "Expected missingTargets to be non-empty for uncovered QRA-2099 query",
    );

    const ingestCorpusDir = path.join(tmpBareWikiDir, "corpus");
    fs.mkdirSync(path.join(ingestCorpusDir, "reports"), { recursive: true });
    fs.writeFileSync(
      path.join(ingestCorpusDir, "reports", "QRA-2026_Checkin-Funnel.md"),
      [
        "# QRA-2026 Check-in Funnel Review",
        "",
        "## Section 1: Cohort Retention",
        "Reviews D7 retention across check-in tiers.",
      ].join("\n"),
      "utf8",
    );
    const ingestManifestPath = path.join(tmpRoot, "ingest-manifest.json");
    fs.writeFileSync(
      ingestManifestPath,
      JSON.stringify(
        {
          source: "funnel-reports",
          localPath: path.posix.join(
            ...path.relative(path.dirname(ingestManifestPath), ingestCorpusDir).split(path.sep),
          ),
          documents: [
            {
              file: "reports/QRA-2026_Checkin-Funnel.md",
              sceneId: "checkin-funnel-2026",
              title: "QRA-2026: Check-in Funnel Review",
              summary: "Summarizes QRA-2026 check-in funnel retention and chart evidence.",
              aliases: ["Funnel Review 2026"],
              pageCount: 6,
              sections: [
                {
                  title: "Cohort Retention",
                  pageRange: [1, 4],
                  summary: "Analyzes D7 cohort retention by streak length.",
                  figures: [
                    {
                      handle: "FIG-1",
                      assetId: "img_qra_2026_funnel",
                      sectionTitle: "Cohort Retention",
                      pageRange: [2, 2],
                      scopeNote: "Covers verified users only; excludes guest sessions.",
                    },
                  ],
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    const ingestRes = runOlwJson([
      "ingest-docs",
      ingestManifestPath,
      "--wiki",
      tmpBareWikiDir,
      "--domain",
      "audit-reports",
      "--maintainers",
      "@growth-team",
      "--json",
    ]);
    assert.equal(ingestRes.ok, true);
    assert.equal(ingestRes.mode, "manifest");
    assert.equal(ingestRes.source, "funnel-reports");
    assert.equal(ingestRes.sourceRegistered, true);
    assert.equal(ingestRes.domainCreated, true);
    assert.equal(ingestRes.scenes.length, 1);
    assert.match(ingestRes.scenes[0].sha256 ?? "", /^[0-9a-f]{64}$/);
    assert.ok(ingestRes.scenes[0].aliases.includes("QRA-2026"));

    const postIngestValRes = runOlwJson([
      "validate",
      "--wiki",
      tmpBareWikiDir,
      "--strict",
      "--check-anchors",
      "--repos-dir",
      tmpReposDir,
      "--json",
    ]);
    assert.equal(postIngestValRes.valid, true, "Post-ingest strict anchor validation must pass");
    assert.equal(postIngestValRes.errorCount, 0);
    assert.equal(postIngestValRes.warningCount, 0);
    logStep(
      9,
      "olw coverage (fast_path FIG-1 + escalate_to_agent) & olw ingest-docs -> validate --strict --check-anchors verified",
    );

    console.log("\n[demo:verify] ALL 9 E2E VERIFICATION SUITES & INVARIANTS PASSED CLEANLY.");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error("[demo:verify] FAILED:", err);
  process.exit(1);
});
