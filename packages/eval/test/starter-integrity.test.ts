import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzeDiffImpact, loadWiki, validateWiki } from "@open-livex-wiki/core";
import { describe, expect, it } from "vitest";
import { evaluateRouting } from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const STARTER_WIKI_DIR = path.join(REPO_ROOT, "templates", "wiki-starter");
const DEMO_WIKI_DIR = path.join(REPO_ROOT, "examples", "demo-wiki");
const MOCK_REPOS_SCRIPT = path.join(DEMO_WIKI_DIR, "fixtures", "setup-mock-repos.mjs");
describe("templates/wiki-starter integrity", () => {
  it("passes strict loadWiki and validateWiki with zero errors and zero warnings", async () => {
    const wiki = await loadWiki(STARTER_WIKI_DIR, { strict: true });
    const validation = await validateWiki(wiki, { strict: true });

    expect(validation.valid).toBe(true);
    expect(validation.errorCount).toBe(0);
    expect(validation.warningCount).toBe(0);
    expect(validation.domainCount).toBe(2);
    expect(validation.sceneCount).toBe(1);
    expect(validation.infrastructureCount).toBe(1);
  });

  it("includes all 4 starter skills and 3 GitHub Actions workflows", async () => {
    const expectedFiles = [
      "AGENTS.md",
      "MAINTENANCE.md",
      "wiki.config.yaml",
      "CODEOWNERS",
      ".agents/skills/wiki-consume/SKILL.md",
      ".agents/skills/wiki-bootstrap/SKILL.md",
      ".agents/skills/wiki-incremental-update/SKILL.md",
      ".agents/skills/wiki-full-review/SKILL.md",
      ".github/workflows/wiki-ci.yml",
      ".github/workflows/wiki-daily-sync.yml",
      ".github/workflows/wiki-weekly-review.yml",
    ];

    for (const rel of expectedFiles) {
      const abs = path.join(STARTER_WIKI_DIR, ...rel.split("/"));
      const content = await fs.readFile(abs, "utf8");
      expect(content.trim().length).toBeGreaterThan(20);
      if (rel.endsWith("SKILL.md")) {
        expect(content).toMatch(/^---\r?\nname:\s+\S+/);
        expect(content).toMatch(/description:\s+.+/);
      }
    }
  });
});

describe("examples/demo-wiki end-to-end validation & deterministic git fixture", () => {
  it("passes strict validation, live anchor verification, and real pinned-SHA diff-impact detection", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const baseValidation = await validateWiki(wiki, { strict: true });

    expect(baseValidation.valid).toBe(true);
    expect(baseValidation.errorCount).toBe(0);
    expect(baseValidation.warningCount).toBe(0);
    expect(baseValidation.domainCount).toBe(3);
    expect(baseValidation.sceneCount).toBe(4);
    expect(baseValidation.infrastructureCount).toBe(2);

    const configSdk = wiki.scenes.get("business-infrastructure/demo-config-sdk");
    expect(configSdk?.details.map((d) => d.name)).toEqual(["getData", "initBiz"]);

    const checkin = wiki.scenes.get("demo-growth/daily-check-in");
    expect(checkin?.chains.map((c) => c.id)).toEqual([
      "mtop.example.checkin.init",
      "mtop.example.checkin.do",
    ]);

    const tmpReposDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-eval-demo-repos-"));
    try {
      const fixtureMod = (await import(pathToFileURL(MOCK_REPOS_SCRIPT).href)) as {
        setupMockRepos: (dir: string) => {
          repos: Record<string, { baseCommitId: string; headCommitId: string }>;
        };
      };
      const fixtureInfo = fixtureMod.setupMockRepos(tmpReposDir);

      // Verify Commit 1 SHAs match pinned SHAs in demo-wiki
      expect(checkin?.frontmatter.repositories[0]?.commitId).toBe(
        fixtureInfo.repos["demo-team/demo-app-server"]?.baseCommitId,
      );

      // Strict validation WITH live anchor verification must pass cleanly
      const anchorValidation = await validateWiki(DEMO_WIKI_DIR, {
        strict: true,
        checkAnchors: true,
        reposDir: tmpReposDir,
      });
      expect(anchorValidation.valid).toBe(true);
      expect(anchorValidation.errorCount).toBe(0);
      expect(anchorValidation.warningCount).toBe(0);

      // Real pinned-SHA -> HEAD diff-impact must detect direct + 1-hop dependent impact
      const impact = await analyzeDiffImpact(DEMO_WIKI_DIR, { reposDir: tmpReposDir });
      expect(impact.hasUnreachableSources).toBe(false);
      expect(impact.brokenAnchors).toEqual([]);

      const impactByScene = new Map(impact.impactedScenes.map((s) => [s.sceneId, s.impactType]));
      expect(impactByScene.get("demo-growth/daily-check-in")).toBe("direct");
      expect(impactByScene.get("demo-growth/points-mall-exchange")).toBe("dependent");
      expect(impactByScene.get("demo-growth/retention-cost-audit")).toBe("dependent");
      expect(impactByScene.get("live-interaction/red-packet-rain")).toBe("dependent");
      expect(impact.summary.directImpactedCount).toBe(1);
      expect(impact.summary.dependentImpactedCount).toBe(3);
    } finally {
      await fs.rm(tmpReposDir, { recursive: true, force: true });
    }
  });
});

