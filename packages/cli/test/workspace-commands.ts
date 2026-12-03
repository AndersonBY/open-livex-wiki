import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  assertTargetWithinRoot,
  extractRepoSlug,
  isLoopbackHost,
  sanitizeRemoteUrl,
  startGraphServer,
} from "../src/index.js";
import { git, invokeCli } from "./cli-helpers.js";

export function registerWorkspaceTests(
  fixture: () => { tmpRoot: string; wikiDir: string; reposDir: string; serviceRepoDir: string },
) {
  it("[HIGH-4 & MEDIUM-4] blocks symlink/junction UI escape (403), guards non-loopback bind without --allow-remote, and supports --token", async () => {
    const { tmpRoot, wikiDir } = fixture();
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
    const { tmpRoot, reposDir, serviceRepoDir } = fixture();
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
    const { tmpRoot, wikiDir, reposDir } = fixture();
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
    const { tmpRoot } = fixture();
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
    const { tmpRoot } = fixture();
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
}
