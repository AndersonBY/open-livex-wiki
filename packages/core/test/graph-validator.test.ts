import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  buildGraphData,
  discoverDomains,
  discoverScenes,
  GraphDataSchema,
  getRelations,
  loadWiki,
  validateWiki,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

const GIT_TEST_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Core Test Bot",
  GIT_AUTHOR_EMAIL: "test@open-livex-wiki.local",
  GIT_COMMITTER_NAME: "Core Test Bot",
  GIT_COMMITTER_EMAIL: "test@open-livex-wiki.local",
};

async function createSampleWiki(rootDir: string): Promise<void> {
  await fs.writeFile(
    path.join(rootDir, "wiki.config.yaml"),
    `version: 1\nname: graph-validator-wiki\ndomainsDir: domains\ninfrastructureDomains:\n  - business-infrastructure\n`,
    "utf8",
  );

  // Domain 1: business-infrastructure
  const infraDir = path.join(rootDir, "domains", "business-infrastructure");
  await fs.mkdir(path.join(infraDir, "demo-config-sdk"), { recursive: true });
  await fs.mkdir(path.join(infraDir, "experiment-ab-sdk"), { recursive: true });

  await fs.writeFile(
    path.join(infraDir, "index.md"),
    `---\nschema: domain-index/v1\ndomainId: business-infrastructure\ntitle: 业务基建域\naliases: [基建, 公共组件]\nsummary: 跨业务共享配置与实验 SDK\nmaintainers: ["@infra"]\n---\n\n## 域身份与边界\n\n负责跨业务基础设施 SDK 知识沉淀。\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(infraDir, "demo-config-sdk", "index.md"),
    `---\nschema: infrastructure-index/v1\nsceneId: demo-config-sdk\ntitle: 示例配置接入\naliases: [配置中心, DemoConfig]\nsummary: 统一动态配置初始化与读取 SDK\nmaintainers: ["@infra"]\n---\n\n## 适用场景\n\n配置接入说明。\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(infraDir, "demo-config-sdk", "initBiz.md"),
    `# initBiz\n\n注册业务配置空间。\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(infraDir, "experiment-ab-sdk", "index.md"),
    `---\nschema: infrastructure-index/v1\nsceneId: experiment-ab-sdk\ntitle: AB实验分流接入\naliases: [AB实验, 分流SDK]\nsummary: 服务端实验分桶与参数读取\nmaintainers: ["@infra"]\n---\n\n## 适用场景\n\nAB 实验接入规范。\n`,
    "utf8",
  );

  // Domain 2: demo-growth
  const growthDir = path.join(rootDir, "domains", "demo-growth");
  await fs.mkdir(path.join(growthDir, "daily-check-in"), { recursive: true });
  await fs.mkdir(path.join(growthDir, "points-mall-exchange"), { recursive: true });

  await fs.writeFile(
    path.join(growthDir, "index.md"),
    `---\nschema: domain-index/v1\ndomainId: demo-growth\ntitle: 示例互动增长\naliases: [互动增长, 签到积分]\nsummary: 签到与积分商城增长闭环\nmaintainers: ["@growth"]\n---\n\n## 域身份与边界\n\n负责日常签到与积分消耗闭环。\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(growthDir, "daily-check-in", "index.md"),
    `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: 签到领积分\naliases: [每日签到, 连续签到, 补签卡]\nsummary: 用户每日签到获取积分奖励\nmaintainers: ["@growth"]\nconfidence: 0.9\nconfidenceBreakdown:\n  architecture: 0.95\n  chain: 0.9\n  config: 0.92\n  experiment: 0.9\ndependsOn:\n  - business-infrastructure/demo-config-sdk\n  - business-infrastructure/experiment-ab-sdk\nrepositories:\n  - repo: demo-team/demo-app-server\n    gitUrl: https://example.com/demo-team/demo-app-server.git\n    commitId: 0123456789abcdef0123456789abcdef01234567\n---\n\n## 1. 业务背景\n\n签到玩法背景。\n\n## 2. 变更历史\n\n- 2026-11-30: 初始化\n\n## 3. 链路详解\n\n### 每日签到执行：mtop.example.checkin.do\n\nL1 -> L2 -> L3 -> L4\n\n## 4. 待确认项\n\n无\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(growthDir, "points-mall-exchange", "index.md"),
    `---\nschema: scene-index/v1\nsceneId: points-mall-exchange\ntitle: 积分商城兑换\naliases: [积分兑换, 权益兑换]\nsummary: 消耗签到积分兑换优惠券或实物奖品\nmaintainers: ["@growth"]\nconfidence: 0.92\ndependsOn:\n  - demo-growth/daily-check-in\n  - business-infrastructure/demo-config-sdk\nrepositories:\n  - repo: demo-team/points-mall-service\n    gitUrl: https://example.com/demo-team/points-mall-service.git\n    commitId: fedcba9876543210fedcba9876543210fedcba98\n---\n\n## 1. 业务背景\n\n积分商城背景。\n\n## 2. 变更历史\n\n- 2026-11-30: 初始化\n\n## 3. 链路详解\n\n### 积分兑换提交：mtop.example.points.redeem\n\nL1 -> L2 -> L3 -> L4\n\n## 4. 待确认项\n\n无\n`,
    "utf8",
  );
}