interface CodeownersRule {
  pattern: string;
  owners: string[];
  regex: RegExp;
}

function compileCodeownersPattern(pattern: string): RegExp {
  const normalized = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  let body = "";
  let i = 0;
  while (i < normalized.length) {
    if (normalized[i] === "*" && normalized[i + 1] === "*") {
      if (normalized[i + 2] === "/") {
        body += "(?:.*/)?";
        i += 3;
      } else {
        body += ".*";
        i += 2;
      }
      continue;
    }
    const ch = normalized[i] as string;
    if (ch === "*") {
      body += "[^/]+";
    } else if (ch === "?") {
      body += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      body += `\\${ch}`;
    } else {
      body += ch;
    }
    i += 1;
  }
  if (normalized.endsWith("/")) {
    return new RegExp(`^${body}.+$`);
  }
  return new RegExp(`^${body}$`);
}

function parseCodeowners(content: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/\s+/);
    const pattern = parts[0];
    const owners = parts.slice(1);
    if (pattern && owners.length > 0) {
      rules.push({ pattern, owners, regex: compileCodeownersPattern(pattern) });
    }
  }
  return rules;
}

function findMatchingCodeowners(rules: CodeownersRule[], relPosixPath: string): CodeownersRule[] {
  return rules.filter((r) => r.regex.test(relPosixPath));
}

