import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSafeYaml, WikiConfigSchema } from "@open-livex-wiki/core";
import { expect, it } from "vitest";
import {
  formatDailySyncIssueReport,
  GRAPH_SESSION_COOKIE_NAME,
  listDeclaredWikiRepositories,
  loadStarterBundleFiles,
  parseTomlKeySegments,
  serializeWikiConfigYaml,
  startGraphServer,
} from "../src/index.js";
import { git, invokeCli, execFileAsync } from "./cli-helpers.js";

export function registerGovernanceTests(
  fixture: () => { tmpRoot: string; wikiDir: string; serviceRepoDir: string },
) {
  it("[Audit-05 & 14] routes default `olw scene new` drafts to `maintainer_review` in `olw gate` and round-trips tricky YAML values losslessly", async () => {
    const { tmpRoot, serviceRepoDir } = fixture();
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
    const { tmpRoot, wikiDir } = fixture();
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
    const agyPluginDir = path.join(crlfAppDir, ".agents", "plugins", "open-livex-wiki");
    await fs.mkdir(agyPluginDir, { recursive: true });
    await fs.writeFile(
      path.join(agyPluginDir, "plugin.json"),
      '{\r\n  "name": "open-livex-wiki",\r\n  "customFlag": true\r\n}\r\n',
      "utf8",
    );
    await fs.writeFile(
      path.join(agyPluginDir, "mcp_config.json"),
      '{\r\n  "mcpServers": {\r\n    "keep-agy": {\r\n      "command": "node"\r\n    }\r\n  }\r\n}\r\n',
      "utf8",
    );

    const crlfLink1 = await invokeCli(["link", crlfAppDir, "--wiki", wikiDir, "--json"]);
    expect(crlfLink1.exitCode).toBe(0);
    const crlfLink1Json = JSON.parse(crlfLink1.stdout);
    expect(crlfLink1Json.updatedFiles.antigravityPluginPath).toContain(
      ".agents/plugins/open-livex-wiki/plugin.json",
    );
    expect(crlfLink1Json.updatedFiles.antigravityMcpConfigPath).toContain(
      ".agents/plugins/open-livex-wiki/mcp_config.json",
    );

    const codexCrlf = await fs.readFile(path.join(crlfAppDir, ".codex", "config.toml"), "utf8");
    const agentsCrlf = await fs.readFile(path.join(crlfAppDir, "AGENTS.md"), "utf8");
    const mcpCrlf = await fs.readFile(path.join(crlfAppDir, ".mcp.json"), "utf8");
    const agyPluginCrlf = await fs.readFile(path.join(agyPluginDir, "plugin.json"), "utf8");
    const agyMcpCrlf = await fs.readFile(path.join(agyPluginDir, "mcp_config.json"), "utf8");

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
    expect(agyPluginCrlf.includes("\r\n")).toBe(true);
    expect(agyPluginCrlf.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(JSON.parse(agyPluginCrlf)).toMatchObject({
      name: "open-livex-wiki",
      customFlag: true,
    });
    expect(agyMcpCrlf.includes("\r\n")).toBe(true);
    expect(agyMcpCrlf.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(JSON.parse(agyMcpCrlf).mcpServers).toHaveProperty("keep-agy");
    expect(JSON.parse(agyMcpCrlf).mcpServers).toHaveProperty("open-livex-wiki");

    // Re-running `olw link` on CRLF files is byte-for-byte idempotent
    const crlfLink2 = await invokeCli(["link", crlfAppDir, "--wiki", wikiDir, "--json"]);
    expect(crlfLink2.exitCode).toBe(0);
    expect(await fs.readFile(path.join(crlfAppDir, ".codex", "config.toml"), "utf8")).toBe(
      codexCrlf,
    );
    expect(await fs.readFile(path.join(crlfAppDir, "AGENTS.md"), "utf8")).toBe(agentsCrlf);
    expect(await fs.readFile(path.join(agyPluginDir, "plugin.json"), "utf8")).toBe(agyPluginCrlf);
    expect(await fs.readFile(path.join(agyPluginDir, "mcp_config.json"), "utf8")).toBe(agyMcpCrlf);

    // 3b. Corrupt Antigravity plugin.json or mcp_config.json aborts BEFORE writing any other file!
    const badAgyDir = path.join(tmpRoot, "link-bad-agy-app");
    const badAgyPluginDir = path.join(badAgyDir, ".agents", "plugins", "open-livex-wiki");
    await fs.mkdir(badAgyPluginDir, { recursive: true });
    await fs.writeFile(
      path.join(badAgyPluginDir, "plugin.json"),
      JSON.stringify({ name: 123 }),
      "utf8",
    );
    const badAgyPluginRes = await invokeCli(["link", badAgyDir, "--wiki", wikiDir, "--json"]);
    expect(badAgyPluginRes.exitCode).toBe(1);
    expect(await fs.readdir(badAgyDir)).toEqual([".agents"]);

    await fs.writeFile(
      path.join(badAgyPluginDir, "plugin.json"),
      JSON.stringify({ name: "open-livex-wiki" }),
      "utf8",
    );
    await fs.writeFile(path.join(badAgyPluginDir, "mcp_config.json"), "{ broken", "utf8");
    const badAgyMcpRes = await invokeCli(["link", badAgyDir, "--wiki", wikiDir, "--json"]);
    expect(badAgyMcpRes.exitCode).toBe(1);
    expect(await fs.readdir(badAgyDir)).toEqual([".agents"]);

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
    const { tmpRoot, wikiDir } = fixture();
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
}