describe("Progressive Discovery, Cycle-Safe Relations, and GraphData Builder", () => {
  it("ranks exact, business-jargon alias, CJK phrase, chain API, and multi-token queries deterministically", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-discover-test-"));
    try {
      await createSampleWiki(tmpDir);
      const wiki = await loadWiki(tmpDir, { strict: true });

      // Level-1 domain discovery catches child scene business jargon ("补签卡")
      const domainsByJargon = discoverDomains(wiki, { query: "补签卡" });
      expect(domainsByJargon.map((d) => d.domainId)).toEqual(["demo-growth"]);

      // Exclude infrastructure domains when requested
      const bizDomainsOnly = discoverDomains(wiki, { includeInfrastructure: false });
      expect(bizDomainsOnly.map((d) => d.domainId)).toEqual(["demo-growth"]);

      // Natural language CJK phrase containing business alias ("排查每日签到积分异常")
      const byCjkPhrase = discoverScenes(wiki, { query: "排查每日签到异常" });
      expect(byCjkPhrase[0]?.id).toBe("demo-growth/daily-check-in");

      // Exact chain API query ranks owning scene #1
      const byChainApi = discoverScenes(wiki, { query: "mtop.example.points.redeem" });
      expect(byChainApi[0]?.id).toBe("demo-growth/points-mall-exchange");

      // Multi-token query ranks scene matching all tokens above partial matches
      const multiToken = discoverScenes(wiki, { query: "签到 mtop.example.checkin.do" });
      expect(multiToken[0]?.id).toBe("demo-growth/daily-check-in");

      // Filter by kind
      const infraScenes = discoverScenes(wiki, { kind: "infrastructure" });
      expect(infraScenes.map((s) => s.id)).toEqual([
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/experiment-ab-sdk",
      ]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("traverses relations with depth limits, caller visited set, dangling targets, and cycle protection", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-relations-test-"));
    try {
      await createSampleWiki(tmpDir);

      // Add a cycle pair (`cycle-a` <-> `cycle-b`) + dangling target to test cycle & missing target guards
      const cycleADir = path.join(tmpDir, "domains", "demo-growth", "cycle-a");
      const cycleBDir = path.join(tmpDir, "domains", "demo-growth", "cycle-b");
      await fs.mkdir(cycleADir, { recursive: true });
      await fs.mkdir(cycleBDir, { recursive: true });

      const baseBody =
        "\n## 1. 业务背景\nbg\n## 2. 变更历史\nhist\n## 3. 链路详解\n### chain: a.b.c\nbody\n## 4. 待确认项\n无\n";
      await fs.writeFile(
        path.join(cycleADir, "index.md"),
        `---\nschema: scene-index/v1\nsceneId: cycle-a\ntitle: Cycle A\naliases: []\nsummary: A\nmaintainers: ["@a"]\nconfidence: 0.9\ndependsOn:\n  - demo-growth/cycle-b\n  - demo-growth/non-existent-scene\nrepositories: []\n---\n${baseBody}`,
        "utf8",
      );
      await fs.writeFile(
        path.join(cycleBDir, "index.md"),
        `---\nschema: scene-index/v1\nsceneId: cycle-b\ntitle: Cycle B\naliases: []\nsummary: B\nmaintainers: ["@b"]\nconfidence: 0.9\ndependsOn:\n  - demo-growth/cycle-a\nrepositories: []\n---\n${baseBody}`,
        "utf8",
      );

      const wiki = await loadWiki(tmpDir, { strict: false });

      // Transitive depth=2 from points-mall-exchange reaches experiment-ab-sdk via daily-check-in
      const relDepth2 = getRelations(wiki, "demo-growth/points-mall-exchange", {
        direction: "deps",
        depth: 2,
      });
      expect(relDepth2.dependencies.map((d) => d.id).sort()).toEqual([
        "business-infrastructure/demo-config-sdk",
        "business-infrastructure/experiment-ab-sdk",
        "demo-growth/daily-check-in",
      ]);

      // Supplying `visited: ["demo-growth/daily-check-in"]` stops transitive expansion through daily-check-in
      const relWithVisited = getRelations(wiki, "demo-growth/points-mall-exchange", {
        direction: "deps",
        depth: 2,
        visited: ["demo-growth/daily-check-in"],
      });
      expect(relWithVisited.dependencies.map((d) => d.id).sort()).toEqual([
        "business-infrastructure/demo-config-sdk",
        "demo-growth/daily-check-in",
      ]);

      // Cycle & dangling target detection without infinite loop
      const cycleRel = getRelations(wiki, "demo-growth/cycle-a", {
        direction: "both",
        depth: 5,
      });
      expect(
        cycleRel.cycles.some((c) => c.includes("demo-growth/cycle-a -> demo-growth/cycle-b")),
      ).toBe(true);
      expect(cycleRel.danglingTargets).toEqual(["demo-growth/non-existent-scene"]);
      expect(cycleRel.edges.some((e) => e.missingTarget === true)).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("builds schema-valid livex-graph/v1 GraphData with crossDomain edges, dependents, detailPaths, and stale flags", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-graph-test-"));
    try {
      await createSampleWiki(tmpDir);
      const wiki = await loadWiki(tmpDir, { strict: true });

      const graph = buildGraphData(wiki, {
        snapshot: "d76f1b2",
        staleSceneIds: ["demo-growth/daily-check-in"],
        staleReasons: {
          "demo-growth/daily-check-in": "demo-app-server advanced by 2 commits",
        },
      });

      expect(GraphDataSchema.safeParse(graph).success).toBe(true);
      expect(graph.stats).toEqual({
        domainCount: 2,
        sceneCount: 2,
        infrastructureCount: 2,
        dependencyEdgeCount: 4,
        totalNodes: 6,
        totalEdges: 8,
      });

      const configNode = graph.nodes.find(
        (n) => n.id === "business-infrastructure/demo-config-sdk",
      );
      expect(configNode?.dependents).toEqual([
        "demo-growth/daily-check-in",
        "demo-growth/points-mall-exchange",
      ]);
      expect(configNode?.detailPaths).toEqual([
        "domains/business-infrastructure/demo-config-sdk/initBiz.md",
      ]);

      const checkInNode = graph.nodes.find((n) => n.id === "demo-growth/daily-check-in");
      expect(checkInNode?.stale).toBe(true);
      expect(checkInNode?.staleReason).toBe("demo-app-server advanced by 2 commits");

      const crossEdge = graph.edges.find(
        (e) =>
          e.id === "depends_on:demo-growth/daily-check-in->business-infrastructure/demo-config-sdk",
      );
      expect(crossEdge?.crossDomain).toBe(true);

      const intraEdge = graph.edges.find(
        (e) => e.id === "depends_on:demo-growth/points-mall-exchange->demo-growth/daily-check-in",
      );
      expect(intraEdge?.crossDomain).toBe(false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("validateWiki structural checks, cycle severity, and working-tree + bare-repo anchor verification", () => {
  it("reports folder-ID mismatch, missing required sections, self/dangling deps, duplicate aliases, and cycles", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-validator-errors-"));
    try {
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: invalid-wiki\n", "utf8");

      const domDir = path.join(tmpDir, "domains", "demo-growth");
      await fs.mkdir(path.join(domDir, "scene-one"), { recursive: true });
      await fs.mkdir(path.join(domDir, "scene-two"), { recursive: true });

      // Domain missing `域身份与边界` and mismatched domainId
      await fs.writeFile(
        path.join(domDir, "index.md"),
        `---\nschema: domain-index/v1\ndomainId: wrong-domain-id\ntitle: Growth\naliases: [shared-alias]\nsummary: Summary\nmaintainers: ["@owner"]\n---\n\n## 随便一个标题\n`,
        "utf8",
      );

      // Scene 1: missing `3. 链路详解`, self-dependency, dangling dependency, cycle with scene-two, shared alias
      await fs.writeFile(
        path.join(domDir, "scene-one", "index.md"),
        `---\nschema: scene-index/v1\nsceneId: scene-one\ntitle: Scene One\naliases: [dup-alias]\nsummary: One\nmaintainers: ["@owner"]\nconfidence: 0.9\ndependsOn:\n  - demo-growth/scene-one\n  - demo-growth/missing-target\n  - demo-growth/scene-two\nrepositories: []\n---\n\n## 1. 业务背景\nbg\n## 2. 变更历史\nhist\n## 4. 待确认项\n无\n`,
        "utf8",
      );

      // Scene 2: completes cycle back to scene-one + duplicate alias
      await fs.writeFile(
        path.join(domDir, "scene-two", "index.md"),
        `---\nschema: scene-index/v1\nsceneId: scene-two\ntitle: Scene Two\naliases: [dup-alias]\nsummary: Two\nmaintainers: ["@owner"]\nconfidence: 0.9\ndependsOn:\n  - demo-growth/scene-one\nrepositories: []\n---\n\n## 1. Business Background\nbg\n## 2. Change History\nhist\n## 3. Chain Details\n### chain: a.b\nc\n## 4. Pending Confirmations\nNone\n`,
        "utf8",
      );

      const nonStrictRes = await validateWiki(tmpDir, { strict: false });
      expect(nonStrictRes.valid).toBe(false);
      const codes = nonStrictRes.issues.map((i) => i.code);
      expect(codes).toContain("FOLDER_ID_MISMATCH");
      expect(codes).toContain("MISSING_DOMAIN_SECTION");
      expect(codes).toContain("MISSING_SCENE_SECTION");
      expect(codes).toContain("SELF_DEPENDENCY");
      expect(codes).toContain("DANGLING_DEPENDENCY");
      expect(codes).toContain("DUPLICATE_SCENE_ALIAS");
      expect(codes).toContain("DEPENDENCY_CYCLE");

      // Cycle is warning in non-strict mode, promoted to error in strict mode
      expect(nonStrictRes.issues.find((i) => i.code === "DEPENDENCY_CYCLE")?.severity).toBe(
        "warning",
      );
      const strictRes = await validateWiki(tmpDir, { strict: true });
      expect(strictRes.issues.find((i) => i.code === "DEPENDENCY_CYCLE")?.severity).toBe("error");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("verifies code file & symbol anchors against both working-tree Git repos and bare Git repos", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-validator-anchors-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");
      const workRepoDir = path.join(reposDir, "demo-app-server");
      const srcForBareDir = path.join(tmpDir, "src-common-libs");
      const bareRepoDir = path.join(reposDir, "demo-common-libs.git");

      await fs.mkdir(wikiDir, { recursive: true });
      await fs.mkdir(path.join(workRepoDir, "src", "checkin"), { recursive: true });
      await fs.mkdir(path.join(srcForBareDir, "src", "sdk"), { recursive: true });

      // 1. Working-tree Git repo: demo-app-server
      await execFileAsync("git", ["init", "-b", "main"], { cwd: workRepoDir, env: GIT_TEST_ENV });
      await fs.writeFile(
        path.join(workRepoDir, "src", "checkin", "CheckInService.ts"),
        "export class CheckInService {\n  async executeDailyCheckIn() { return true; }\n}\n",
        "utf8",
      );
      await execFileAsync("git", ["add", "."], { cwd: workRepoDir, env: GIT_TEST_ENV });
      const workCommit = await execFileAsync("git", ["commit", "-m", "feat: add CheckInService"], {
        cwd: workRepoDir,
        env: GIT_TEST_ENV,
      });
      expect(workCommit.stdout).toBeTruthy();

      // 2. Source repo cloned into a BARE Git repo: demo-common-libs.git
      await execFileAsync("git", ["init", "-b", "main"], { cwd: srcForBareDir, env: GIT_TEST_ENV });
      await fs.writeFile(
        path.join(srcForBareDir, "src", "sdk", "DemoConfig.ts"),
        "export class DemoConfig {\n  static initBiz(appId: string) { return appId; }\n}\n",
        "utf8",
      );
      await execFileAsync("git", ["add", "."], { cwd: srcForBareDir, env: GIT_TEST_ENV });
      await execFileAsync("git", ["commit", "-m", "feat: add DemoConfig"], {
        cwd: srcForBareDir,
        env: GIT_TEST_ENV,
      });
      await execFileAsync("git", ["clone", "--bare", srcForBareDir, bareRepoDir], {
        cwd: tmpDir,
        env: GIT_TEST_ENV,
      });

      // Create valid wiki referencing anchors in BOTH working-tree repo and bare repo
      await createSampleWiki(wikiDir);
      const checkInPath = path.join(
        wikiDir,
        "domains",
        "demo-growth",
        "daily-check-in",
        "index.md",
      );
      await fs.writeFile(
        checkInPath,
        `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: 签到领积分\naliases: [每日签到]\nsummary: 签到领积分\nmaintainers: ["@growth"]\nconfidence: 0.95\ndependsOn:\n  - business-infrastructure/demo-config-sdk\nrepositories:\n  - repo: demo-team/demo-app-server\n    gitUrl: https://example.com/demo-team/demo-app-server.git\n    commitId: 0123456789abcdef\nanchors:\n  - repo: demo-team/demo-app-server\n    file: src/checkin/CheckInService.ts\n    symbol: executeDailyCheckIn\n    kind: function\n  - repo: demo-team/demo-common-libs\n    file: src/sdk/DemoConfig.ts\n    symbol: DemoConfig#initBiz\n    kind: function\n---\n\n## 1. 业务背景\nbg\n## 2. 变更历史\nhist\n## 3. 链路详解\n### 签到：mtop.example.checkin.do\nbody\n## 4. 待确认项\n无\n`,
        "utf8",
      );

      const cleanCheck = await validateWiki(wikiDir, {
        strict: true,
        checkAnchors: true,
        reposDir,
      });
      expect(cleanCheck.valid).toBe(true);
      expect(cleanCheck.issues).toEqual([]);

      // Now rename `executeDailyCheckIn` -> `executeDailyCheckInV2` to trigger BROKEN_ANCHOR_SYMBOL
      await fs.writeFile(
        path.join(workRepoDir, "src", "checkin", "CheckInService.ts"),
        "export class CheckInService {\n  async executeDailyCheckInV2() { return true; }\n}\n",
        "utf8",
      );

      const brokenSymCheck = await validateWiki(wikiDir, {
        strict: true,
        checkAnchors: true,
        reposDir,
      });
      expect(brokenSymCheck.valid).toBe(false);
      expect(brokenSymCheck.issues.map((i) => i.code)).toContain("BROKEN_ANCHOR_SYMBOL");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails closed on invalid pages.md physical framing and single-source pageCount mismatches", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-pages-val-"));
    try {
      await fs.mkdir(path.join(tmpDir, "domains", "reports", "annual-audit"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: pages-val\n", "utf8");
      await fs.writeFile(
        path.join(tmpDir, "domains", "reports", "index.md"),
        [
          "---",
          "schema: domain-index/v1",
          "domainId: reports",
          "title: Reports",
          "aliases: []",
          "summary: Audited report corpus",
          'maintainers: ["@qa"]',
          "---",
          "# Reports",
          "## Domain Identity & Boundaries",
          "Owns financial reports.",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "reports", "annual-audit", "index.md"),
        [
          "---",
          "schema: scene-index/v1",
          "sceneId: annual-audit",
          "title: Annual Audit",
          "aliases: []",
          "summary: Two-page report",
          'maintainers: ["@qa"]',
          "confidence: 0.95",
          "dependsOn: []",
          "repositories: []",
          "sources:",
          "  - source: reports",
          "    path: annual.pdf",
          "    pageCount: 2",
          "---",
          "# Annual Audit",
          "## 1. Business Background",
          "Audited report.",
          "## 2. Change History",
          "- Initial ingest.",
          "## 3. Chain Details",
          "### Section 1: Summary",
          "See pages.md.",
          "## 4. Pending Confirmations",
          "None.",
        ].join("\n"),
        "utf8",
      );

      const pagesPath = path.join(tmpDir, "domains", "reports", "annual-audit", "pages.md");

      // 1. Missing "(p.N)" framing should fail closed even without strict mode
      await fs.writeFile(
        pagesPath,
        "# Source Pages\n\n## Page 1\n\nFirst page.\n\n## Page 2\n\nSecond page.\n",
        "utf8",
      );
      const badFrame = await validateWiki(tmpDir, { strict: false });
      expect(badFrame.valid).toBe(false);
      expect(badFrame.issues.some((i) => i.code === "INVALID_PAGES_FRAMING")).toBe(true);

      // 2. Valid framing but wrong pageCount (1 page vs declared pageCount: 2)
      await fs.writeFile(
        pagesPath,
        "# Source Pages\n<!-- olw-page-lengths: [11] -->\n\n## Page 1 (p.1)\n\nFirst page.\n",
        "utf8",
      );
      const badCount = await validateWiki(tmpDir, { strict: false });
      expect(badCount.valid).toBe(false);
      expect(badCount.issues.some((i) => i.code === "PAGES_COUNT_MISMATCH")).toBe(true);

      // 3. Valid canonical framing matching pageCount passes strict validation
      await fs.writeFile(
        pagesPath,
        "# Source Pages\n<!-- olw-page-lengths: [11,12] -->\n\n## Page 1 (p.1)\n\nFirst page.\n\n## Page 2 (p.2)\n\nSecond page.\n",
        "utf8",
      );
      const good = await validateWiki(tmpDir, { strict: true });
      expect(good.valid).toBe(true);
      expect(good.issues).toEqual([]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
