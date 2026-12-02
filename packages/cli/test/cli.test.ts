import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseSafeYaml, WikiConfigSchema } from "@open-livex-wiki/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertTargetWithinRoot,
  buildBuiltinStarterFiles,
  buildGraphBundle,
  type CliIo,
  extractRepoSlug,
  formatDailySyncIssueReport,
  GRAPH_SESSION_COOKIE_NAME,
  isLoopbackHost,
  listDeclaredWikiRepositories,
  loadStarterBundleFiles,
  parseTomlKeySegments,
  runCli,
  sanitizeRemoteUrl,
  serializeWikiConfigYaml,
  startGraphServer,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

async function terminateChild(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    proc.once("close", () => resolve());
    proc.stdin?.end();
    proc.kill();
  });
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "commit.gpgsign=false", ...args], { cwd });
  return stdout.trim();
}

async function invokeCli(args: string[]): Promise<{
  exitCode: number;
  stdout: string;
  stderr: string;
}> {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  };
  const exitCode = await runCli(args, { io, from: "user" });
  return { exitCode, stdout, stderr };
}

describe("open-livex-wiki CLI (olw)", () => {
  let tmpRoot: string;
  let wikiDir: string;
  let reposDir: string;
  let serviceRepoDir: string;
  let initialServiceSha: string;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "olw-cli-test-"));
    wikiDir = path.join(tmpRoot, "my-wiki");
    reposDir = path.join(tmpRoot, "repos");
    serviceRepoDir = path.join(reposDir, "core-service");

    // Set up a real local target Git repo for diff-impact & graph stale detection
    await fs.mkdir(path.join(serviceRepoDir, "src", "onboarding"), { recursive: true });
    await git(serviceRepoDir, ["init"]);
    await git(serviceRepoDir, ["config", "user.email", "test@example.com"]);
    await git(serviceRepoDir, ["config", "user.name", "Test Bot"]);
    await fs.writeFile(
      path.join(serviceRepoDir, "src", "onboarding", "OnboardingController.ts"),
      "export function getOnboardingStatus() { return { completed: false }; }\n",
      "utf8",
    );
    await git(serviceRepoDir, ["add", "."]);
    await git(serviceRepoDir, ["commit", "-m", "feat: initial onboarding controller"]);
    initialServiceSha = await git(serviceRepoDir, ["rev-parse", "HEAD"]);
  });

  afterAll(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("scaffolds a valid starter wiki with `olw init` and passes `olw validate --strict`", async () => {
    const initRes = await invokeCli(["init", wikiDir, "--name", "cli-test-wiki", "--json"]);
    expect(initRes.exitCode).toBe(0);

    const initJson = JSON.parse(initRes.stdout) as {
      ok: boolean;
      wikiName: string;
      createdFiles: string[];
    };
    expect(initJson.ok).toBe(true);
    expect(initJson.wikiName).toBe("cli-test-wiki");
    expect(initJson.createdFiles).toContain("wiki.config.yaml");
    expect(initJson.createdFiles).toContain("AGENTS.md");
    expect(initJson.createdFiles).toContain("MAINTENANCE.md");
    expect(initJson.createdFiles).toContain(".agents/skills/wiki-consume/SKILL.md");
    expect(initJson.createdFiles).toContain(".agents/skills/wiki-bootstrap/SKILL.md");
    expect(initJson.createdFiles).toContain(".agents/skills/wiki-incremental-update/SKILL.md");
    expect(initJson.createdFiles).toContain(".agents/skills/wiki-full-review/SKILL.md");
    expect(initJson.createdFiles).toContain(".github/workflows/wiki-ci.yml");
    expect(initJson.createdFiles).toContain(".github/workflows/wiki-daily-sync.yml");
    expect(initJson.createdFiles).toContain(".github/workflows/wiki-weekly-review.yml");

    // Verify packaged dist/templates/wiki-starter exists after build for standalone npm pack
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const packagedTemplateDir = path.resolve(currentDir, "../dist/templates/wiki-starter");
    const packagedConfigStat = await fs.stat(path.join(packagedTemplateDir, "wiki.config.yaml"));
    expect(packagedConfigStat.isFile()).toBe(true);
    for (const skill of [
      "wiki-consume",
      "wiki-bootstrap",
      "wiki-incremental-update",
      "wiki-full-review",
    ]) {
      const skillStat = await fs.stat(
        path.join(packagedTemplateDir, ".agents", "skills", skill, "SKILL.md"),
      );
      expect(skillStat.isFile()).toBe(true);
    }

    // Verify pure-code builtin fallback also ships all 4 skills, MAINTENANCE.md, and all 3 workflows
    const builtinFiles = buildBuiltinStarterFiles("fallback-wiki");
    expect(Object.keys(builtinFiles)).toEqual(
      expect.arrayContaining([
        "wiki.config.yaml",
        "AGENTS.md",
        "MAINTENANCE.md",
        "CODEOWNERS",
        ".agents/skills/wiki-consume/SKILL.md",
        ".agents/skills/wiki-bootstrap/SKILL.md",
        ".agents/skills/wiki-incremental-update/SKILL.md",
        ".agents/skills/wiki-full-review/SKILL.md",
        ".github/workflows/wiki-ci.yml",
        ".github/workflows/wiki-daily-sync.yml",
        ".github/workflows/wiki-weekly-review.yml",
      ]),
    );

    // Re-running init without --force must fail cleanly
    const dupRes = await invokeCli(["init", wikiDir, "--json"]);
    expect(dupRes.exitCode).toBe(1);

    // Validate freshly scaffolded wiki strictly
    const valRes = await invokeCli(["validate", "--wiki", wikiDir, "--strict", "--json"]);
    expect(valRes.exitCode).toBe(0);
    const valJson = JSON.parse(valRes.stdout) as {
      valid: boolean;
      errorCount: number;
      warningCount: number;
      domainCount: number;
      sceneCount: number;
      infrastructureCount: number;
    };
    expect(valJson.valid).toBe(true);
    expect(valJson.errorCount).toBe(0);
    expect(valJson.warningCount).toBe(0);
    expect(valJson.domainCount).toBeGreaterThanOrEqual(2);
    expect(valJson.sceneCount).toBeGreaterThanOrEqual(1);
    expect(valJson.infrastructureCount).toBeGreaterThanOrEqual(1);
  });

  it("supports `olw discover` (domain & scene levels) and `olw relations`", async () => {
    const domRes = await invokeCli(["discover", "--wiki", wikiDir, "--json"]);
    expect(domRes.exitCode).toBe(0);
    const domJson = JSON.parse(domRes.stdout) as {
      mode: string;
      domains: Array<{ domainId: string }>;
    };
    expect(domJson.mode).toBe("domains");
    expect(domJson.domains.map((d) => d.domainId)).toContain("core-business");
    expect(domJson.domains.map((d) => d.domainId)).toContain("business-infrastructure");

    const queryRes = await invokeCli([
      "discover",
      "--query",
      "onboarding",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(queryRes.exitCode).toBe(0);
    const queryJson = JSON.parse(queryRes.stdout) as {
      mode: string;
      domains: Array<{ domainId: string }>;
      scenes: Array<{ id: string }>;
    };
    expect(queryJson.domains.map((d) => d.domainId)).toContain("core-business");
    expect(queryJson.scenes.map((s) => s.id)).toContain("core-business/getting-started");

    const sceneRes = await invokeCli([
      "discover",
      "--domain",
      "core-business",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(sceneRes.exitCode).toBe(0);
    const sceneJson = JSON.parse(sceneRes.stdout) as {
      mode: string;
      scenes: Array<{ id: string }>;
    };
    expect(sceneJson.mode).toBe("scenes");
    expect(sceneJson.scenes.map((s) => s.id)).toContain("core-business/getting-started");

    const relRes = await invokeCli([
      "relations",
      "core-business/getting-started",
      "--direction",
      "both",
      "--depth",
      "1",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(relRes.exitCode).toBe(0);
    const relJson = JSON.parse(relRes.stdout) as {
      exists: boolean;
      dependencies: Array<{ id: string }>;
    };
    expect(relJson.exists).toBe(true);
    expect(relJson.dependencies.map((d) => d.id)).toContain(
      "business-infrastructure/shared-config",
    );

    // Missing scene returns exit code 1
    const missingRel = await invokeCli([
      "relations",
      "core-business/does-not-exist",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(missingRel.exitCode).toBe(1);
  });

  it("evaluates tiered governance decisions with `olw gate` (auto_merge, maintainer_review, blocked)", async () => {
    // Initialize wikiDir as a real Git repository
    await git(wikiDir, ["init"]);
    await git(wikiDir, ["config", "user.email", "test@example.com"]);
    await git(wikiDir, ["config", "user.name", "Test Bot"]);

    // Pin getting-started to our real core-service initial commit so diff-impact works too
    const scenePath = path.join(wikiDir, "domains", "core-business", "getting-started", "index.md");
    const originalScene = await fs.readFile(scenePath, "utf8");
    const pinnedScene = originalScene.replace(
      /commitId:\s*["']?[0-9a-f]+["']?/i,
      `commitId: "${initialServiceSha}"`,
    );
    await fs.writeFile(scenePath, pinnedScene, "utf8");
    await git(wikiDir, ["add", "."]);
    await git(wikiDir, ["commit", "-m", "chore: initial wiki"]);

    // Commit 2: clean scene-index/v1 update (conf >= 0.9, zero pending) -> auto_merge
    await fs.writeFile(
      scenePath,
      pinnedScene.replace(
        "Initial starter scene scaffolded via `olw init`",
        "Updated onboarding status chain documentation",
      ),
      "utf8",
    );
    await git(wikiDir, ["add", "."]);
    await git(wikiDir, ["commit", "-m", "docs: update getting-started scene"]);

    const autoMergeRes = await invokeCli([
      "gate",
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(autoMergeRes.exitCode).toBe(0);
    expect((JSON.parse(autoMergeRes.stdout) as { decision: string }).decision).toBe("auto_merge");

    // Commit 3: infrastructure-index/v1 edit -> maintainer_review (exit code 0)
    const infraPath = path.join(
      wikiDir,
      "domains",
      "business-infrastructure",
      "shared-config",
      "index.md",
    );
    const infraText = await fs.readFile(infraPath, "utf8");
    await fs.writeFile(infraPath, `${infraText}\n- Added fallback constraint note.\n`, "utf8");
    await git(wikiDir, ["add", "."]);
    await git(wikiDir, ["commit", "-m", "docs: update shared-config infra"]);

    const reviewRes = await invokeCli([
      "gate",
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(reviewRes.exitCode).toBe(0);
    expect((JSON.parse(reviewRes.stdout) as { decision: string }).decision).toBe(
      "maintainer_review",
    );

    // Commit 4: dangling dependency -> blocked (exit code 1)
    const brokenScene = pinnedScene.replace(
      "business-infrastructure/shared-config",
      "business-infrastructure/missing-target",
    );
    await fs.writeFile(scenePath, brokenScene, "utf8");
    await git(wikiDir, ["add", "."]);
    await git(wikiDir, ["commit", "-m", "docs: introduce dangling dep"]);

    const blockedRes = await invokeCli([
      "gate",
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(blockedRes.exitCode).toBe(1);
    expect((JSON.parse(blockedRes.stdout) as { decision: string }).decision).toBe("blocked");

    // Restore clean scene for subsequent tests
    await fs.writeFile(scenePath, pinnedScene, "utf8");
    await git(wikiDir, ["add", "."]);
    await git(wikiDir, ["commit", "-m", "fix: restore valid scene"]);
  });

  it("detects live source commits with `olw diff-impact`, builds static graph, and serves live `/graph.json`", async () => {
    // Advance core-service repo by 1 commit under watched path src/onboarding
    await fs.writeFile(
      path.join(serviceRepoDir, "src", "onboarding", "OnboardingController.ts"),
      "export function getOnboardingStatus() { return { completed: true }; }\n",
      "utf8",
    );
    await git(serviceRepoDir, ["add", "."]);
    await git(serviceRepoDir, ["commit", "-m", "feat: update onboarding controller"]);

    // 1. olw diff-impact
    const diffRes = await invokeCli([
      "diff-impact",
      "--repos-dir",
      reposDir,
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(diffRes.exitCode).toBe(0);
    const diffJson = JSON.parse(diffRes.stdout) as {
      hasUnreachableSources: boolean;
      impactedScenes: Array<{ sceneId: string; impactType: string; matchedFiles: string[] }>;
    };
    const directImpact = diffJson.impactedScenes.find(
      (s) => s.sceneId === "core-business/getting-started",
    );
    expect(directImpact).toBeDefined();
    expect(directImpact?.impactType).toBe("direct");
    expect(directImpact?.matchedFiles).toContain(
      "example/core-service:src/onboarding/OnboardingController.ts",
    );

    // 2. olw graph build
    const outDir = path.join(tmpRoot, "dist-graph");
    const buildRes = await invokeCli([
      "graph",
      "build",
      "--out",
      outDir,
      "--repos-dir",
      reposDir,
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(buildRes.exitCode).toBe(0);
    const buildJson = JSON.parse(buildRes.stdout) as {
      ok: boolean;
      staleCount: number;
      stats: { totalNodes: number; totalEdges: number };
    };
    expect(buildJson.ok).toBe(true);
    expect(buildJson.staleCount).toBe(1);
    expect(buildJson.stats.totalNodes).toBeGreaterThanOrEqual(4);

    const indexHtml = await fs.readFile(path.join(outDir, "index.html"), "utf8");
    expect(indexHtml).toContain('<div id="root">');

    const builtGraph = JSON.parse(await fs.readFile(path.join(outDir, "graph.json"), "utf8")) as {
      schema: string;
      nodes: Array<{ id: string; stale?: boolean }>;
    };
    expect(builtGraph.schema).toBe("livex-graph/v1");
    expect(builtGraph.nodes.find((n) => n.id === "core-business/getting-started")?.stale).toBe(
      true,
    );

    // 3. startGraphServer live HTTP verification
    const handle = await startGraphServer({
      wikiDir,
      port: 0,
      host: "127.0.0.1",
      reposDir,
    });
    try {
      const htmlResp = await fetch(`${handle.url}/`);
      expect(htmlResp.status).toBe(200);
      expect(htmlResp.headers.get("content-type")).toContain("text/html");
      const htmlBody = await htmlResp.text();
      expect(htmlBody).toContain('<div id="root">');
      expect(htmlBody).toContain('rel="icon"');

      const faviconResp = await fetch(`${handle.url}/favicon.ico`);
      expect(faviconResp.status).toBe(204);

      const graphResp = await fetch(`${handle.url}/graph.json`);
      expect(graphResp.status).toBe(200);
      expect(graphResp.headers.get("content-type")).toContain("application/json");
      const liveGraph = (await graphResp.json()) as {
        schema: string;
        wikiName: string;
        nodes: Array<{ id: string; stale?: boolean }>;
      };
      expect(liveGraph.schema).toBe("livex-graph/v1");
      expect(liveGraph.wikiName).toBe("cli-test-wiki");
      expect(liveGraph.nodes.find((n) => n.id === "core-business/getting-started")?.stale).toBe(
        true,
      );

      const missingAssetResp = await fetch(`${handle.url}/does-not-exist.js`);
      expect(missingAssetResp.status).toBe(404);
    } finally {
      await handle.close();
    }

    // 4. --no-markdown graph build + lazy /api/nodes/:encodedId/markdown endpoint + strict UI asset check
    const compactOutDir = path.join(tmpRoot, "dist-graph-no-md");
    const compactBuildRes = await invokeCli([
      "graph",
      "build",
      "--out",
      compactOutDir,
      "--no-markdown",
      "--wiki",
      wikiDir,
      "--json",
    ]);
    expect(compactBuildRes.exitCode).toBe(0);
    const compactGraph = JSON.parse(
      await fs.readFile(path.join(compactOutDir, "graph.json"), "utf8"),
    ) as {
      nodes: Array<{ id: string; markdown?: string }>;
    };
    expect(compactGraph.nodes.length).toBeGreaterThanOrEqual(4);
    for (const node of compactGraph.nodes) {
      expect(node.markdown).toBeUndefined();
    }

    const lazyServer = await startGraphServer({
      wikiDir,
      port: 0,
      host: "127.0.0.1",
      includeMarkdown: false,
    });
    try {
      const compactLiveResp = await fetch(`${lazyServer.url}/graph.json`);
      expect(compactLiveResp.status).toBe(200);
      const compactLive = (await compactLiveResp.json()) as {
        nodes: Array<{ id: string; markdown?: string }>;
      };
      for (const node of compactLive.nodes) {
        expect(node.markdown).toBeUndefined();
      }

      // Encoded scene ID lazy markdown fetch
      const sceneMdResp = await fetch(
        `${lazyServer.url}/api/nodes/${encodeURIComponent("core-business/getting-started")}/markdown`,
      );
      expect(sceneMdResp.status).toBe(200);
      const sceneMdJson = (await sceneMdResp.json()) as { id: string; markdown: string };
      expect(sceneMdJson.id).toBe("core-business/getting-started");
      expect(sceneMdJson.markdown).toContain("OnboardingController.ts#getOnboardingStatus");

      // Domain ID lazy markdown fetch
      const domainMdResp = await fetch(`${lazyServer.url}/api/nodes/core-business/markdown`);
      expect(domainMdResp.status).toBe(200);
      const domainMdJson = (await domainMdResp.json()) as { id: string; markdown: string };
      expect(domainMdJson.id).toBe("core-business");
      expect(domainMdJson.markdown).toContain("Domain Identity & Boundaries");

      // Unknown node returns 404
      const missingMdResp = await fetch(
        `${lazyServer.url}/api/nodes/${encodeURIComponent("core-business/does-not-exist")}/markdown`,
      );
      expect(missingMdResp.status).toBe(404);
    } finally {
      await lazyServer.close();
    }

    // Strict UI asset validation: directory without index.html must fail instead of returning ok: true
    const incompleteUiDir = path.join(tmpRoot, "empty-ui-dist");
    const failedBuildOutDir = path.join(tmpRoot, "failed-dist-graph");
    await fs.mkdir(incompleteUiDir, { recursive: true });
    await expect(
      buildGraphBundle({
        wikiDir,
        outDir: failedBuildOutDir,
        uiDistDir: incompleteUiDir,
      }),
    ).rejects.toThrow(/index\.html/i);
  });

  it("renders polished human-readable output across core commands", async () => {
    const discoverHuman = await invokeCli(["discover", "--wiki", wikiDir]);
    expect(discoverHuman.exitCode).toBe(0);
    expect(discoverHuman.stdout).toContain("core-business");

    const validateHuman = await invokeCli(["validate", "--wiki", wikiDir, "--strict"]);
    expect(validateHuman.exitCode).toBe(0);
    expect(validateHuman.stdout).toContain("PASS");

    const relationsHuman = await invokeCli([
      "relations",
      "core-business/getting-started",
      "--wiki",
      wikiDir,
    ]);
    expect(relationsHuman.exitCode).toBe(0);
    expect(relationsHuman.stdout).toContain("business-infrastructure/shared-config");
  });

  it("evaluates 4D routing F1 and consumption logs via `olw eval route` and `olw eval logs`", async () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const demoWikiDir = path.resolve(currentDir, "../../../examples/demo-wiki");
    const datasetPath = path.join(demoWikiDir, "eval", "routing-dataset.json");
    const predictionsPath = path.join(demoWikiDir, "eval", "routing-predictions.json");
    const logsPath = path.join(demoWikiDir, "eval", "consumption-logs.json");

    const routeRes = await invokeCli([
      "eval",
      "route",
      "--wiki",
      demoWikiDir,
      "--dataset",
      datasetPath,
      "--predictions",
      predictionsPath,
      "--json",
    ]);
    expect(routeRes.exitCode).toBe(0);
    const routeJson = JSON.parse(routeRes.stdout) as {
      taskCount: number;
      coveredTaskCount: number;
      uncoveredTaskCount: number;
      groups: {
        fully_covered: { dimensions: { scene: { f1: number; normalizedF1: number } } };
        partially_uncovered: { dimensions: { scene: { f1: number; normalizedF1: number } } };
      };
    };
    expect(routeJson.taskCount).toBe(8);
    expect(routeJson.coveredTaskCount).toBe(5);
    expect(routeJson.uncoveredTaskCount).toBe(3);
    expect(routeJson.groups.fully_covered.dimensions.scene.f1).toBe(1);
    expect(routeJson.groups.fully_covered.dimensions.scene.normalizedF1).toBeGreaterThan(
      routeJson.groups.partially_uncovered.dimensions.scene.normalizedF1,
    );

    const logsRes = await invokeCli(["eval", "logs", "--file", logsPath, "--json"]);
    expect(logsRes.exitCode).toBe(0);
    const logsJson = JSON.parse(logsRes.stdout) as {
      totalTasks: number;
      relevanceRate: number;
      adoptionRate: number;
    };
    expect(logsJson.totalTasks).toBe(4);
    expect(logsJson.relevanceRate).toBeGreaterThan(0);
    expect(logsJson.adoptionRate).toBeGreaterThan(0);

    // Also verify wiki-relative path resolution when dataset/predictions/file are relative to --wiki
    const relRouteRes = await invokeCli([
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
    expect(relRouteRes.exitCode).toBe(0);
    const relRouteJson = JSON.parse(relRouteRes.stdout) as { taskCount: number };
    expect(relRouteJson.taskCount).toBe(8);

    const relLogsRes = await invokeCli([
      "eval",
      "logs",
      "--wiki",
      demoWikiDir,
      "--file",
      "eval/consumption-logs.json",
      "--json",
    ]);
    expect(relLogsRes.exitCode).toBe(0);
    const relLogsJson = JSON.parse(relLogsRes.stdout) as { totalTasks: number };
    expect(relLogsJson.totalTasks).toBe(4);
  });

  it("launches the MCP server over stdio via `olw mcp --wiki <dir>`", async () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const binPath = path.resolve(currentDir, "../dist/bin.js");
    await fs.access(binPath);

    const child = spawn(process.execPath, [binPath, "mcp", "--wiki", wikiDir], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    try {
      const response = await new Promise<string>((resolve, reject) => {
        let buffer = "";
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for MCP initialize response. Buffer: ${buffer}`));
        }, 8000);

        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          buffer += chunk;
          const newlineIdx = buffer.indexOf("\n");
          if (newlineIdx !== -1) {
            clearTimeout(timer);
            resolve(buffer.slice(0, newlineIdx));
          }
        });
        child.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });

        const initReq = JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "cli-test", version: "1.0.0" },
          },
        });
        child.stdin.write(`${initReq}\n`);
      });

      const parsed = JSON.parse(response) as {
        id: number;
        result?: { serverInfo?: { name?: string } };
      };
      expect(parsed.id).toBe(1);
      expect(parsed.result?.serverInfo?.name).toBe("open-livex-wiki");
    } finally {
      await terminateChild(child);
    }

    // Also verify OLW_WIKI_DIR environment variable fallback when --wiki is omitted
    const envChild = spawn(process.execPath, [binPath, "mcp"], {
      cwd: os.tmpdir(),
      env: { ...process.env, OLW_WIKI_DIR: wikiDir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    try {
      const toolResponse = await new Promise<string>((resolve, reject) => {
        let buffer = "";
        const timer = setTimeout(() => {
          reject(new Error(`Timed out waiting for MCP OLW_WIKI_DIR tool call. Buffer: ${buffer}`));
        }, 8000);

        envChild.stdout.setEncoding("utf8");
        envChild.stdout.on("data", (chunk: string) => {
          buffer += chunk;
          const lines = buffer.split("\n").filter((l) => l.trim().length > 0);
          for (const line of lines) {
            try {
              const msg = JSON.parse(line) as { id?: number };
              if (msg.id === 1) {
                envChild.stdin.write(
                  `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
                );
                envChild.stdin.write(
                  `${JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/call",
                    params: { name: "discover_domains", arguments: {} },
                  })}\n`,
                );
              } else if (msg.id === 2) {
                clearTimeout(timer);
                resolve(line);
                return;
              }
            } catch {
              // Wait for complete JSON line
            }
          }
        });
        envChild.once("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });

        envChild.stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "cli-env-test", version: "1.0.0" },
            },
          })}\n`,
        );
      });

      const parsedTool = JSON.parse(toolResponse) as {
        result?: { content?: Array<{ text?: string }> };
      };
      expect(parsedTool.result?.content?.[0]?.text).toContain("Wiki: cli-test-wiki");
    } finally {
      await terminateChild(envChild);
    }
  });

  it("[HIGH-4 & MEDIUM-4] blocks symlink/junction UI escape (403), guards non-loopback bind without --allow-remote, and supports --token", async () => {
    // 1. Loopback detection + non-loopback guard
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.0.1.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.25")).toBe(false);

    const remoteCliRes = await invokeCli([
      "graph",
      "serve",
      "--host",
      "0.0.0.0",
      "--wiki",
      wikiDir,
    ]);
    expect(remoteCliRes.exitCode).toBe(1);
    expect(remoteCliRes.stderr).toContain("--allow-remote");

    await expect(
      startGraphServer({
        wikiDir,
        port: 0,
        host: "0.0.0.0",
      }),
    ).rejects.toThrow(/--allow-remote/);

    // 2. Junction/symlink inside UI root pointing outside UI root must return 403 Forbidden
    const outsideDir = path.join(tmpRoot, "outside-ui-secret");
    await fs.mkdir(outsideDir, { recursive: true });
    await fs.writeFile(path.join(outsideDir, "secret.txt"), "TOP_SECRET_HOST_FILE_123", "utf8");

    const customUiRoot = path.join(tmpRoot, "custom-ui-dist");
    await fs.mkdir(customUiRoot, { recursive: true });
    await fs.writeFile(
      path.join(customUiRoot, "index.html"),
      '<!doctype html><html><body><div id="root"></div></body></html>',
      "utf8",
    );
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fs.symlink(outsideDir, path.join(customUiRoot, "escaped"), linkType);

    const secServer = await startGraphServer({
      wikiDir,
      port: 0,
      host: "127.0.0.1",
      uiDistDir: customUiRoot,
    });
    try {
      const escapeResp = await fetch(`${secServer.url}/escaped/secret.txt`);
      expect(escapeResp.status).toBe(403);
      const escapeBody = await escapeResp.text();
      expect(escapeBody).not.toContain("TOP_SECRET_HOST_FILE_123");
    } finally {
      await secServer.close();
    }

    // 3. Optional token authentication (`authToken` / `--token`)
    const tokenServer = await startGraphServer({
      wikiDir,
      port: 0,
      host: "127.0.0.1",
      uiDistDir: customUiRoot,
      authToken: "super-secret-graph-token",
    });
    try {
      const unauthResp = await fetch(`${tokenServer.url}/graph.json`);
      expect(unauthResp.status).toBe(401);

      const wrongTokenResp = await fetch(`${tokenServer.url}/graph.json`, {
        headers: { Authorization: "Bearer wrong-token" },
      });
      expect(wrongTokenResp.status).toBe(401);

      const authResp = await fetch(`${tokenServer.url}/graph.json`, {
        headers: { Authorization: "Bearer super-secret-graph-token" },
      });
      expect(authResp.status).toBe(200);
    } finally {
      await tokenServer.close();
    }
  });

  it("supports `olw init --bare --repo`, `olw domain new`, `olw scene new --repo`, and passes `olw validate --strict` with 0 warnings", async () => {
    const bareWikiDir = path.join(tmpRoot, "bare-authoring-wiki");
    const sdkRepoDir = path.join(reposDir, "shared-sdk");
    await fs.mkdir(path.join(sdkRepoDir, "src", "config"), { recursive: true });
    await git(sdkRepoDir, ["init", "-b", "main"]);
    await git(sdkRepoDir, ["config", "user.email", "test@example.com"]);
    await git(sdkRepoDir, ["config", "user.name", "Test Bot"]);
    await git(sdkRepoDir, ["remote", "add", "origin", "git@github.com:vector-org/shared-sdk.git"]);
    await fs.writeFile(
      path.join(sdkRepoDir, "src", "config", "ConfigClient.ts"),
      "export function getFlag() { return true; }\n",
      "utf8",
    );
    await git(sdkRepoDir, ["add", "."]);
    await git(sdkRepoDir, ["commit", "-m", "feat: initial shared sdk"]);
    const sdkHeadSha = await git(sdkRepoDir, ["rev-parse", "HEAD"]);
    const serviceHeadSha = await git(serviceRepoDir, ["rev-parse", "HEAD"]);

    // 1. olw init --bare --repo <sdkRepoDir>
    const bareInitRes = await invokeCli([
      "init",
      bareWikiDir,
      "--bare",
      "--name",
      "bare-test-wiki",
      "--repo",
      sdkRepoDir,
      "--json",
    ]);
    expect(bareInitRes.exitCode).toBe(0);
    const bareInitJson = JSON.parse(bareInitRes.stdout) as {
      ok: boolean;
      bare: boolean;
      repositories: Array<{ repo: string; gitUrl: string; branch: string; localPath: string }>;
      createdFiles: string[];
    };
    expect(bareInitJson.ok).toBe(true);
    expect(bareInitJson.bare).toBe(true);
    expect(bareInitJson.createdFiles.some((f) => f.startsWith("domains/"))).toBe(false);
    expect(bareInitJson.repositories).toHaveLength(1);
    expect(bareInitJson.repositories[0]?.repo).toBe("vector-org/shared-sdk");
    expect(bareInitJson.repositories[0]?.gitUrl).toBe("git@github.com:vector-org/shared-sdk.git");
    expect(bareInitJson.repositories[0]?.localPath).not.toContain("\\");

    const bareConfigText = await fs.readFile(path.join(bareWikiDir, "wiki.config.yaml"), "utf8");
    expect(bareConfigText).not.toContain("acme/");
    expect(bareConfigText).not.toContain("core-business");

    // 2. olw domain new (business CJK domain + infrastructure domain + custom --infra domain)
    const bizDomRes = await invokeCli([
      "domain",
      "new",
      "user-growth",
      "--title",
      "用户增长域",
      "--aliases",
      "growth,增长",
      "--maintainers",
      "@growth-team",
      "--wiki",
      bareWikiDir,
      "--json",
    ]);
    expect(bizDomRes.exitCode).toBe(0);
    const bizDomMd = await fs.readFile(
      path.join(bareWikiDir, "domains", "user-growth", "index.md"),
      "utf8",
    );
    expect(bizDomMd).toContain("## 域身份与边界");

    const infraDomRes = await invokeCli([
      "domain",
      "new",
      "platform-foundation",
      "--title",
      "Platform Foundation",
      "--infra",
      "--maintainers",
      "@infra-maintainers",
      "--wiki",
      bareWikiDir,
      "--json",
    ]);
    expect(infraDomRes.exitCode).toBe(0);
    const updatedCfgText = await fs.readFile(path.join(bareWikiDir, "wiki.config.yaml"), "utf8");
    expect(updatedCfgText).toContain("- platform-foundation");

    // 3. olw scene new inside infra domain auto-detects schema: infrastructure-index/v1!
    const infraSceneRes = await invokeCli([
      "scene",
      "new",
      "platform-foundation/config-sdk",
      "--title",
      "Shared Config SDK",
      "--repo",
      sdkRepoDir,
      "--wiki",
      bareWikiDir,
      "--json",
    ]);
    expect(infraSceneRes.exitCode).toBe(0);
    const infraSceneJson = JSON.parse(infraSceneRes.stdout) as {
      kind: string;
      schema: string;
      repositories: Array<{ repo: string; commitId: string }>;
    };
    expect(infraSceneJson.kind).toBe("infrastructure");
    expect(infraSceneJson.schema).toBe("infrastructure-index/v1");
    expect(infraSceneJson.repositories[0]?.commitId).toBe(sdkHeadSha);

    // 4. olw scene new inside business domain pins HEAD commitId, writes ### Chain 1, and upserts repo into wiki.config.yaml
    const bizSceneRes = await invokeCli([
      "scene",
      "new",
      "user-growth/daily-check-in",
      "--title",
      "每日签到",
      "--depends-on",
      "platform-foundation/config-sdk",
      "--repo",
      serviceRepoDir,
      "--paths",
      "src/onboarding/",
      "--wiki",
      bareWikiDir,
      "--json",
    ]);
    expect(bizSceneRes.exitCode).toBe(0);
    const bizSceneJson = JSON.parse(bizSceneRes.stdout) as {
      kind: string;
      schema: string;
      repositories: Array<{ repo: string; commitId: string; paths?: string[] }>;
    };
    expect(bizSceneJson.kind).toBe("scene");
    expect(bizSceneJson.schema).toBe("scene-index/v1");
    expect(bizSceneJson.repositories[0]?.commitId).toBe(serviceHeadSha);
    expect(bizSceneJson.repositories[0]?.paths).toEqual(["src/onboarding/"]);

    const bizSceneMd = await fs.readFile(
      path.join(bareWikiDir, "domains", "user-growth", "daily-check-in", "index.md"),
      "utf8",
    );
    expect(bizSceneMd).toContain("### Chain 1: Primary Entry");
    expect(bizSceneMd).toContain("# anchors:");

    // 5. Strict validation passes with 0 errors and 0 warnings!
    const strictValRes = await invokeCli(["validate", "--wiki", bareWikiDir, "--strict", "--json"]);
    expect(strictValRes.exitCode).toBe(0);
    const strictValJson = JSON.parse(strictValRes.stdout) as {
      valid: boolean;
      errorCount: number;
      warningCount: number;
      domainCount: number;
      sceneCount: number;
      infrastructureCount: number;
    };
    expect(strictValJson.valid).toBe(true);
    expect(strictValJson.errorCount).toBe(0);
    expect(strictValJson.warningCount).toBe(0);
    expect(strictValJson.domainCount).toBe(2);
    expect(strictValJson.sceneCount).toBe(1);
    expect(strictValJson.infrastructureCount).toBe(1);
  });

  it("displays canonical contracts & JSON Schemas via `olw schema` and links external repos idempotently via `olw link` + `OLW_REPOS_DIR`", async () => {
    // 1. olw schema (human + json + single contract + unknown error)
    const schemaHuman = await invokeCli(["schema", "scene-index/v1"]);
    expect(schemaHuman.exitCode).toBe(0);
    expect(schemaHuman.stdout).toContain("scene-index/v1");
    expect(schemaHuman.stdout).toContain("### Chain 1:");
    expect(schemaHuman.stdout).toContain("Exported JSON Schema:");

    const schemaJsonRes = await invokeCli(["schema", "--json"]);
    expect(schemaJsonRes.exitCode).toBe(0);
    const schemaJson = JSON.parse(schemaJsonRes.stdout) as {
      ok: boolean;
      selected: string[];
      contracts: Record<string, { example: string; jsonSchema: Record<string, unknown> }>;
    };
    expect(schemaJson.ok).toBe(true);
    expect(schemaJson.selected).toEqual([
      "wiki-config/v1",
      "domain-index/v1",
      "scene-index/v1",
      "infrastructure-index/v1",
    ]);
    expect(schemaJson.contracts["scene-index/v1"]?.jsonSchema).toHaveProperty("type", "object");

    const unknownSchema = await invokeCli(["schema", "not-a-schema", "--json"]);
    expect(unknownSchema.exitCode).toBe(1);

    // 2. olw link idempotency & non-destructive preservation of existing AGENTS.md / .codex/config.toml / .mcp.json
    const appRepoDir = path.join(tmpRoot, "qa-consumer-repo");
    await fs.mkdir(path.join(appRepoDir, ".codex"), { recursive: true });
    const existingAgentsHeader = "# QA Automation Repo\n\nKeep all Playwright rules intact.\n";
    await fs.writeFile(path.join(appRepoDir, "AGENTS.md"), existingAgentsHeader, "utf8");
    await fs.writeFile(
      path.join(appRepoDir, ".codex", "config.toml"),
      [
        'model = "gpt-5"',
        "",
        "[mcp_servers.other-server]",
        'command = "node"',
        'args = ["other.js"]',
        "",
        "[mcp_servers.open-livex-wiki]",
        'command = "stale"',
        "",
        "[mcp_servers.open-livex-wiki.env]",
        'OLW_WIKI_DIR = "stale"',
        "",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(appRepoDir, ".mcp.json"),
      JSON.stringify(
        {
          customTopKey: true,
          mcpServers: {
            "existing-tool": { command: "node", args: ["tool.js"] },
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const linkRes1 = await invokeCli([
      "link",
      appRepoDir,
      "--wiki",
      wikiDir,
      "--repos-dir",
      reposDir,
      "--json",
    ]);
    expect(linkRes1.exitCode).toBe(0);

    const agentsAfter1 = await fs.readFile(path.join(appRepoDir, "AGENTS.md"), "utf8");
    const codexAfter1 = await fs.readFile(path.join(appRepoDir, ".codex", "config.toml"), "utf8");
    const mcpAfter1 = await fs.readFile(path.join(appRepoDir, ".mcp.json"), "utf8");
    const skillAfter1 = await fs.readFile(
      path.join(appRepoDir, ".agents", "skills", "wiki-consume", "SKILL.md"),
      "utf8",
    );

    expect(skillAfter1).toContain("name: wiki-consume");
    expect(agentsAfter1.startsWith(existingAgentsHeader)).toBe(true);
    expect(agentsAfter1).toContain("<!-- open-livex-wiki:start -->");
    expect(agentsAfter1).toContain("<!-- open-livex-wiki:end -->");
    expect(agentsAfter1).toContain("Query Wiki BEFORE Grepping Code");

    expect(codexAfter1).toContain('model = "gpt-5"');
    expect(codexAfter1).toContain("[mcp_servers.other-server]");
    expect(codexAfter1).toContain("[mcp_servers.open-livex-wiki]");
    expect(codexAfter1).not.toContain('command = "stale"');
    expect(codexAfter1).not.toContain("[mcp_servers.open-livex-wiki.env]");
    expect(codexAfter1).toContain("startup_timeout_sec = 60");
    expect(codexAfter1).toContain("OLW_REPOS_DIR =");
    if (process.platform === "win32") {
      expect(codexAfter1).toContain('command = "cmd"');
    }

    const parsedMcp = JSON.parse(mcpAfter1) as {
      customTopKey: boolean;
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    expect(parsedMcp.customTopKey).toBe(true);
    expect(parsedMcp.mcpServers["existing-tool"]).toBeDefined();
    expect(parsedMcp.mcpServers["open-livex-wiki"]?.env.OLW_REPOS_DIR).toBeTruthy();

    // Run `olw link` a second time -> 100% byte-for-byte idempotent!
    const linkRes2 = await invokeCli([
      "link",
      appRepoDir,
      "--wiki",
      wikiDir,
      "--repos-dir",
      reposDir,
      "--json",
    ]);
    expect(linkRes2.exitCode).toBe(0);
    expect(await fs.readFile(path.join(appRepoDir, "AGENTS.md"), "utf8")).toBe(agentsAfter1);
    expect(await fs.readFile(path.join(appRepoDir, ".codex", "config.toml"), "utf8")).toBe(
      codexAfter1,
    );
    expect(await fs.readFile(path.join(appRepoDir, ".mcp.json"), "utf8")).toBe(mcpAfter1);

    // Verify `olw link --local` writes `node <posixBinJs> mcp --wiki ...` instead of `npx`
    const localLinkedRepoDir = path.join(tmpRoot, "qa-local-linked-repo");
    const localLinkRes = await invokeCli([
      "link",
      localLinkedRepoDir,
      "--wiki",
      wikiDir,
      "--repos-dir",
      reposDir,
      "--local",
      "--json",
    ]);
    expect(localLinkRes.exitCode).toBe(0);
    const localCodexToml = await fs.readFile(
      path.join(localLinkedRepoDir, ".codex", "config.toml"),
      "utf8",
    );
    expect(localCodexToml).toContain('command = "node"');
    expect(localCodexToml).toContain("dist/bin.js");
    const localMcpJson = JSON.parse(
      await fs.readFile(path.join(localLinkedRepoDir, ".mcp.json"), "utf8"),
    ) as {
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(localMcpJson.mcpServers["open-livex-wiki"]?.command).toBe("node");
    expect(localMcpJson.mcpServers["open-livex-wiki"]?.args[0]).toContain("dist/bin.js");

    // Verify `olw init` inside an existing `.git` repository excludes `.git/*` from `createdFiles`
    const gitFirstWikiDir = path.join(tmpRoot, "git-first-wiki");
    await fs.mkdir(gitFirstWikiDir, { recursive: true });
    await git(gitFirstWikiDir, ["init", "-b", "main"]);
    const gitFirstInitRes = await invokeCli(["init", gitFirstWikiDir, "--bare", "--json"]);
    expect(gitFirstInitRes.exitCode).toBe(0);
    const gitFirstInitJson = JSON.parse(gitFirstInitRes.stdout) as { createdFiles: string[] };
    expect(gitFirstInitJson.createdFiles.some((f) => f.startsWith(".git/"))).toBe(false);

    // Verify zero-flag `olw discover` and `olw diff-impact` auto-detect linked `.mcp.json` when run inside a linked app/QA repo
    const origCwd = process.cwd();
    process.chdir(localLinkedRepoDir);
    try {
      const autoDiscRes = await invokeCli(["discover", "--json"]);
      expect(autoDiscRes.exitCode).toBe(0);
      const autoDiscJson = JSON.parse(autoDiscRes.stdout) as { wikiName: string; count: number };
      expect(autoDiscJson.wikiName).toBe("cli-test-wiki");
      expect(autoDiscJson.count).toBeGreaterThanOrEqual(2);

      const autoDiffRes = await invokeCli(["diff-impact", "--json"]);
      expect(autoDiffRes.exitCode).toBe(0);
      const autoDiffJson = JSON.parse(autoDiffRes.stdout) as {
        impactedScenes: Array<{ sceneId: string; impactType: string }>;
      };
      expect(
        autoDiffJson.impactedScenes.find((s) => s.sceneId === "core-business/getting-started")
          ?.impactType,
      ).toBe("direct");
    } finally {
      process.chdir(origCwd);
    }

    // 3. OLW_REPOS_DIR env var fallback when --repos-dir is omitted
    const prevEnv = process.env.OLW_REPOS_DIR;
    process.env.OLW_REPOS_DIR = reposDir;
    try {
      const envDiffRes = await invokeCli(["diff-impact", "--wiki", wikiDir, "--json"]);
      expect(envDiffRes.exitCode).toBe(0);
      const envDiffJson = JSON.parse(envDiffRes.stdout) as {
        impactedScenes: Array<{ sceneId: string; impactType: string }>;
      };
      expect(
        envDiffJson.impactedScenes.find((s) => s.sceneId === "core-business/getting-started")
          ?.impactType,
      ).toBe("direct");
    } finally {
      if (prevEnv === undefined) {
        delete process.env.OLW_REPOS_DIR;
      } else {
        process.env.OLW_REPOS_DIR = prevEnv;
      }
    }
  });

  it("[Audit-01] strips embedded Git remote credentials everywhere and preserves full namespace slugs", async () => {
    expect(sanitizeRemoteUrl("https://bot:ghp_SECRET_TOKEN_99@github.com/org/repo.git")).toBe(
      "https://github.com/org/repo.git",
    );
    expect(sanitizeRemoteUrl("https://ghp_USER_ONLY_SECRET@github.com/org/sub/repo.git")).toBe(
      "https://github.com/org/sub/repo.git",
    );
    expect(
      sanitizeRemoteUrl("ssh://deploy:ssh_secret@gitlab.example.com:2222/group/subgroup/svc.git"),
    ).toBe("ssh://gitlab.example.com:2222/group/subgroup/svc.git");
    expect(
      sanitizeRemoteUrl("deploy:scp_secret_123@gitlab.example.com:group/subgroup/svc.git"),
    ).toBe("deploy@gitlab.example.com:group/subgroup/svc.git");
    expect(sanitizeRemoteUrl("git@github.com:vector-org/shared-sdk.git")).toBe(
      "git@github.com:vector-org/shared-sdk.git",
    );

    expect(
      extractRepoSlug("https://user:secret@gitlab.example.com/group/subgroup/payment-svc.git"),
    ).toBe("group/subgroup/payment-svc");
    expect(extractRepoSlug("deploy:secret@gitlab.example.com:org/team/sub/repo.git")).toBe(
      "org/team/sub/repo",
    );

    // End-to-end repo probe with secret token in `remote.origin.url`
    const credRepoDir = path.join(tmpRoot, "cred-origin-repo");
    const secretToken = "ghp_SUPER_SECRET_LEAK_CANARY_778899";
    await fs.mkdir(path.join(credRepoDir, "src"), { recursive: true });
    await git(credRepoDir, ["init", "-b", "main"]);
    await git(credRepoDir, ["config", "user.email", "test@example.com"]);
    await git(credRepoDir, ["config", "user.name", "Test Bot"]);
    await git(credRepoDir, [
      "remote",
      "add",
      "origin",
      `https://ci-bot:${secretToken}@gitlab.example.com/acme-corp/payments/checkout-svc.git`,
    ]);
    await fs.writeFile(path.join(credRepoDir, "src", "index.ts"), "export const v = 1;\n", "utf8");
    await git(credRepoDir, ["add", "."]);
    await git(credRepoDir, ["commit", "-m", "feat: init"]);

    const credWikiDir = path.join(tmpRoot, "cred-safe-wiki");
    const initJsonRes = await invokeCli([
      "init",
      credWikiDir,
      "--bare",
      "--repo",
      credRepoDir,
      "--json",
    ]);
    expect(initJsonRes.exitCode).toBe(0);
    expect(initJsonRes.stdout).not.toContain(secretToken);
    expect(initJsonRes.stdout).not.toContain("ci-bot");

    const parsedInit = JSON.parse(initJsonRes.stdout) as {
      repositories: Array<{ repo: string; gitUrl: string }>;
    };
    expect(parsedInit.repositories[0]?.repo).toBe("acme-corp/payments/checkout-svc");
    expect(parsedInit.repositories[0]?.gitUrl).toBe(
      "https://gitlab.example.com/acme-corp/payments/checkout-svc.git",
    );

    await invokeCli(["domain", "new", "payments", "--title", "Payments", "--wiki", credWikiDir]);
    const sceneHumanRes = await invokeCli([
      "scene",
      "new",
      "payments/checkout",
      "--title",
      "Checkout Flow",
      "--repo",
      credRepoDir,
      "--wiki",
      credWikiDir,
    ]);
    expect(sceneHumanRes.exitCode).toBe(0);
    expect(sceneHumanRes.stdout).not.toContain(secretToken);
    expect(sceneHumanRes.stdout).toContain(
      "https://gitlab.example.com/acme-corp/payments/checkout-svc.git",
    );

    const cfgOnDisk = await fs.readFile(path.join(credWikiDir, "wiki.config.yaml"), "utf8");
    const sceneOnDisk = await fs.readFile(
      path.join(credWikiDir, "domains", "payments", "checkout", "index.md"),
      "utf8",
    );
    expect(cfgOnDisk).not.toContain(secretToken);
    expect(sceneOnDisk).not.toContain(secretToken);
    expect(sceneOnDisk).toContain("repo: acme-corp/payments/checkout-svc");
  });

  it("[Audit-02 & 09] aborts `olw init` atomically on any pre-existing target file and enforces realpath containment on write commands", async () => {
    // 1. Directory with ONLY pre-existing AGENTS.md -> abort with 0 writes
    const onlyAgentsDir = path.join(tmpRoot, "conflict-only-agents");
    await fs.mkdir(onlyAgentsDir, { recursive: true });
    const originalAgents = "# Custom App AGENTS.md — DO NOT OVERWRITE\n";
    await fs.writeFile(path.join(onlyAgentsDir, "AGENTS.md"), originalAgents, "utf8");

    const res1 = await invokeCli(["init", onlyAgentsDir, "--json"]);
    expect(res1.exitCode).toBe(1);
    const err1 = JSON.parse(res1.stdout) as { ok: boolean; conflicts?: string[] };
    expect(err1.ok).toBe(false);
    expect(err1.conflicts).toContain("AGENTS.md");
    expect(await fs.readFile(path.join(onlyAgentsDir, "AGENTS.md"), "utf8")).toBe(originalAgents);
    expect(await fs.readdir(onlyAgentsDir)).toEqual(["AGENTS.md"]);

    // 2. Directory where ONLY the last workflow (`.github/workflows/wiki-weekly-review.yml`) conflicts -> abort before writing any earlier file!
    const lastWorkflowDir = path.join(tmpRoot, "conflict-last-workflow");
    const wfPath = path.join(lastWorkflowDir, ".github", "workflows", "wiki-weekly-review.yml");
    await fs.mkdir(path.dirname(wfPath), { recursive: true });
    const originalWf = "name: Existing Custom Weekly Workflow\n";
    await fs.writeFile(wfPath, originalWf, "utf8");

    const res2 = await invokeCli(["init", lastWorkflowDir, "--json"]);
    expect(res2.exitCode).toBe(1);
    const err2 = JSON.parse(res2.stdout) as { ok: boolean; conflicts?: string[] };
    expect(err2.ok).toBe(false);
    expect(err2.conflicts).toContain(".github/workflows/wiki-weekly-review.yml");
    expect(await fs.readFile(wfPath, "utf8")).toBe(originalWf);
    expect(await fs.readdir(lastWorkflowDir)).toEqual([".github"]);
    expect(await fs.readdir(path.join(lastWorkflowDir, ".github", "workflows"))).toEqual([
      "wiki-weekly-review.yml",
    ]);

    // 3. Realpath ancestor containment: junction/symlink on `domains/` escaping `wikiDir` is blocked in init, domain new, and scene new
    const outsideVictimDir = path.join(tmpRoot, "outside-write-escape-victim");
    await fs.mkdir(outsideVictimDir, { recursive: true });
    const linkType = process.platform === "win32" ? "junction" : "dir";

    const escapedInitDir = path.join(tmpRoot, "escaped-init-wiki");
    await fs.mkdir(escapedInitDir, { recursive: true });
    await fs.symlink(outsideVictimDir, path.join(escapedInitDir, "domains"), linkType);

    const escapedInitRes = await invokeCli(["init", escapedInitDir, "--force", "--json"]);
    expect(escapedInitRes.exitCode).toBe(1);
    expect(await fs.readdir(outsideVictimDir)).toEqual([]);

    const escapedAuthorWiki = path.join(tmpRoot, "escaped-author-wiki");
    const cleanBare = await invokeCli(["init", escapedAuthorWiki, "--bare", "--json"]);
    expect(cleanBare.exitCode).toBe(0);
    await fs.rm(path.join(escapedAuthorWiki, "domains"), { recursive: true, force: true });
    await fs.symlink(outsideVictimDir, path.join(escapedAuthorWiki, "domains"), linkType);

    expect(() =>
      assertTargetWithinRoot(
        escapedAuthorWiki,
        path.join(escapedAuthorWiki, "domains", "growth", "index.md"),
      ),
    ).toThrow(/outside root/i);

    const escapedDomRes = await invokeCli([
      "domain",
      "new",
      "growth",
      "--title",
      "Growth",
      "--wiki",
      escapedAuthorWiki,
      "--json",
    ]);
    expect(escapedDomRes.exitCode).toBe(1);

    const escapedSceneRes = await invokeCli([
      "scene",
      "new",
      "growth/checkin",
      "--title",
      "Checkin",
      "--wiki",
      escapedAuthorWiki,
      "--json",
    ]);
    expect(escapedSceneRes.exitCode).toBe(1);
    expect(await fs.readdir(outsideVictimDir)).toEqual([]);
  });

  it("[Audit-05 & 14] routes default `olw scene new` drafts to `maintainer_review` in `olw gate` and round-trips tricky YAML values losslessly", async () => {
    const draftWikiDir = path.join(tmpRoot, "draft-gate-wiki");
    await invokeCli(["init", draftWikiDir, "--bare", "--json"]);
    await invokeCli([
      "domain",
      "new",
      "orders",
      "--title",
      "Orders",
      "--wiki",
      draftWikiDir,
      "--json",
    ]);

    await git(draftWikiDir, ["init", "-b", "main"]);
    await git(draftWikiDir, ["config", "user.email", "test@example.com"]);
    await git(draftWikiDir, ["config", "user.name", "Test Bot"]);
    await git(draftWikiDir, ["add", "."]);
    await git(draftWikiDir, ["commit", "-m", "chore: base wiki"]);

    // 1. Default `olw scene new` with logical unpinned repo -> confidence 0.85 + explicit pending item -> `maintainer_review`
    const unpinnedSceneRes = await invokeCli([
      "scene",
      "new",
      "orders/refund-draft",
      "--title",
      "Refund Draft",
      "--repo",
      "acme/uncloned-orders",
      "--wiki",
      draftWikiDir,
      "--json",
    ]);
    expect(unpinnedSceneRes.exitCode).toBe(0);
    const unpinnedJson = JSON.parse(unpinnedSceneRes.stdout) as {
      confidence: number;
      hasPendingConfirmations: boolean;
    };
    expect(unpinnedJson.confidence).toBe(0.85);
    expect(unpinnedJson.hasPendingConfirmations).toBe(true);

    const unpinnedMd = await fs.readFile(
      path.join(draftWikiDir, "domains", "orders", "refund-draft", "index.md"),
      "utf8",
    );
    expect(unpinnedMd).toContain("Replace placeholder commitId");
    expect(unpinnedMd).not.toContain("<API / Handler>");

    await git(draftWikiDir, ["add", "domains/orders/refund-draft/index.md"]);
    await git(draftWikiDir, ["checkout", "--", "wiki.config.yaml"]);
    await git(draftWikiDir, ["commit", "-m", "docs: add unverified refund draft"]);

    const draftGateRes = await invokeCli([
      "gate",
      "--wiki",
      draftWikiDir,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    expect(draftGateRes.exitCode).toBe(0);
    expect((JSON.parse(draftGateRes.stdout) as { decision: string }).decision).toBe(
      "maintainer_review",
    );

    // 2. Verified scene (`--verified` + real repo commit SHA, updating only scene index.md) -> `auto_merge`
    await invokeCli([
      "scene",
      "new",
      "orders/refund-draft",
      "--title",
      "Refund Verified",
      "--repo",
      serviceRepoDir,
      "--verified",
      "--force",
      "--wiki",
      draftWikiDir,
      "--json",
    ]);
    await git(draftWikiDir, ["checkout", "--", "wiki.config.yaml"]);
    await git(draftWikiDir, ["add", "domains/orders/refund-draft/index.md"]);
    await git(draftWikiDir, ["commit", "-m", "docs: verify refund scene against live source"]);

    const verifiedGateRes = await invokeCli([
      "gate",
      "--wiki",
      draftWikiDir,
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--strict",
      "--json",
    ]);
    expect(verifiedGateRes.exitCode).toBe(0);
    expect((JSON.parse(verifiedGateRes.stdout) as { decision: string }).decision).toBe(
      "auto_merge",
    );

    // 3. YAML round-trip: scientific notation `"1e3"`, hex `"0x10"`, `"true"`, `"null"`, and empty arrays `[]`
    const trickyCfg = WikiConfigSchema.parse({
      version: "1",
      name: "1e3",
      description: "true",
      domainsDir: "domains",
      infrastructureDomains: [],
      repositories: [],
      governance: {
        autoMergeMinConfidence: 0.9,
        requireZeroPendingForAutoMerge: true,
        protectedSchemas: [],
      },
    });
    const serializedCfg = serializeWikiConfigYaml(trickyCfg);
    expect(serializedCfg).toContain('name: "1e3"');
    expect(serializedCfg).toContain("infrastructureDomains: []");
    expect(serializedCfg).toContain("repositories: []");
    expect(serializedCfg).toContain("  protectedSchemas: []");
    const roundTrippedCfg = WikiConfigSchema.parse(parseSafeYaml(serializedCfg));
    expect(roundTrippedCfg).toEqual(trickyCfg);

    const sciWikiDir = path.join(tmpRoot, "yaml-sci-wiki");
    const sciInit = await invokeCli(["init", sciWikiDir, "--bare", "--name", "1e3", "--json"]);
    expect(sciInit.exitCode).toBe(0);
    const sciDom = await invokeCli([
      "domain",
      "new",
      "1e3",
      "--title",
      "true",
      "--wiki",
      sciWikiDir,
      "--json",
    ]);
    expect(sciDom.exitCode).toBe(0);
    const sciScene = await invokeCli([
      "scene",
      "new",
      "1e3/0x10",
      "--title",
      "null",
      "--repo",
      serviceRepoDir,
      "--wiki",
      sciWikiDir,
      "--json",
    ]);
    expect(sciScene.exitCode).toBe(0);
    const sciVal = await invokeCli(["validate", "--wiki", sciWikiDir, "--strict", "--json"]);
    expect(sciVal.exitCode).toBe(0);
    expect((JSON.parse(sciVal.stdout) as { valid: boolean }).valid).toBe(true);
  });

  it("[Audit-07] bundles `starter-bundle.json` and verifies `npm pack --dry-run --json` includes all starter dotfiles", async () => {
    const bundle = await loadStarterBundleFiles();
    expect(bundle).toBeDefined();
    expect(Object.keys(bundle ?? {})).toEqual(
      expect.arrayContaining([
        "wiki.config.yaml",
        "AGENTS.md",
        "MAINTENANCE.md",
        "CODEOWNERS",
        ".agents/skills/wiki-consume/SKILL.md",
        ".agents/skills/wiki-bootstrap/SKILL.md",
        ".agents/skills/wiki-incremental-update/SKILL.md",
        ".agents/skills/wiki-full-review/SKILL.md",
        ".github/workflows/wiki-ci.yml",
        ".github/workflows/wiki-daily-sync.yml",
        ".github/workflows/wiki-weekly-review.yml",
      ]),
    );

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const cliPkgDir = path.resolve(currentDir, "..");
    const { stdout } =
      process.platform === "win32"
        ? await execFileAsync("cmd.exe", ["/d", "/s", "/c", "npm pack --dry-run --json"], {
            cwd: cliPkgDir,
          })
        : await execFileAsync("npm", ["pack", "--dry-run", "--json"], { cwd: cliPkgDir });

    const packInfo = JSON.parse(stdout) as Array<{ files: Array<{ path: string }> }>;
    const packedPaths = (packInfo[0]?.files ?? []).map((f) => f.path);
    expect(packedPaths).toEqual(
      expect.arrayContaining([
        "dist/bin.js",
        "dist/index.js",
        "dist/templates/starter-bundle.json",
        "dist/templates/wiki-starter/.agents/skills/wiki-consume/SKILL.md",
        "dist/templates/wiki-starter/.agents/skills/wiki-bootstrap/SKILL.md",
        "dist/templates/wiki-starter/.github/workflows/wiki-ci.yml",
        "dist/templates/wiki-starter/.github/workflows/wiki-daily-sync.yml",
        "dist/templates/wiki-starter/.github/workflows/wiki-weekly-review.yml",
      ]),
    );
  });

  it("[Audit-08 & 11] hardens `olw link` against missing wikis, quoted dotted TOML keys, CRLF mutation, unpaired markers, and corrupt `.mcp.json`", async () => {
    // 1. Typo'd / non-existent wiki or directory missing `wiki.config.yaml` fails with exitCode 1 and 0 writes
    const typoAppDir = path.join(tmpRoot, "link-typo-app");
    const typoLinkRes = await invokeCli([
      "link",
      typoAppDir,
      "--wiki",
      path.join(tmpRoot, "does-not-exist-wiki"),
      "--json",
    ]);
    expect(typoLinkRes.exitCode).toBe(1);
    await expect(fs.access(typoAppDir)).rejects.toThrow();

    // `olw validate` on missing wiki also exits 1
    const missingValRes = await invokeCli([
      "validate",
      "--wiki",
      path.join(tmpRoot, "does-not-exist-wiki"),
      "--strict",
      "--json",
    ]);
    expect(missingValRes.exitCode).toBe(1);

    // 2. Quoted dotted TOML keys (`[mcp_servers."open-livex-wiki.dev"]`) AND CRLF preservation
    expect(parseTomlKeySegments('mcp_servers."open-livex-wiki.dev"')).toEqual([
      "mcp_servers",
      "open-livex-wiki.dev",
    ]);
    expect(parseTomlKeySegments("mcp_servers.'open-livex-wiki.staging'.env")).toEqual([
      "mcp_servers",
      "open-livex-wiki.staging",
      "env",
    ]);

    const crlfAppDir = path.join(tmpRoot, "link-crlf-app");
    await fs.mkdir(path.join(crlfAppDir, ".codex"), { recursive: true });
    await fs.writeFile(
      path.join(crlfAppDir, "AGENTS.md"),
      "# CRLF App\r\n\r\nKeep CRLF rules.\r\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(crlfAppDir, ".codex", "config.toml"),
      [
        'model = "gpt-5"',
        "",
        '[mcp_servers."open-livex-wiki.dev"]',
        'command = "node"',
        'args = ["dev-server.js"]',
        "",
        "[mcp_servers.'open-livex-wiki.staging']",
        'command = "node"',
        'args = ["staging-server.js"]',
        "",
      ].join("\r\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(crlfAppDir, ".mcp.json"),
      '{\r\n  "mcpServers": {\r\n    "keep-me": {\r\n      "command": "node"\r\n    }\r\n  }\r\n}\r\n',
      "utf8",
    );

    const crlfLink1 = await invokeCli(["link", crlfAppDir, "--wiki", wikiDir, "--json"]);
    expect(crlfLink1.exitCode).toBe(0);

    const codexCrlf = await fs.readFile(path.join(crlfAppDir, ".codex", "config.toml"), "utf8");
    const agentsCrlf = await fs.readFile(path.join(crlfAppDir, "AGENTS.md"), "utf8");
    const mcpCrlf = await fs.readFile(path.join(crlfAppDir, ".mcp.json"), "utf8");

    expect(codexCrlf).toContain('[mcp_servers."open-livex-wiki.dev"]');
    expect(codexCrlf).toContain('"dev-server.js"');
    expect(codexCrlf).toContain("[mcp_servers.'open-livex-wiki.staging']");
    expect(codexCrlf).toContain("[mcp_servers.open-livex-wiki]");
    // Verify CRLF preserved (every `\n` is preceded by `\r`)
    expect(codexCrlf.includes("\r\n")).toBe(true);
    expect(codexCrlf.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(agentsCrlf.includes("\r\n")).toBe(true);
    expect(agentsCrlf.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(mcpCrlf.includes("\r\n")).toBe(true);
    expect(mcpCrlf.replace(/\r\n/g, "").includes("\n")).toBe(false);

    // Re-running `olw link` on CRLF files is byte-for-byte idempotent
    const crlfLink2 = await invokeCli(["link", crlfAppDir, "--wiki", wikiDir, "--json"]);
    expect(crlfLink2.exitCode).toBe(0);
    expect(await fs.readFile(path.join(crlfAppDir, ".codex", "config.toml"), "utf8")).toBe(
      codexCrlf,
    );
    expect(await fs.readFile(path.join(crlfAppDir, "AGENTS.md"), "utf8")).toBe(agentsCrlf);

    // 3. Corrupt `.mcp.json` (syntax error OR array root OR non-object `mcpServers`) aborts BEFORE writing SKILL.md or .codex/config.toml!
    const badMcpAppDir = path.join(tmpRoot, "link-bad-mcp-app");
    await fs.mkdir(badMcpAppDir, { recursive: true });
    await fs.writeFile(path.join(badMcpAppDir, ".mcp.json"), "{ broken json", "utf8");

    const badMcpRes = await invokeCli(["link", badMcpAppDir, "--wiki", wikiDir, "--json"]);
    expect(badMcpRes.exitCode).toBe(1);
    expect(await fs.readdir(badMcpAppDir)).toEqual([".mcp.json"]);

    await fs.writeFile(
      path.join(badMcpAppDir, ".mcp.json"),
      JSON.stringify({ mcpServers: ["not-an-object"] }),
      "utf8",
    );
    const badShapeRes = await invokeCli(["link", badMcpAppDir, "--wiki", wikiDir, "--json"]);
    expect(badShapeRes.exitCode).toBe(1);
    expect(await fs.readdir(badMcpAppDir)).toEqual([".mcp.json"]);

    // 4. Unpaired `<!-- open-livex-wiki:end -->` in AGENTS.md aborts with 0 file mutations instead of endlessly appending
    const badMarkerDir = path.join(tmpRoot, "link-unpaired-marker-app");
    await fs.mkdir(badMarkerDir, { recursive: true });
    const brokenAgents = "# Repo\n\n<!-- open-livex-wiki:end -->\n";
    await fs.writeFile(path.join(badMarkerDir, "AGENTS.md"), brokenAgents, "utf8");

    const badMarkerRes = await invokeCli(["link", badMarkerDir, "--wiki", wikiDir, "--json"]);
    expect(badMarkerRes.exitCode).toBe(1);
    expect(await fs.readFile(path.join(badMarkerDir, "AGENTS.md"), "utf8")).toBe(brokenAgents);
    expect(await fs.readdir(badMarkerDir)).toEqual(["AGENTS.md"]);
  });

  it("[Audit-15 & 16] establishes HttpOnly browser session cookie on `?token=` for full SPA asset loading and fixes workflow repo/issue sync", async () => {
    // 1. Browser session flow: `GET /?token=<secret>` sets `Set-Cookie: olw_graph_session=<hmac>`, enabling `/assets/*`, `/graph.json`, and `/api/nodes/.../markdown`
    const cookieServer = await startGraphServer({
      wikiDir,
      port: 0,
      host: "127.0.0.1",
      includeMarkdown: false,
      authToken: "browser-session-secret-token",
    });
    try {
      const rootUnauth = await fetch(`${cookieServer.url}/`);
      expect(rootUnauth.status).toBe(401);

      const rootAuth = await fetch(`${cookieServer.url}/?token=browser-session-secret-token`);
      expect(rootAuth.status).toBe(200);
      const setCookie = rootAuth.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`${GRAPH_SESSION_COOKIE_NAME}=`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");
      const cookiePair = setCookie.split(";")[0]!;

      const html = await rootAuth.text();
      const jsMatch = /src="\.?\/?(assets\/[^"]+\.js)"/.exec(html);
      const cssMatch = /href="\.?\/?(assets\/[^"]+\.css)"/.exec(html);
      expect(jsMatch?.[1]).toBeTruthy();
      expect(cssMatch?.[1]).toBeTruthy();

      // Fetch JS bundle, CSS bundle, /graph.json, and /api/nodes/:id/markdown with ONLY the session cookie!
      const jsResp = await fetch(`${cookieServer.url}/${jsMatch![1]}`, {
        headers: { Cookie: cookiePair },
      });
      expect(jsResp.status).toBe(200);
      expect(jsResp.headers.get("content-type")).toContain("javascript");

      const cssResp = await fetch(`${cookieServer.url}/${cssMatch![1]}`, {
        headers: { Cookie: cookiePair },
      });
      expect(cssResp.status).toBe(200);
      expect(cssResp.headers.get("content-type")).toContain("text/css");

      const graphResp = await fetch(`${cookieServer.url}/graph.json`, {
        headers: { Cookie: cookiePair },
      });
      expect(graphResp.status).toBe(200);

      const mdResp = await fetch(
        `${cookieServer.url}/api/nodes/${encodeURIComponent("core-business/getting-started")}/markdown`,
        { headers: { Cookie: cookiePair } },
      );
      expect(mdResp.status).toBe(200);

      // Forged cookie must return 401
      const forgedResp = await fetch(`${cookieServer.url}/graph.json`, {
        headers: { Cookie: `${GRAPH_SESSION_COOKIE_NAME}=${"0".repeat(64)}` },
      });
      expect(forgedResp.status).toBe(401);
    } finally {
      await cookieServer.close();
    }

    // 2. `listDeclaredWikiRepositories` / `olw repos list` respects custom `domainsDir` & flow-style YAML
    const customDomWiki = path.join(tmpRoot, "custom-domains-dir-wiki");
    await fs.mkdir(path.join(customDomWiki, "knowledge-units", "payments", "checkout"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(customDomWiki, "wiki.config.yaml"),
      [
        "version: 1",
        "name: custom-domains-wiki",
        "domainsDir: knowledge-units",
        "infrastructureDomains: []",
        'repositories: [{ repo: "org/group/config-repo", gitUrl: "https://github.com/org/group/config-repo.git", branch: "main" }]',
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(customDomWiki, "knowledge-units", "payments", "index.md"),
      "---\nschema: domain-index/v1\ndomainId: payments\ntitle: Payments\naliases: []\nsummary: Payments\nmaintainers: ['@team']\n---\n\n## Domain Identity & Boundaries\n\nPayments.\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(customDomWiki, "knowledge-units", "payments", "checkout", "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: checkout",
        "title: Checkout",
        "aliases: []",
        "summary: Checkout",
        "maintainers: ['@team']",
        "confidence: 0.95",
        "dependsOn: []",
        'repositories: [{ repo: "org/sub/checkout-svc", gitUrl: "https://github.com/org/sub/checkout-svc.git", branch: "release", commitId: "1111111111111111111111111111111111111111" }]',
        "---",
        "",
        "## 1. Business Background",
        "Checkout.",
        "## 2. Change History",
        "- init",
        "## 3. Chain Details",
        "### Chain 1: Checkout",
        "- L1",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      "utf8",
    );

    const declared = await listDeclaredWikiRepositories(customDomWiki);
    expect(declared.domainsDir).toBe("knowledge-units");
    expect(declared.repositories.map((r) => r.repo)).toEqual([
      "org/group/config-repo",
      "org/sub/checkout-svc",
    ]);

    const reposListCli = await invokeCli(["repos", "list", "--wiki", customDomWiki, "--json"]);
    expect(reposListCli.exitCode).toBe(0);
    expect(
      (JSON.parse(reposListCli.stdout) as { repositories: Array<{ repo: string }> }).repositories,
    ).toHaveLength(2);

    // 3. `formatDailySyncIssueReport` formats `b.anchor.repo`, `b.anchor.file`, `b.anchor.symbol` cleanly without `undefined`
    const issueReport = formatDailySyncIssueReport({
      analyzedAt: "2026-03-01T00:00:00.000Z",
      targetRef: "HEAD",
      hasUnreachableSources: false,
      repoStatuses: [],
      impactedScenes: [],
      brokenAnchors: [
        {
          sceneId: "payments/checkout",
          anchor: {
            repo: "org/sub/checkout-svc",
            file: "src/CheckoutController.ts",
            symbol: "submitOrder",
            kind: "function",
          },
          reason: "symbol_missing",
          message: 'Symbol "submitOrder" not found',
        },
      ],
      summary: {
        totalReposChecked: 1,
        unreachableRepoCount: 0,
        directImpactedCount: 0,
        dependentImpactedCount: 0,
        brokenAnchorCount: 1,
      },
    });
    expect(issueReport.needsIssue).toBe(true);
    expect(issueReport.body).toContain(
      "`payments/checkout` -> `org/sub/checkout-svc:src/CheckoutController.ts#submitOrder` (`symbol_missing`)",
    );
    expect(issueReport.body).not.toContain("undefined");

    // Verify starter workflows include `--match-head-commit`, `olw repos sync`, and `b.anchor?.repo`
    const starterWfDir = path.join(wikiDir, ".github", "workflows");
    const ciYml = await fs.readFile(path.join(starterWfDir, "wiki-ci.yml"), "utf8");
    const dailyYml = await fs.readFile(path.join(starterWfDir, "wiki-daily-sync.yml"), "utf8");
    const weeklyYml = await fs.readFile(path.join(starterWfDir, "wiki-weekly-review.yml"), "utf8");
    expect(ciYml).toContain("--match-head-commit");
    expect(dailyYml).toContain("olw repos sync");
    expect(dailyYml).toContain("b.anchor?.repo");
    expect(weeklyYml).toContain("olw repos sync");
  });

  it("ingests JSON manifests (object & top-level array) and .md/.txt directories via `olw ingest-docs` and passes `olw validate --strict --check-anchors`", async () => {
    const ingestRoot = path.join(tmpRoot, "v02-ingest");
    const ingestWikiDir = path.join(ingestRoot, "wiki");
    const pdfCorpusDir = path.join(ingestRoot, "pdf-corpus");
    const textCorpusDir = path.join(ingestRoot, "text-corpus");
    await fs.mkdir(path.join(pdfCorpusDir, "reports"), { recursive: true });
    await fs.mkdir(path.join(textCorpusDir, "guides"), { recursive: true });

    // Bare init
    const initRes = await invokeCli(["init", ingestWikiDir, "--bare", "--name", "ingest-wiki"]);
    expect(initRes.exitCode).toBe(0);

    // Create corpus files on disk so real 64-char sha256 digests are computed & verified
    await fs.writeFile(
      path.join(pdfCorpusDir, "reports", "GAO-25-107569_FFG-62.pdf"),
      "Mock PDF bytes for GAO-25-107569 FFG-62 Constellation Frigate report.\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(pdfCorpusDir, "reports", "CRS-R44972_SSBN-826.pdf"),
      "Mock PDF bytes for CRS-R44972 SSBN-826 Columbia Submarine report.\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(pdfCorpusDir, "reports", "B52-RMP-Summary.pdf"),
      "Mock PDF bytes for B-52 Radar Modernization Program.\n",
      "utf8",
    );

    const manifestPath = path.join(ingestRoot, "naval-manifest.json");
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          source: "naval-pdf-corpus",
          localPath: "./pdf-corpus",
          documents: [
            {
              file: "reports/GAO-25-107569_FFG-62.pdf",
              sceneId: "ffg-62-report",
              title: "GAO-25-107569: FFG-62 Frigate Design Stability",
              summary: "Evaluates FFG-62 Constellation-class lead ship schedule and design margin.",
              aliases: ["Constellation Frigate"],
              pageCount: 32,
              sections: [
                {
                  title: "Lead Ship Functional Design",
                  pageRange: [5, 11],
                  summary: "Reviews 3D model completion across structural zones.",
                  tables: [
                    { assetId: "table-1", caption: "Annual Distribution", pageRange: [7, 7] },
                  ],
                  figures: [
                    {
                      handle: "FIG-FFG-SCHED",
                      caption: "  Schedule Variance  ",
                      assetId: "fig_ffg62_delivery_slip",
                      sectionTitle: "Lead Ship Functional Design",
                      pageRange: [8, 8],
                      scopeNote: "Lead ship FFG-62 only; excludes FFG-63 through FFG-67",
                    },
                  ],
                },
              ],
            },
            {
              file: "reports/CRS-R44972_SSBN-826.pdf",
              sceneId: "ssbn-826-report",
              title: "CRS-R44972: SSBN-826 Columbia Submarine Program",
              pageCount: 28,
              sections: [
                {
                  title: "Propulsion & Bow Construction",
                  pageRange: [10, 16],
                  summary: "Tracks bow module delivery and electric-drive motor testing.",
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

    // Mode 1A: Object manifest
    const ingestManifestRes = await invokeCli([
      "ingest-docs",
      manifestPath,
      "--wiki",
      ingestWikiDir,
      "--domain",
      "defense-reports",
      "--maintainers",
      "@defense-owners",
      "--json",
    ]);
    expect(ingestManifestRes.exitCode).toBe(0);
    const ingestManifestJson = JSON.parse(ingestManifestRes.stdout) as {
      ok: boolean;
      mode: string;
      source: string;
      sourceRegistered: boolean;
      domainCreated: boolean;
      scenes: Array<{
        id: string;
        sha256?: string;
        aliases: string[];
        sectionCount: number;
        figureCount: number;
      }>;
    };
    expect(ingestManifestJson.ok).toBe(true);
    expect(ingestManifestJson.mode).toBe("manifest");
    expect(ingestManifestJson.source).toBe("naval-pdf-corpus");
    expect(ingestManifestJson.sourceRegistered).toBe(true);
    expect(ingestManifestJson.domainCreated).toBe(true);
    expect(ingestManifestJson.scenes).toHaveLength(2);
    expect(ingestManifestJson.scenes[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ingestManifestJson.scenes[0]?.aliases).toEqual(
      expect.arrayContaining(["Constellation Frigate", "GAO-25-107569", "FFG-62"]),
    );
    expect(ingestManifestJson.scenes[0]?.figureCount).toBe(1);

    // Mode 1B: Top-level array manifest located inside pdfCorpusDir
    const arrayManifestPath = path.join(pdfCorpusDir, "air-array-manifest.json");
    await fs.writeFile(
      arrayManifestPath,
      JSON.stringify([
        {
          file: "reports/B52-RMP-Summary.pdf",
          title: "B-52 Radar Modernization Program",
          pageCount: 14,
          sections: [{ title: "Flight Test Schedule", pageRange: [3, 7] }],
        },
      ]),
      "utf8",
    );
    const ingestArrayRes = await invokeCli([
      "ingest-docs",
      arrayManifestPath,
      "--wiki",
      ingestWikiDir,
      "--domain",
      "defense-reports",
      "--source",
      "naval-pdf-corpus",
      "--json",
    ]);
    expect(ingestArrayRes.exitCode).toBe(0);

    // Mode 2: Directory of .md and .txt documents
    await fs.writeFile(
      path.join(textCorpusDir, "guides", "ATP-7-100-Field-Guide.md"),
      [
        "# ATP 7-100.1 Operational Environment Guide",
        "",
        "Baseline doctrinal reference for brigade operational planning.",
        "",
        "## Electronic Warfare Architecture",
        "Details spectrum coordination.",
        "",
        "## Sustainment Logistics",
        "Details forward resupply.",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(textCorpusDir, "M-SHORAD-Overview.txt"),
      [
        "# M-SHORAD Air Defense Increment 1",
        "",
        "Stryker-mounted short-range air defense overview.",
        "",
        "## Sensor & Interceptor Suite",
        "Covers radar and Stinger/Hellfire integration.",
      ].join("\n"),
      "utf8",
    );

    const ingestDirRes = await invokeCli([
      "ingest-docs",
      textCorpusDir,
      "--wiki",
      ingestWikiDir,
      "--domain",
      "field-manuals",
      "--json",
    ]);
    expect(ingestDirRes.exitCode).toBe(0);
    const ingestDirJson = JSON.parse(ingestDirRes.stdout) as {
      ok: boolean;
      mode: string;
      source: string;
      scenes: Array<{ id: string; sha256?: string; sectionCount: number }>;
    };
    expect(ingestDirJson.ok).toBe(true);
    expect(ingestDirJson.mode).toBe("directory");
    expect(ingestDirJson.source).toBe("field-manuals-corpus");
    expect(ingestDirJson.scenes).toHaveLength(2);
    expect(ingestDirJson.scenes.every((s) => Boolean(s.sha256 && s.sha256.length === 64))).toBe(
      true,
    );

    // Validate strict + check-anchors across BOTH ingested domains and sources!
    const valRes = await invokeCli([
      "validate",
      "--wiki",
      ingestWikiDir,
      "--strict",
      "--check-anchors",
      "--json",
    ]);
    expect(valRes.exitCode).toBe(0);
    const valJson = JSON.parse(valRes.stdout) as {
      valid: boolean;
      errorCount: number;
      warningCount: number;
      sceneCount: number;
    };
    expect(valJson.valid).toBe(true);
    expect(valJson.errorCount).toBe(0);
    expect(valJson.warningCount).toBe(0);
    expect(valJson.sceneCount).toBe(5);

    // Add a sibling detail doc so `olw discover` also exercises matchedDetails alongside matchedAnchors/matchedChains
    await fs.writeFile(
      path.join(ingestWikiDir, "domains", "defense-reports", "ffg-62-report", "weight-table.md"),
      "# FFG-62 Weight Margin\n\nTracks hull displacement reserve for FFG-62.\n",
      "utf8",
    );

    // Test `olw discover --queries ... --limit ... --json` and human output
    const discJsonRes = await invokeCli([
      "discover",
      "--wiki",
      ingestWikiDir,
      "--domain",
      "defense-reports",
      "--queries",
      "FFG 62 fig_ffg62_delivery_slip displacement",
      "SSBN 826 Propulsion",
      "--limit",
      "2",
      "--json",
    ]);
    expect(discJsonRes.exitCode).toBe(0);
    const discJson = JSON.parse(discJsonRes.stdout) as {
      mode: string;
      limit: number;
      queries: string[];
      scenes: Array<{
        id: string;
        sources?: string[];
        matchedChains?: string[];
        matchedDetails?: string[];
        matchedAnchors?: Array<{
          handle?: string;
          assetId?: string;
          pageRange?: [number, number];
          scopeNote?: string;
        }>;
      }>;
    };
    expect(discJson.mode).toBe("scenes");
    expect(discJson.limit).toBe(2);
    expect(discJson.scenes.map((s) => s.id)).toEqual(
      expect.arrayContaining(["defense-reports/ffg-62-report", "defense-reports/ssbn-826-report"]),
    );
    const ffgHit = discJson.scenes.find((s) => s.id === "defense-reports/ffg-62-report");
    expect(ffgHit?.sources).toContain("naval-pdf-corpus");
    expect(ffgHit?.matchedDetails).toContain("weight-table");
    expect(ffgHit?.matchedAnchors?.some((a) => a.handle === "FIG-FFG-SCHED")).toBe(true);

    const discHumanRes = await invokeCli([
      "discover",
      "--wiki",
      ingestWikiDir,
      "--queries",
      "FFG 62 fig_ffg62_delivery_slip displacement",
      "--limit",
      "3",
    ]);
    expect(discHumanRes.exitCode).toBe(0);
    expect(discHumanRes.stdout).toContain("matchedDetails:");
    expect(discHumanRes.stdout).toContain("[FIG-FFG-SCHED]");
    expect(discHumanRes.stdout).toContain("assetId=fig_ffg62_delivery_slip");
    expect(discHumanRes.stdout).toContain('caption="Schedule Variance"');
    for (const [query, kind] of [
      ["Schedule Variance", "figure"],
      ["Annual Distribution", "table"],
    ] as const) {
      const lookup = await invokeCli([
        "discover",
        "--domain",
        "defense-reports",
        "--wiki",
        ingestWikiDir,
        "--query",
        query,
        "--json",
      ]);
      expect(JSON.parse(lookup.stdout).scenes[0].matchedAnchors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind, caption: query, label: expect.stringContaining(query) }),
        ]),
      );
    }

    // Test `olw coverage <query> --json` (fast_path vs escalate_to_agent) and human output
    const covFastRes = await invokeCli([
      "coverage",
      "What does the delivery slip figure show for FFG 62?",
      "--wiki",
      ingestWikiDir,
      "-m",
      "figure",
      "section",
      "--json",
    ]);
    expect(covFastRes.exitCode).toBe(0);
    const covFastJson = JSON.parse(covFastRes.stdout) as {
      ok: boolean;
      decision: string;
      coveredTargets: string[];
      missingTargets: string[];
      satisfiedModalities: string[];
      evidenceHandles: Array<{ handle: string; assetId?: string; scopeNote?: string }>;
    };
    expect(covFastJson.evidenceHandles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ handle: "FIG-FFG-SCHED", caption: "Schedule Variance" }),
        expect.objectContaining({ kind: "table", caption: "Annual Distribution" }),
      ]),
    );
    expect(covFastJson.ok).toBe(true);
    expect(covFastJson.decision).toBe("fast_path");
    expect(covFastJson.coveredTargets).toEqual(["FFG 62"]);
    expect(covFastJson.missingTargets).toEqual([]);
    expect(covFastJson.satisfiedModalities).toEqual(expect.arrayContaining(["figure", "section"]));
    expect(
      covFastJson.evidenceHandles.some(
        (h) =>
          h.handle === "FIG-FFG-SCHED" &&
          h.assetId === "fig_ffg62_delivery_slip" &&
          h.scopeNote?.includes("excludes FFG-63"),
      ),
    ).toBe(true);

    const covEscalateRes = await invokeCli([
      "coverage",
      "Compare FFG-62, SSBN-826, and CVN-80 schedules",
      "--wiki",
      ingestWikiDir,
      "--queries",
      "FFG-62",
      "SSBN-826",
      "CVN-80",
      "-t",
      "FFG-62",
      "SSBN-826",
      "CVN-80",
      "--json",
    ]);
    expect(covEscalateRes.exitCode).toBe(0);
    const covEscalateJson = JSON.parse(covEscalateRes.stdout) as {
      decision: string;
      coveredTargets: string[];
      missingTargets: string[];
    };
    expect(covEscalateJson.decision).toBe("escalate_to_agent");
    expect(covEscalateJson.coveredTargets).toEqual(["FFG-62", "SSBN-826"]);
    expect(covEscalateJson.missingTargets).toEqual(["CVN-80"]);

    const covHumanRes = await invokeCli([
      "coverage",
      "FFG 62 delivery figure",
      "--wiki",
      ingestWikiDir,
      "-m",
      "figure",
    ]);
    expect(covHumanRes.exitCode).toBe(0);
    expect(covHumanRes.stdout).toContain("FAST_PATH");
    expect(covHumanRes.stdout).toContain("[FIG-FFG-SCHED]");
    expect(covHumanRes.stdout).toContain('caption="Schedule Variance"');

    // Test updated `olw schema` examples for sources + multimodal figure/section anchors
    const schemaSceneRes = await invokeCli(["schema", "scene-index/v1"]);
    expect(schemaSceneRes.exitCode).toBe(0);
    expect(schemaSceneRes.stdout).toContain("sha256:");
    expect(schemaSceneRes.stdout).toContain("assetId:");
    expect(schemaSceneRes.stdout).toContain("pageRange:");
    expect(schemaSceneRes.stdout).toContain("scopeNote:");
  });
});
