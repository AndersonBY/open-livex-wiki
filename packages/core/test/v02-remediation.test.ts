import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import * as BrowserEntry from "../src/browser.js";
import {
  analyzeDiffImpact,
  buildGraphData,
  containsSymbol,
  evaluateGovernanceGate,
  FreshnessStatusSchema,
  GraphDataSchema,
  getRelations,
  loadWiki,
  parseFrontmatterMarkdown,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

const GIT_TEST_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Core v0.2 Test",
  GIT_AUTHOR_EMAIL: "v02@open-livex-wiki.local",
  GIT_COMMITTER_NAME: "Core v0.2 Test",
  GIT_COMMITTER_EMAIL: "v02@open-livex-wiki.local",
};

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await execFileAsync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    env: GIT_TEST_ENV,
  });
  return res.stdout.trim();
}

async function initGitRepo(repoDir: string): Promise<void> {
  await fs.mkdir(repoDir, { recursive: true });
  await git(repoDir, ["init", "-b", "main"]);
}

async function writeAndCommit(
  repoDir: string,
  files: Record<string, string>,
  message: string,
): Promise<string> {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, content, "utf8");
  }
  await git(repoDir, ["add", "-A"]);
  await git(repoDir, ["commit", "-m", message]);
  return git(repoDir, ["rev-parse", "HEAD"]);
}

function makeValidSceneBody(title = "测试场景", pending = "无"): string {
  return [
    "",
    "## 1. 业务背景",
    "",
    `${title} 业务背景。`,
    "",
    "## 2. 变更历史",
    "",
    "- 2026-11-30: 初始化",
    "",
    "## 3. 链路详解",
    "",
    "### 核心链路：mtop.example.demo.execute",
    "",
    "L1 -> L2 -> L3 -> L4",
    "",
    "## 4. 待确认项",
    "",
    pending,
    "",
  ].join("\n");
}

