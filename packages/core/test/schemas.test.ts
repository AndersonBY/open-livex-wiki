import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildGraphData,
  DomainFrontmatterSchema,
  discoverDomains,
  discoverScenes,
  exportJsonSchemas,
  GraphDataSchema,
  getRelations,
  InfrastructureFrontmatterSchema,
  loadWiki,
  SceneFrontmatterSchema,
  toPosixPath,
  validateWiki,
  WikiConfigSchema,
} from "../src/index.js";

describe("toPosixPath", () => {
  it("converts Windows backslashes to POSIX forward slashes", () => {
    expect(toPosixPath("domains\\demo-growth\\daily-check-in\\index.md")).toBe(
      "domains/demo-growth/daily-check-in/index.md",
    );
    expect(toPosixPath("demo-growth/daily-check-in")).toBe("demo-growth/daily-check-in");
    expect(toPosixPath("C:\\workspace\\open-livex-wiki\\packages\\core")).toBe(
      "C:/workspace/open-livex-wiki/packages/core",
    );
  });
});

describe("WikiConfigSchema", () => {
  it("applies canonical defaults for domainsDir, infrastructureDomains, and version", () => {
    const parsed = WikiConfigSchema.parse({
      name: "demo-livex-wiki",
    });
    expect(parsed.version).toBe(1);
    expect(parsed.domainsDir).toBe("domains");
    expect(parsed.infrastructureDomains).toEqual(["business-infrastructure"]);
  });

  it("rejects non-kebab-case infrastructureDomains", () => {
    const res = WikiConfigSchema.safeParse({
      name: "demo-wiki",
      infrastructureDomains: ["Business_Infra"],
    });
    expect(res.success).toBe(false);
  });
});

describe("DomainFrontmatterSchema (domain-index/v1)", () => {
  it("accepts a valid domain-index/v1 frontmatter", () => {
    const res = DomainFrontmatterSchema.safeParse({
      schema: "domain-index/v1",
      domainId: "demo-growth",
      title: "示例互动增长",
      aliases: ["互动增长", "签到领积分"],
      summary: "示例 App 内以签到积分为核心的互动增长玩法。",
      maintainers: ["@alice", "@bob"],
    });
    expect(res.success).toBe(true);
  });

  it("rejects invalid domainId, empty maintainers, or wrong schema", () => {
    expect(
      DomainFrontmatterSchema.safeParse({
        schema: "domain-index/v1",
        domainId: "DemoGrowth",
        title: "Invalid Case",
        aliases: [],
        summary: "Summary",
        maintainers: ["@alice"],
      }).success,
    ).toBe(false);

    expect(
      DomainFrontmatterSchema.safeParse({
        schema: "domain-index/v1",
        domainId: "demo-growth",
        title: "Empty Maintainers",
        aliases: [],
        summary: "Summary",
        maintainers: [],
      }).success,
    ).toBe(false);

    expect(
      DomainFrontmatterSchema.safeParse({
        schema: "domain-index/v2",
        domainId: "demo-growth",
        title: "Wrong Schema",
        aliases: [],
        summary: "Summary",
        maintainers: ["@alice"],
      }).success,
    ).toBe(false);
  });
});

