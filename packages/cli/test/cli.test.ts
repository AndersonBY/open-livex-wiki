import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBuiltinStarterFiles, buildGraphBundle, startGraphServer } from "../src/index.js";
import { git, invokeCli } from "./cli-helpers.js";
import { registerWorkspaceTests } from "./workspace-commands.js";
import { registerGovernanceTests } from "./starter-governance.js";
import { registerIngestionTests } from "./document-ingestion.js";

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

  registerWorkspaceTests(() => ({ tmpRoot, wikiDir, reposDir, serviceRepoDir }));
  registerGovernanceTests(() => ({ tmpRoot, wikiDir, serviceRepoDir }));
  registerIngestionTests(() => ({ tmpRoot }));
});