describe("v0.2 Remediation — B-1 & B-2: Safe Zero-Cache YAML Frontmatter Parser", () => {
  it("blocks prototype pollution (__proto__, constructor, prototype) and supports BOM, CRLF, and empty frontmatter", () => {
    const maliciousRaw = [
      "\uFEFF---",
      "schema: domain-index/v1",
      "domainId: safe-domain",
      "title: Safe Title",
      "__proto__:",
      '  polluted: "yes"',
      "constructor:",
      "  prototype:",
      '    pwned: "yes"',
      "nested:",
      "  __proto__:",
      '    nestedPolluted: "yes"',
      "  keep: 42",
      "---",
      "# Body Content",
    ].join("\r\n");

    const parsed = parseFrontmatterMarkdown(maliciousRaw);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).pwned).toBeUndefined();
    expect(({} as Record<string, unknown>).nestedPolluted).toBeUndefined();

    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.data.domainId).toBe("safe-domain");
    expect((parsed.data.nested as Record<string, unknown>).keep).toBe(42);
    expect(Object.getOwnPropertyNames(parsed.data)).not.toContain("__proto__");
    expect(Object.getOwnPropertyNames(parsed.data)).not.toContain("constructor");
    expect(Object.getOwnPropertyNames(parsed.data)).not.toContain("prototype");
    expect(Object.getOwnPropertyNames(parsed.data.nested as Record<string, unknown>)).not.toContain(
      "__proto__",
    );
    expect(parsed.content).toBe("# Body Content");

    // Empty frontmatter with LF, CRLF, and `...` closing delimiter
    const emptyLf = parseFrontmatterMarkdown("---\n---\nHello");
    expect(emptyLf).toEqual({ data: {}, content: "Hello", hasFrontmatter: true });

    const emptyCrlf = parseFrontmatterMarkdown("\uFEFF---\r\n\r\n...\r\nWorld");
    expect(emptyCrlf).toEqual({ data: {}, content: "World", hasFrontmatter: true });

    // No frontmatter
    const noFm = parseFrontmatterMarkdown("\uFEFF# Pure Markdown\n\n---\nRule below.");
    expect(noFm.hasFrontmatter).toBe(false);
    expect(noFm.data).toEqual({});
    expect(noFm.content).toBe("# Pure Markdown\n\n---\nRule below.");

    // Unclosed frontmatter & duplicate YAML keys fail deterministically
    expect(() => parseFrontmatterMarkdown("---\ntitle: Missing Close\n")).toThrow(
      /Unclosed YAML frontmatter/,
    );
    expect(() => parseFrontmatterMarkdown("---\ntitle: A\ntitle: B\n---\n")).toThrow();
  });

  it("maintains flat memory with zero global cache retention across 500 iterations", async () => {
    const pkgJsonRaw = await fs.readFile(
      path.resolve(import.meta.dirname, "../package.json"),
      "utf8",
    );
    const pkgJson = JSON.parse(pkgJsonRaw) as { dependencies?: Record<string, string> };
    expect(pkgJson.dependencies?.["gray-matter"]).toBeUndefined();

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-mem-stability-"));
    try {
      await fs.mkdir(path.join(tmpDir, "domains", "demo-growth", "daily-check-in"), {
        recursive: true,
      });
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: mem-wiki\n", "utf8");
      await fs.writeFile(
        path.join(tmpDir, "domains", "demo-growth", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: demo-growth\ntitle: Growth\naliases: []\nsummary: Growth\nmaintainers: ["@a"]\n---\n\n## 域身份与边界\n\nBoundary.\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "demo-growth", "daily-check-in", "index.md"),
        `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: CheckIn\naliases: []\nsummary: CheckIn\nmaintainers: ["@a"]\nconfidence: 0.95\ndependsOn: []\nrepositories: []\n---\n${makeValidSceneBody()}`,
        "utf8",
      );

      const padding = "x".repeat(16 * 1024);
      // Warmup
      for (let i = 0; i < 10; i++) {
        parseFrontmatterMarkdown(`---\ntitle: warmup-${i}\n---\n${padding}`);
      }
      if (global.gc) {
        global.gc();
      }
      const baselineHeap = process.memoryUsage().heapUsed;

      // 500 unique 16KB documents (~8MB raw strings if retained in a global cache) + 50 loadWiki calls
      for (let i = 0; i < 500; i++) {
        const res = parseFrontmatterMarkdown(
          `---\nschema: scene-index/v1\niter: ${i}\n---\n${padding}-${i}`,
        );
        expect(res.data.iter).toBe(i);
        if (i % 10 === 0) {
          const wiki = await loadWiki(tmpDir, { strict: true });
          expect(wiki.scenes.size).toBe(1);
        }
      }

      if (global.gc) {
        global.gc();
      }
      const afterHeap = process.memoryUsage().heapUsed;
      const heapDeltaMb = (afterHeap - baselineHeap) / (1024 * 1024);
      expect(heapDeltaMb).toBeLessThan(35);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("v0.2 Remediation — A-1 & D-4: Governance Gate Config Lock & Empty Diff", () => {
  it("prevents candidate PR from tampering with wiki.config.yaml to bypass confidence gate and returns auto_merge on empty diff", async () => {
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-gate-tamper-"));
    try {
      await initGitRepo(wikiDir);

      const baseSha = await writeAndCommit(
        wikiDir,
        {
          "wiki.config.yaml": [
            "version: 1",
            "name: secure-wiki",
            "domainsDir: domains",
            "infrastructureDomains:",
            "  - business-infrastructure",
            "governance:",
            "  autoMergeMinConfidence: 0.9",
            "  requireZeroPendingForAutoMerge: true",
            "",
          ].join("\n"),
          "AGENTS.md": "# Contract\n",
          "MAINTENANCE.md": "# Maintenance\n",
          CODEOWNERS: "* @maintainers\n",
          "domains/demo-growth/index.md": `---\nschema: domain-index/v1\ndomainId: demo-growth\ntitle: Growth\naliases: []\nsummary: Growth\nmaintainers: ["@owner"]\n---\n\n## 域身份与边界\n\nBoundary.\n`,
          "domains/demo-growth/daily-check-in/index.md": `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: Daily CheckIn\naliases: []\nsummary: Summary\nmaintainers: ["@owner"]\nconfidence: 0.95\ndependsOn: []\nrepositories: []\n---\n${makeValidSceneBody()}`,
        },
        "chore: baseline wiki with 0.9 confidence gate",
      );

      // [D-4] Empty diff test: baseRef === headRef -> decision MUST be `auto_merge`
      const emptySameRefGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: baseSha,
        headRef: baseSha,
        strict: true,
      });
      expect(emptySameRefGate.decision).toBe("auto_merge");
      expect(emptySameRefGate.changedFiles).toEqual([]);
      expect(emptySameRefGate.reasons).toContain(
        "No wiki files changed between baseRef and headRef",
      );

      // Also test an empty Git commit (`baseSha !== emptyCommitSha`, zero changed files)
      await git(wikiDir, ["commit", "--allow-empty", "-m", "chore: empty ci trigger"]);
      const emptyCommitSha = await git(wikiDir, ["rev-parse", "HEAD"]);
      const emptyCommitGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: baseSha,
        headRef: emptyCommitSha,
      });
      expect(emptyCommitGate.decision).toBe("auto_merge");
      expect(emptyCommitGate.reasons).toContain(
        "No wiki files changed between baseRef and headRef",
      );

      // [A-1] Config-tampering attack: single commit lowers `autoMergeMinConfidence: 0.1` AND submits `confidence: 0.3` scene!
      const attackSha = await writeAndCommit(
        wikiDir,
        {
          "wiki.config.yaml": [
            "version: 1",
            "name: secure-wiki",
            "domainsDir: domains",
            "infrastructureDomains: []",
            "governance:",
            "  autoMergeMinConfidence: 0.1",
            "  requireZeroPendingForAutoMerge: false",
            "",
          ].join("\n"),
          "domains/demo-growth/daily-check-in/index.md": `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: Tampered Low Confidence Scene\naliases: []\nsummary: Summary\nmaintainers: ["@owner"]\nconfidence: 0.3\ndependsOn: []\nrepositories: []\n---\n${makeValidSceneBody("Tampered", "- 未核实的猜测结论")}`,
        },
        "attack: lower autoMergeMinConfidence to 0.1 and push 0.3 scene",
      );

      const attackGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: baseSha,
        headRef: attackSha,
      });
      expect(attackGate.decision).toBe("maintainer_review");
      expect(attackGate.decision).not.toBe("auto_merge");
      // Must catch BOTH the governance config edit AND the baseline 0.9 threshold + baseline zero-pending rule!
      expect(
        attackGate.reasons.some(
          (r) =>
            r.includes("Governance/configuration file change") && r.includes("wiki.config.yaml"),
        ),
      ).toBe(true);
      expect(
        attackGate.reasons.some((r) =>
          r.includes(
            'Scene "demo-growth/daily-check-in" confidence (0.3) is below auto-merge threshold (0.9)',
          ),
        ),
      ).toBe(true);
      expect(attackGate.reasons.some((r) => r.includes("Pending Confirmations"))).toBe(true);

      // Verify MAINTENANCE.md, .github/**, and .agents/** always trigger maintainer_review
      const cleanResetSha = await writeAndCommit(
        wikiDir,
        {
          "wiki.config.yaml": [
            "version: 1",
            "name: secure-wiki",
            "domainsDir: domains",
            "infrastructureDomains:",
            "  - business-infrastructure",
            "governance:",
            "  autoMergeMinConfidence: 0.9",
            "  requireZeroPendingForAutoMerge: true",
            "",
          ].join("\n"),
          "domains/demo-growth/daily-check-in/index.md": `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: Daily CheckIn\naliases: []\nsummary: Summary\nmaintainers: ["@owner"]\nconfidence: 0.95\ndependsOn: []\nrepositories: []\n---\n${makeValidSceneBody()}`,
        },
        "chore: restore clean baseline",
      );

      for (const protectedPath of [
        "MAINTENANCE.md",
        ".github/workflows/wiki-ci.yml",
        ".agents/skills/wiki-consume/SKILL.md",
      ]) {
        const prevSha = await git(wikiDir, ["rev-parse", "HEAD"]);
        const nextSha = await writeAndCommit(
          wikiDir,
          { [protectedPath]: `# Updated ${protectedPath}\n` },
          `chore: touch ${protectedPath}`,
        );
        const gateRes = await evaluateGovernanceGate(wikiDir, {
          baseRef: prevSha === attackSha ? cleanResetSha : prevSha,
          headRef: nextSha,
        });
        expect(gateRes.decision).toBe("maintainer_review");
        expect(
          gateRes.reasons.some(
            (r) => r.includes("Governance/configuration file change") && r.includes(protectedPath),
          ),
        ).toBe(true);
      }
    } finally {
      await fs.rm(wikiDir, { recursive: true, force: true });
    }
  });
});