describe("SceneFrontmatterSchema (scene-index/v1)", () => {
  const baseScene = {
    schema: "scene-index/v1" as const,
    sceneId: "daily-check-in",
    title: "签到领积分",
    aliases: ["签到", "每日签到"],
    summary: "用户通过每日签到累积积分并在积分商城兑换奖励",
    maintainers: ["@alice"],
    confidence: 0.9,
    dependsOn: ["business-infrastructure/demo-config-sdk"],
    repositories: [
      {
        repo: "demo-team/demo-app-server",
        gitUrl: "git@code.alibaba-inc.com:demo-team/demo-app-server.git",
        branch: "main",
        commitId: "0123456789abcdef0123456789abcdef01234567",
        paths: ["src/checkin"],
      },
    ],
    anchors: [
      {
        repo: "demo-team/demo-app-server",
        file: "src/checkin/CheckInService.ts",
        symbol: "CheckInService",
        kind: "class" as const,
      },
    ],
  };

  it("accepts valid scene-index/v1 with matching confidenceBreakdown", () => {
    const res = SceneFrontmatterSchema.safeParse({
      ...baseScene,
      confidence: 0.85,
      confidenceBreakdown: {
        architecture: 0.95,
        chain: 0.9,
        config: 0.85,
        experiment: 0.92,
      },
    });
    expect(res.success).toBe(true);
  });

  it("rejects scene-index/v1 when confidence !== min(confidenceBreakdown)", () => {
    const res = SceneFrontmatterSchema.safeParse({
      ...baseScene,
      confidence: 0.92,
      confidenceBreakdown: {
        architecture: 0.95,
        chain: 0.9,
        config: 0.85,
        experiment: 0.92,
      },
    });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues.some((i) => i.path.includes("confidence"))).toBe(true);
    }
  });

  it("enforces 7-40 hex character commitId validation", () => {
    // 7 hex chars -> valid
    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        repositories: [{ ...baseScene.repositories[0]!, commitId: "abcdef1" }],
      }).success,
    ).toBe(true);

    // 6 hex chars -> invalid
    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        repositories: [{ ...baseScene.repositories[0]!, commitId: "abcdef" }],
      }).success,
    ).toBe(false);

    // 41 hex chars -> invalid
    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        repositories: [{ ...baseScene.repositories[0]!, commitId: "a".repeat(41) }],
      }).success,
    ).toBe(false);

    // non-hex chars -> invalid
    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        repositories: [{ ...baseScene.repositories[0]!, commitId: "0123456z" }],
      }).success,
    ).toBe(false);
  });

  it("enforces <domainId>/<sceneId> kebab-case format on dependsOn", () => {
    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        dependsOn: ["only-one-segment"],
      }).success,
    ).toBe(false);

    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        dependsOn: ["too/many/segments"],
      }).success,
    ).toBe(false);

    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        dependsOn: ["UpperDomain/daily-check-in"],
      }).success,
    ).toBe(false);
  });

  it("rejects invalid anchor kind", () => {
    expect(
      SceneFrontmatterSchema.safeParse({
        ...baseScene,
        anchors: [
          {
            repo: "demo-team/demo-app-server",
            file: "src/index.ts",
            kind: "unknown-kind",
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("InfrastructureFrontmatterSchema (infrastructure-index/v1)", () => {
  it("accepts minimal infrastructure-index/v1 and defaults dependsOn and repositories to []", () => {
    const parsed = InfrastructureFrontmatterSchema.parse({
      schema: "infrastructure-index/v1",
      sceneId: "demo-config-sdk",
      title: "示例配置接入",
      aliases: ["配置接入", "DemoConfig"],
      summary: "示例配置接入 SDK 的初始化与类型化读取规范。",
      maintainers: ["@infra-owner"],
    });
    expect(parsed.dependsOn).toEqual([]);
    expect(parsed.repositories).toEqual([]);
    expect(parsed.confidence).toBeUndefined();
  });

  it("rejects invalid sceneId or empty maintainers", () => {
    expect(
      InfrastructureFrontmatterSchema.safeParse({
        schema: "infrastructure-index/v1",
        sceneId: "Bad_Id",
        title: "示例配置接入",
        aliases: [],
        summary: "Summary",
        maintainers: ["@infra-owner"],
      }).success,
    ).toBe(false);

    expect(
      InfrastructureFrontmatterSchema.safeParse({
        schema: "infrastructure-index/v1",
        sceneId: "demo-config-sdk",
        title: "示例配置接入",
        aliases: [],
        summary: "Summary",
        maintainers: [],
      }).success,
    ).toBe(false);
  });
});

describe("GraphDataSchema & exportJsonSchemas", () => {
  it("validates livex-graph/v1 GraphData payloads", () => {
    const validGraph = {
      schema: "livex-graph/v1" as const,
      generatedAt: new Date().toISOString(),
      snapshot: "a7c16bf",
      wikiName: "demo-wiki",
      stats: {
        domainCount: 1,
        sceneCount: 1,
        infrastructureCount: 0,
        dependencyEdgeCount: 0,
        totalNodes: 2,
        totalEdges: 1,
      },
      nodes: [
        {
          id: "demo-growth",
          type: "domain" as const,
          domainId: "demo-growth",
          title: "示例互动增长",
          aliases: ["互动增长"],
          summary: "增长域",
          maintainers: ["@alice"],
          path: "domains/demo-growth/index.md",
          dependsOn: [],
          repositories: [],
        },
        {
          id: "demo-growth/daily-check-in",
          type: "scene" as const,
          domainId: "demo-growth",
          sceneId: "daily-check-in",
          title: "签到领积分",
          aliases: ["每日签到"],
          summary: "签到玩法",
          maintainers: ["@alice"],
          path: "domains/demo-growth/daily-check-in/index.md",
          confidence: 0.95,
          dependsOn: [],
          repositories: [],
        },
      ],
      edges: [
        {
          id: "belongs_to:demo-growth->demo-growth/daily-check-in",
          source: "demo-growth",
          target: "demo-growth/daily-check-in",
          type: "belongs_to" as const,
          crossDomain: false,
        },
      ],
    };

    expect(GraphDataSchema.safeParse(validGraph).success).toBe(true);
  });

  it("exports valid JSON Schemas for all canonical LiveX Wiki contracts", () => {
    const schemas = exportJsonSchemas();
    const expectedKeys = [
      "wiki-config/v1",
      "domain-index/v1",
      "scene-index/v1",
      "infrastructure-index/v1",
      "livex-graph/v1",
    ];
    expect(Object.keys(schemas).sort()).toEqual(expectedKeys.sort());

    for (const key of expectedKeys) {
      const schemaObj = schemas[key];
      expect(schemaObj).toBeDefined();
      expect(schemaObj?.type).toBe("object");
      expect(schemaObj?.properties).toBeTypeOf("object");
    }
  });
});

describe("Core Wiki Loader, Discovery, Relations, Validator & Graph Builder Smoke", () => {
  it("loads, discovers, traverses relations, validates, and builds graph data on a temporary wiki", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-core-smoke-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, "wiki.config.yaml"),
        `version: 1\nname: smoke-wiki\ndomainsDir: domains\ninfrastructureDomains:\n  - business-infrastructure\n`,
        "utf8",
      );

      // Infrastructure domain + shared SDK scene
      const infraSceneDir = path.join(
        tmpDir,
        "domains",
        "business-infrastructure",
        "demo-config-sdk",
      );
      await fs.mkdir(infraSceneDir, { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, "domains", "business-infrastructure", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: business-infrastructure\ntitle: 业务基建域\naliases:\n  - 基建\nsummary: 跨业务共享 SDK 与平台接入规范\nmaintainers:\n  - "@infra"\n---\n\n## 域身份与边界\n\n承载共享 SDK 与接入约束。\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(infraSceneDir, "index.md"),
        `---\nschema: infrastructure-index/v1\nsceneId: demo-config-sdk\ntitle: 示例配置接入\naliases:\n  - DemoConfig\nsummary: 配置 SDK 初始化与读取规范\nmaintainers:\n  - "@infra"\n---\n\n## 适用场景\n\n提供统一配置读取。\n`,
        "utf8",
      );

      // Business domain + check-in scene
      const growthSceneDir = path.join(tmpDir, "domains", "demo-growth", "daily-check-in");
      await fs.mkdir(growthSceneDir, { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, "domains", "demo-growth", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: demo-growth\ntitle: 示例互动增长\naliases:\n  - 签到增长\nsummary: 签到与积分互动增长玩法\nmaintainers:\n  - "@growth"\n---\n\n## 域身份与边界\n\n负责日常签到与积分激励。\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(growthSceneDir, "index.md"),
        `---\nschema: scene-index/v1\nsceneId: daily-check-in\ntitle: 签到领积分\naliases:\n  - 每日签到\nsummary: 用户每日签到领积分\nmaintainers:\n  - "@growth"\nconfidence: 0.95\ndependsOn:\n  - business-infrastructure/demo-config-sdk\nrepositories:\n  - repo: demo-team/demo-app-server\n    gitUrl: https://example.com/demo-team/demo-app-server.git\n    commitId: 0123456789abcdef\n---\n\n## 1. 业务背景\n\n每日签到业务背景。\n\n## 2. 变更历史\n\n- 2026-11-30: 初始化\n\n## 3. 链路详解\n\n### 每日签到：mtop.example.checkin.do\n\nL1 -> L2 -> L3 -> L4\n\n## 4. 待确认项\n\n无\n`,
        "utf8",
      );

      const wiki = await loadWiki(tmpDir, { strict: true });
      expect(wiki.domains.size).toBe(2);
      expect(wiki.scenes.size).toBe(2);

      const domains = discoverDomains(wiki, { query: "签到" });
      expect(domains.map((d) => d.domainId)).toContain("demo-growth");

      const scenes = discoverScenes(wiki, { query: "DemoConfig" });
      expect(scenes[0]?.id).toBe("business-infrastructure/demo-config-sdk");

      const relations = getRelations(wiki, "demo-growth/daily-check-in");
      expect(relations.dependencies.map((d) => d.id)).toEqual([
        "business-infrastructure/demo-config-sdk",
      ]);

      const validation = await validateWiki(wiki, { strict: true });
      expect(validation.valid).toBe(true);
      expect(validation.errorCount).toBe(0);

      const graph = buildGraphData(wiki, { snapshot: "abcdef1" });
      expect(GraphDataSchema.safeParse(graph).success).toBe(true);
      expect(graph.stats.dependencyEdgeCount).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