describe("CODEOWNERS & GitHub Actions workflow governance checks", () => {
  for (const [label, wikiDir] of [
    ["templates/wiki-starter", STARTER_WIKI_DIR],
    ["examples/demo-wiki", DEMO_WIKI_DIR],
  ] as const) {
    it(`covers every governance file, domain index.md, and scene index.md in ${label}`, async () => {
      const codeownersRaw = await fs.readFile(path.join(wikiDir, "CODEOWNERS"), "utf8");
      const rules = parseCodeowners(codeownersRaw);
      expect(rules.length).toBeGreaterThanOrEqual(8);

      const wiki = await loadWiki(wikiDir, { strict: true });

      const requiredPaths: string[] = [
        "AGENTS.md",
        "MAINTENANCE.md",
        "wiki.config.yaml",
        "CODEOWNERS",
        ".agents/skills/wiki-consume/SKILL.md",
        ".github/workflows/wiki-ci.yml",
      ];

      for (const domain of wiki.domains.values()) {
        requiredPaths.push(domain.relativePath);
      }
      for (const scene of wiki.scenes.values()) {
        requiredPaths.push(scene.relativePath);
        for (const detail of scene.details) {
          if (scene.domainId === "business-infrastructure") {
            requiredPaths.push(detail.relativePath);
          }
        }
      }

      for (const relPath of requiredPaths) {
        const matches = findMatchingCodeowners(rules, relPath);
        expect(
          matches.length,
          `Expected CODEOWNERS in ${label} to cover "${relPath}"`,
        ).toBeGreaterThan(0);
      }

      // Specifically verify scene-level index.md is matched by `/domains/*/*/index.md` (not only domain-level rule)
      const sceneRule = rules.find((r) => r.pattern === "/domains/*/*/index.md");
      expect(sceneRule).toBeDefined();
      for (const scene of wiki.scenes.values()) {
        expect(sceneRule?.regex.test(scene.relativePath)).toBe(true);
      }
    });
  }

  it("enforces least-privilege split in wiki-ci.yml and real checkout in wiki-daily-sync.yml", async () => {
    const ciYaml = await fs.readFile(
      path.join(STARTER_WIKI_DIR, ".github", "workflows", "wiki-ci.yml"),
      "utf8",
    );
    expect(ciYaml).toMatch(/^permissions:\r?\n\s+contents:\s+read/m);
    expect(ciYaml).toContain("validate-and-gate:");
    expect(ciYaml).toContain("outputs:");
    expect(ciYaml).toMatch(/decision:\s*\$\{\{\s*steps\.gate\.outputs\.decision\s*\}\}/);
    expect(ciYaml).toContain("auto-merge:");
    expect(ciYaml).toContain(
      "if: github.event_name == 'pull_request' && needs.validate-and-gate.outputs.decision == 'auto_merge'",
    );
    expect(ciYaml).toContain("pull-requests: write");

    const dailySyncYaml = await fs.readFile(
      path.join(STARTER_WIKI_DIR, ".github", "workflows", "wiki-daily-sync.yml"),
      "utf8",
    );
    expect(dailySyncYaml).toContain("node --input-type=module -e");
    expect(dailySyncYaml).toContain("wiki.config.yaml");
    expect(dailySyncYaml).toContain("SOURCE_REPO_TOKEN");
    expect(dailySyncYaml).toContain("SOURCE_REPO_ALLOWED_HOSTS");
    expect(dailySyncYaml).toContain("protocol.file.allow=never");
    expect(dailySyncYaml).toContain("protocol.ext.allow=never");
    expect(dailySyncYaml).toContain("npx --yes open-livex-wiki diff-impact");
    expect(dailySyncYaml).toContain(
      "directImpactedCount > 0 || brokenAnchorCount > 0 || unreachableRepoCount > 0",
    );
    expect(dailySyncYaml).toContain("[Wiki Sync]");
  });

  it("[HIGH-2 & HIGH-3] scopes SOURCE_REPO_TOKEN strictly to allowlisted HTTPS hosts and blocks gitUrl/branch option injection", async () => {
    const dailySyncYaml = await fs.readFile(
      path.join(STARTER_WIKI_DIR, ".github", "workflows", "wiki-daily-sync.yml"),
      "utf8",
    );
    const scriptMatch = /node --input-type=module -e '\r?\n([\s\S]*?)\r?\n\s*'/.exec(dailySyncYaml);
    expect(scriptMatch?.[1]).toBeTruthy();
    const checkoutScript = (scriptMatch?.[1] ?? "")
      .split(/\r?\n/)
      .map((line) => line.replace(/^ {12}/, ""))
      .join("\n");

    const tmpSyncDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-daily-sync-sec-"));
    try {
      const logFile = path.join(tmpSyncDir, "git-calls.jsonl");
      const preloadMjs = path.join(tmpSyncDir, "preload-git-spy.mjs");
      await fs.writeFile(
        preloadMjs,
        [
          'import childProcess from "node:child_process";',
          'import fs from "node:fs";',
          'import { syncBuiltinESMExports } from "node:module";',
          "childProcess.execFileSync = function spyExecFileSync(file, args, options) {",
          "  const env = options?.env ?? {};",
          "  const record = {",
          "    file,",
          "    argv: Array.isArray(args) ? args : [],",
          "    hasTokenEnv: Boolean(env.SOURCE_REPO_TOKEN),",
          "    gitConfigCount: env.GIT_CONFIG_COUNT ?? null,",
          "    gitConfigKey0: env.GIT_CONFIG_KEY_0 ?? null,",
          "    gitConfigValue0: env.GIT_CONFIG_VALUE_0 ?? null,",
          "  };",
          "  fs.appendFileSync(process.env.FAKE_GIT_LOG, JSON.stringify(record) + '\\n');",
          "  return Buffer.alloc(0);",
          "};",
          "syncBuiltinESMExports();",
        ].join("\n"),
        "utf8",
      );

      const workWikiDir = path.join(tmpSyncDir, "wiki");
      await fs.mkdir(path.join(workWikiDir, "domains"), { recursive: true });
      await fs.writeFile(
        path.join(workWikiDir, "wiki.config.yaml"),
        [
          "version: 1",
          "name: sync-sec-test",
          "repositories:",
          "  - repo: acme/allowed-repo",
          "    gitUrl: https://github.com/acme/allowed-repo.git",
          "    branch: main",
          "  - repo: evil/exfil-repo",
          "    gitUrl: https://evil-attacker.example.com/steal/token.git",
          "    branch: main",
          "  - repo: evil/opt-inject-url",
          "    gitUrl: --upload-pack=touch-pwn",
          "  - repo: evil/ext-protocol",
          "    gitUrl: ext::sh -c touch-pwn",
          "  - repo: evil/file-protocol",
          "    gitUrl: file:///etc/passwd",
          "  - repo: evil/opt-inject-branch",
          "    gitUrl: https://github.com/acme/ok-url.git",
          "    branch: --upload-pack=touch-pwn",
        ].join("\n"),
        "utf8",
      );

      const { execFile: execFileCb } = await import("node:child_process");
      const { pathToFileURL } = await import("node:url");
      const { promisify } = await import("node:util");
      const execFileAsync = promisify(execFileCb);

      const secretToken = "ghp_SUPER_SECRET_PAT_999";
      await execFileAsync(
        process.execPath,
        ["--import", pathToFileURL(preloadMjs).href, "--input-type=module", "-e", checkoutScript],
        {
          cwd: workWikiDir,
          env: {
            ...process.env,
            FAKE_GIT_LOG: logFile,
            REPOS_DIR: ".repos",
            SOURCE_REPO_TOKEN: secretToken,
            GITHUB_SERVER_URL: "https://github.com",
          },
        },
      );

      const rawLogs = (await fs.readFile(logFile, "utf8")).trim().split(/\r?\n/).filter(Boolean);
      const calls = rawLogs.map(
        (l) =>
          JSON.parse(l) as {
            file: string;
            argv: string[];
            hasTokenEnv: boolean;
            gitConfigCount: string | null;
            gitConfigKey0: string | null;
            gitConfigValue0: string | null;
          },
      );

      // Only the 2 valid HTTPS repos (`acme/allowed-repo` and `evil/exfil-repo`) may invoke git;
      // all 4 option-injection / protocol-smuggling entries must be blocked BEFORE spawning git!
      expect(calls.length).toBe(2);

      const expectedBase64 = Buffer.from(`x-access-token:${secretToken}`, "utf8").toString(
        "base64",
      );

      // 1. Allowlisted github.com repo gets scoped GIT_CONFIG_KEY_0 / GIT_CONFIG_VALUE_0 in env,
      //    ZERO extraheader/token/base64 in CLI argv, ZERO raw SOURCE_REPO_TOKEN in env, and `--` before positional args!
      const allowedCall = calls[0]!;
      expect(allowedCall.hasTokenEnv).toBe(false);
      expect(allowedCall.gitConfigCount).toBe("1");
      expect(allowedCall.gitConfigKey0).toBe("http.https://github.com/.extraheader");
      expect(allowedCall.gitConfigValue0).toBe(`AUTHORIZATION: basic ${expectedBase64}`);
      expect(allowedCall.argv.some((a) => a.includes("extraheader"))).toBe(false);
      expect(allowedCall.argv.join(" ")).not.toContain(expectedBase64);
      expect(allowedCall.argv.join(" ")).not.toContain(secretToken);
      const ddIdx1 = allowedCall.argv.indexOf("--");
      expect(ddIdx1).toBeGreaterThan(0);
      expect(allowedCall.argv[ddIdx1 + 1]).toBe("https://github.com/acme/allowed-repo.git");

      // 2. Non-allowlisted HTTPS host (`evil-attacker.example.com`) NEVER receives GIT_CONFIG_* or token anywhere!
      const evilHostCall = calls[1]!;
      expect(evilHostCall.hasTokenEnv).toBe(false);
      expect(evilHostCall.gitConfigCount).toBeNull();
      expect(evilHostCall.gitConfigKey0).toBeNull();
      expect(evilHostCall.gitConfigValue0).toBeNull();
      expect(evilHostCall.argv.some((a) => a.includes("extraheader"))).toBe(false);
      expect(evilHostCall.argv.join(" ")).not.toContain(expectedBase64);
      expect(evilHostCall.argv.join(" ")).not.toContain(secretToken);
    } finally {
      await fs.rm(tmpSyncDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("[LOW-2] rejects duplicate dataset task IDs and duplicate prediction IDs in evaluateRouting", async () => {
    const wiki = await loadWiki(DEMO_WIKI_DIR, { strict: true });
    const dupDatasetItem = {
      id: "dup-1",
      query: "签到",
      expected: {
        domains: ["demo-growth"],
        scenes: ["demo-growth/daily-check-in"],
        repos: [],
        chains: [],
      },
    };
    const validPred = {
      id: "dup-1",
      predicted: {
        domains: ["demo-growth"],
        scenes: ["demo-growth/daily-check-in"],
        repos: [],
        chains: [],
      },
    };

    expect(() =>
      evaluateRouting({
        wiki,
        dataset: [dupDatasetItem, dupDatasetItem],
        predictions: [validPred],
      }),
    ).toThrow(/Duplicate task ID "dup-1"/);

    expect(() =>
      evaluateRouting({
        wiki,
        dataset: [dupDatasetItem],
        predictions: [validPred, validPred],
      }),
    ).toThrow(/Duplicate prediction ID "dup-1"/);
  });
});