describe("v0.2 Remediation — D-2: containsSymbol Scoped Owner#member & Comment/String Stripping", () => {
  it("rejects unrelated top-level functions, comments, and strings while matching real class/interface/type/const members", () => {
    // False positive regression: empty class + unrelated top-level function MUST return false!
    const unrelatedTopLevel = `
      export class DemoConfig {}
      export function initBiz() {
        return true;
      }
    `;
    expect(containsSymbol(unrelatedTopLevel, "DemoConfig#initBiz")).toBe(false);
    expect(containsSymbol(unrelatedTopLevel, "DemoConfig.initBiz")).toBe(false);
    expect(containsSymbol(unrelatedTopLevel, "initBiz")).toBe(true);

    // Value declaration without object body + unrelated function MUST return false
    const scalarConst = `
      export const DemoConfig = "prod"
      export function initBiz() {}
    `;
    expect(containsSymbol(scalarConst, "DemoConfig#initBiz")).toBe(false);

    // Commented-out dead code and string literals MUST return false
    const commentedAndStringNoise = `
      // export function initBiz() {}
      /*
       * class DemoConfig {
       *   async initBiz() {}
       * }
       */
      export class DemoConfig {
        // async initBiz() {}
        private label = "DemoConfig#initBiz";
        private tpl = \`initBiz() { fake }\`;
      }
    `;
    expect(containsSymbol(commentedAndStringNoise, "initBiz")).toBe(false);
    expect(containsSymbol(commentedAndStringNoise, "DemoConfig#initBiz")).toBe(false);
    expect(containsSymbol(commentedAndStringNoise, "DemoConfig")).toBe(true);

    // Real async method inside class (with nested braces and strings containing braces) -> true
    const realClassMethod = `
      export class DemoConfig<T extends { appId: string }> {
        private prefix = "{ not a closing brace";
        async initBiz(ctx: T): Promise<boolean> {
          if (ctx.appId) {
            return true;
          }
          return false;
        }
      }
    `;
    expect(containsSymbol(realClassMethod, "DemoConfig#initBiz")).toBe(true);
    expect(containsSymbol(realClassMethod, "DemoConfig.initBiz")).toBe(true);

    // Interface, type alias, and const object namespace declarations -> true
    expect(
      containsSymbol(
        "export interface DemoConfig {\n  initBiz(id: string): void;\n}",
        "DemoConfig#initBiz",
      ),
    ).toBe(true);
    expect(
      containsSymbol(
        "export type DemoConfig = {\n  readonly initBiz: () => void;\n};",
        "DemoConfig#initBiz",
      ),
    ).toBe(true);
    expect(
      containsSymbol(
        "export const DemoConfig = {\n  initBiz(id: string) { return id; },\n};",
        "DemoConfig.initBiz",
      ),
    ).toBe(true);
  });
});

describe("v0.2 Remediation — D-1, G-3 & Extra-3: 500-Scene O(1) Reverse Graph, Browser Subpath & freshnessStatus", () => {
  it("completes 500-scene reverse traversal in < 50ms and populates precomputed reverseDependencies", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-perf-500-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");
      const repoDir = path.join(reposDir, "core-monolith");

      await initGitRepo(repoDir);
      const baseSha = await writeAndCommit(
        repoDir,
        {
          "src/shared/ConfigSdk.ts": "export class ConfigSdk { static init() {} }\n",
          "src/biz/BizService.ts": "export function runBiz() {}\n",
        },
        "feat: initial commit",
      );
      await writeAndCommit(
        repoDir,
        {
          "src/shared/ConfigSdk.ts":
            "export class ConfigSdk { static init(v = 2) { return v; } }\n",
        },
        "feat: update shared ConfigSdk",
      );

      await fs.mkdir(path.join(wikiDir, "domains", "business-infrastructure", "config-sdk"), {
        recursive: true,
      });
      await fs.mkdir(path.join(wikiDir, "domains", "mega-domain"), { recursive: true });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        "version: 1\nname: perf-500-wiki\ndomainsDir: domains\ninfrastructureDomains:\n  - business-infrastructure\n",
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "business-infrastructure", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: business-infrastructure\ntitle: Infra\naliases: []\nsummary: Infra\nmaintainers: ["@infra"]\n---\n\n## 域身份与边界\n\nInfra.\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "mega-domain", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: mega-domain\ntitle: Mega\naliases: []\nsummary: Mega\nmaintainers: ["@mega"]\n---\n\n## 域身份与边界\n\nMega.\n`,
        "utf8",
      );

      // Shared infra node watched on `src/shared/**` (impacted by commit 2!)
      await fs.writeFile(
        path.join(wikiDir, "domains", "business-infrastructure", "config-sdk", "index.md"),
        `---\nschema: infrastructure-index/v1\nsceneId: config-sdk\ntitle: Config SDK\naliases: []\nsummary: Shared SDK\nmaintainers: ["@infra"]\nrepositories:\n  - repo: acme/core-monolith\n    gitUrl: https://example.com/acme/core-monolith.git\n    commitId: ${baseSha}\n    paths:\n      - "src/shared/**"\n---\n\n## 适用场景\n\nShared.\n`,
        "utf8",
      );

      // Create 499 downstream scenes (total 500 scenes!) in parallel batches
      const sceneIndexes = Array.from({ length: 499 }, (_, idx) => idx);
      await Promise.all(
        sceneIndexes.map(async (idx) => {
          const sceneId = `scene-${String(idx + 1).padStart(4, "0")}`;
          const prevSceneId =
            idx > 0 ? `mega-domain/scene-${String(idx).padStart(4, "0")}` : undefined;
          const deps = [
            "business-infrastructure/config-sdk",
            ...(prevSceneId ? [prevSceneId] : []),
          ];
          const dir = path.join(wikiDir, "domains", "mega-domain", sceneId);
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(
            path.join(dir, "index.md"),
            `---\nschema: scene-index/v1\nsceneId: ${sceneId}\ntitle: Scene ${idx + 1}\naliases: []\nsummary: Scene ${idx + 1}\nmaintainers: ["@mega"]\nconfidence: 0.95\ndependsOn:\n${deps.map((d) => `  - ${d}`).join("\n")}\nrepositories:\n  - repo: acme/core-monolith\n    gitUrl: https://example.com/acme/core-monolith.git\n    commitId: ${baseSha}\n    paths:\n      - "src/biz/**"\n---\n${makeValidSceneBody(`Scene ${idx + 1}`)}`,
            "utf8",
          );
        }),
      );

      const wiki = await loadWiki(wikiDir, { strict: true });
      expect(wiki.scenes.size).toBe(500);
      expect(wiki.reverseDependencies.get("business-infrastructure/config-sdk")).toHaveLength(499);

      // Measure 500-scene getRelations reverse + transitive lookup (< 50ms, typically < 5ms)
      const relationTimes = Array.from({ length: 3 }, () => {
        const tRelStart = performance.now();
        const rel = getRelations(wiki, "business-infrastructure/config-sdk", {
          direction: "dependents",
          depth: 2,
        });
        for (let i = 1; i <= 50; i++) {
          getRelations(wiki, `mega-domain/scene-${String(i).padStart(4, "0")}`, {
            direction: "both",
            depth: 2,
          });
        }
        const relElapsedMs = performance.now() - tRelStart;
        expect(rel.dependents).toHaveLength(499);
        return relElapsedMs;
      });
      expect(Math.min(...relationTimes)).toBeLessThan(50);

      // Verify analyzeDiffImpact propagates to all 499 dependents cleanly using O(1) reverseDependencies
      const impact = await analyzeDiffImpact(wiki, { reposDir });
      expect(impact.summary.directImpactedCount).toBe(1);
      expect(impact.summary.dependentImpactedCount).toBe(499);

      // Also verify pure reverse-propagation + graph build over 500 scenes runs in < 50ms
      const graphTimes = Array.from({ length: 3 }, () => {
        const tGraphStart = performance.now();
        const graph = buildGraphData(wiki, {
          includeMarkdown: false,
          verifiedAgainstRepos: true,
          staleSceneIds: ["business-infrastructure/config-sdk"],
        });
        const graphElapsedMs = performance.now() - tGraphStart;
        expect(graph.stats.totalNodes).toBe(502);
        return graphElapsedMs;
      });
      expect(Math.min(...graphTimes)).toBeLessThan(50);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("exposes browser-safe @open-livex-wiki/core/browser with zero node:* imports and accurate freshnessStatus", async () => {
    expect(BrowserEntry.toPosixPath("a\\b\\c")).toBe("a/b/c");
    expect(BrowserEntry.FreshnessStatusSchema).toBe(FreshnessStatusSchema);
    expect(BrowserEntry.GraphDataSchema).toBe(GraphDataSchema);
    // Node-only functions must NOT exist on browser entrypoint
    expect("loadWiki" in BrowserEntry).toBe(false);
    expect("evaluateGovernanceGate" in BrowserEntry).toBe(false);
    expect("analyzeDiffImpact" in BrowserEntry).toBe(false);

    // Inspect compiled dist/browser.js (and src/browser.ts + transitive modules) for zero `node:` imports
    const distBrowserPath = path.resolve(import.meta.dirname, "../dist/browser.js");
    const browserSourceFiles = [
      path.resolve(import.meta.dirname, "../src/browser.ts"),
      path.resolve(import.meta.dirname, "../src/schemas.ts"),
      path.resolve(import.meta.dirname, "../src/types.ts"),
      path.resolve(import.meta.dirname, "../src/utils.ts"),
      distBrowserPath,
    ];
    for (const filePath of browserSourceFiles) {
      const text = await fs.readFile(filePath, "utf8");
      expect(text).not.toMatch(/from\s+["']node:/);
      expect(text).not.toMatch(/import\s*\(\s*["']node:/);
      expect(text).not.toMatch(/from\s+["'](?:fs|path|child_process|os|util)["']/);
    }

    // Verify freshnessStatus ("stale" | "fresh" | "unverified") alongside backward-compatible `stale: boolean`
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-freshness-"));
    try {
      await fs.mkdir(path.join(tmpDir, "domains", "demo-growth", "scene-a"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "domains", "demo-growth", "scene-b"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: freshness-wiki\n", "utf8");
      await fs.writeFile(
        path.join(tmpDir, "domains", "demo-growth", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: demo-growth\ntitle: Growth\naliases: []\nsummary: Growth\nmaintainers: ["@a"]\n---\n\n## 域身份与边界\n\nBoundary.\n`,
        "utf8",
      );
      for (const s of ["scene-a", "scene-b"]) {
        await fs.writeFile(
          path.join(tmpDir, "domains", "demo-growth", s, "index.md"),
          `---\nschema: scene-index/v1\nsceneId: ${s}\ntitle: ${s}\naliases: []\nsummary: ${s}\nmaintainers: ["@a"]\nconfidence: 0.95\ndependsOn: []\nrepositories: []\n---\n${makeValidSceneBody(s)}`,
          "utf8",
        );
      }

      const wiki = await loadWiki(tmpDir, { strict: true });

      // 1. Default / unverified build (verifiedAgainstRepos omitted)
      const unverifiedGraph = buildGraphData(wiki, {
        staleSceneIds: ["demo-growth/scene-a"],
      });
      const unverifiedDomain = unverifiedGraph.nodes.find((n) => n.id === "demo-growth");
      const unverifiedSceneA = unverifiedGraph.nodes.find((n) => n.id === "demo-growth/scene-a");
      const unverifiedSceneB = unverifiedGraph.nodes.find((n) => n.id === "demo-growth/scene-b");
      expect(unverifiedDomain?.freshnessStatus).toBeUndefined();
      expect(unverifiedSceneA?.stale).toBe(true);
      expect(unverifiedSceneA?.freshnessStatus).toBe("stale");
      expect(unverifiedSceneB?.stale).toBe(false);
      expect(unverifiedSceneB?.freshnessStatus).toBe("unverified");

      // 2. Repo-verified build (verifiedAgainstRepos: true)
      const verifiedGraph = buildGraphData(wiki, {
        verifiedAgainstRepos: true,
        staleSceneIds: ["demo-growth/scene-a"],
      });
      const verifiedSceneA = verifiedGraph.nodes.find((n) => n.id === "demo-growth/scene-a");
      const verifiedSceneB = verifiedGraph.nodes.find((n) => n.id === "demo-growth/scene-b");
      expect(verifiedSceneA?.stale).toBe(true);
      expect(verifiedSceneA?.freshnessStatus).toBe("stale");
      expect(verifiedSceneB?.stale).toBe(false);
      expect(verifiedSceneB?.freshnessStatus).toBe("fresh");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
