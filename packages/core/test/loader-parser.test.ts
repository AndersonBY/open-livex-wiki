import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  containsSymbol,
  extractMarkdownHeadings,
  extractPendingConfirmations,
  extractSceneChains,
  loadWiki,
  matchesWatchPaths,
} from "../src/index.js";

describe("Markdown Heading, Chain, Pending Confirmations & Utility Parsers", () => {
  it("extracts headings while ignoring 3-backtick and nested 4-backtick fenced code blocks", () => {
    const md = [
      "# Top Title",
      "```bash",
      "# Not a heading inside bash block",
      "```",
      "````markdown",
      "## Not a heading inside 4-backtick block",
      "```ts",
      "### Also not a heading",
      "```",
      "````",
      "## **1. 业务背景**",
      "### 核心接口 ###",
    ].join("\n");

    const headings = extractMarkdownHeadings(md);
    expect(headings).toEqual([
      { level: 1, text: "Top Title", line: 1 },
      { level: 2, text: "1. 业务背景", line: 11 },
      { level: 3, text: "核心接口", line: 12 },
    ]);
  });

  it("extracts Section 3 chains under both # (img-10 style) and ## section headings", () => {
    // Style 1: `# 3. 链路详解` with `###` chain headings and `####` subsections (as in img-10.png)
    const h1WithH3Chains = [
      "# 1. 业务背景",
      "业务定位说明。",
      "# 2. 变更历史",
      "- 2026-11-30: 初始化",
      "# 3. 链路详解",
      "### 签到主页初始化：mtop.example.checkin.init",
      "#### 链路图",
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
      "#### 数据库表",
      "- `checkin_user_status`",
      "### 每日签到: `mtop.example.checkin.do`",
      "L1 -> L2 -> L3 -> L4",
      "# 4. 待确认项",
      "无",
    ].join("\n");

    const chains1 = extractSceneChains(h1WithH3Chains);
    expect(chains1).toHaveLength(2);
    expect(chains1[0]?.id).toBe("mtop.example.checkin.init");
    expect(chains1[0]?.entryPoint).toBe("mtop.example.checkin.init");
    expect(chains1[0]?.markdown).toContain("#### 链路图");
    expect(chains1[0]?.markdown).toContain("checkin_user_status");
    expect(chains1[1]?.id).toBe("mtop.example.checkin.do");
    expect(chains1[1]?.entryPoint).toBe("mtop.example.checkin.do");

    // Style 2: English `## 3. Chain Details` with `###` chains
    const englishMd = [
      "## 1. Business Background",
      "Overview.",
      "## 2. Change History",
      "- Init",
      "## 3. Chain Details",
      "### Redeem Reward: POST /api/v1/points/redeem",
      "Step 1 -> Step 2",
      "## 4. Pending Confirmations",
      "None",
    ].join("\n");

    const chains2 = extractSceneChains(englishMd);
    expect(chains2).toHaveLength(1);
    expect(chains2[0]?.entryPoint).toBe("POST /api/v1/points/redeem");
    expect(chains2[0]?.id).toBe("/api/v1/points/redeem");
  });

  it("parses Section 4 Pending Confirmations accurately across clean tokens, comments, checkboxes, and real items", () => {
    const cleanVariants = [
      "## 4. 待确认项\n\n无\n",
      "## 4. 待确认项\n\n暂无\n",
      "## 4. 待确认项\n\n- 无\n",
      "# 4. Pending Confirmations\n\nNone\n",
      "## 4. Pending Confirmations\n\n- None\n",
      "## 4. Pending Confirmations\n\nN/A\n\n---\n",
      "## 4. 待确认项\n\n<!-- 模板注释：\n若有未确认项请逐条列出 -->\n（无）\n",
      "## 4. 待确认项\n\n- [x] 已与服务端确认幂等键规则\n",
      "## 4. 待确认项\n\n| 待确认事项 | 状态 |\n| --- | --- |\n| 无 | - |\n",
    ];

    for (const md of cleanVariants) {
      const res = extractPendingConfirmations(md);
      expect(res.sectionFound).toBe(true);
      expect(res.hasActiveItems).toBe(false);
      expect(res.items).toEqual([]);
    }

    const activeMd = [
      "## 4. 待确认项",
      "<!-- comment -->",
      "- [x] 已确认：Redis key TTL 为 7 天",
      "- [ ] 积分补签卡扣减失败后的异步补偿重试次数待与交易组确认",
      "- 大促降级开关默认阈值需与 SRE 核实",
    ].join("\n");

    const activeRes = extractPendingConfirmations(activeMd);
    expect(activeRes.sectionFound).toBe(true);
    expect(activeRes.hasActiveItems).toBe(true);
    expect(activeRes.items).toEqual([
      "积分补签卡扣减失败后的异步补偿重试次数待与交易组确认",
      "大促降级开关默认阈值需与 SRE 核实",
    ]);
  });

  it("matches code symbols with identifier boundaries and Class#method notation", () => {
    const source = `
      export class DemoConfig {
        static initBiz(code: string) {}
        static getDataV2() {}
      }
      export function doCheckInV2() {}
    `;

    expect(containsSymbol(source, "DemoConfig")).toBe(true);
    expect(containsSymbol(source, "DemoConfig#initBiz")).toBe(true);
    expect(containsSymbol(source, "DemoConfig#getData")).toBe(false);
    expect(containsSymbol(source, "doCheckIn")).toBe(false);
    expect(containsSymbol(source, "doCheckInV2")).toBe(true);
  });

  it("matches POSIX prefix and glob watchPaths accurately", () => {
    expect(matchesWatchPaths("src/checkin/CheckInService.ts", ["src/checkin"])).toBe(true);
    expect(matchesWatchPaths("src/checkin-v2/Other.ts", ["src/checkin"])).toBe(false);
    expect(matchesWatchPaths("src/checkin/deep/Handler.ts", ["src/checkin/**"])).toBe(true);
    expect(matchesWatchPaths("src/checkin/deep/Handler.ts", ["src/**/*.ts"])).toBe(true);
    expect(matchesWatchPaths("src/checkin/deep/Handler.json", ["src/**/*.ts"])).toBe(false);
    expect(matchesWatchPaths("configs/prod.yaml", ["configs/*.{yaml,yml}"])).toBe(true);
    expect(matchesWatchPaths("configs/sub/prod.yaml", ["configs/*.yaml"])).toBe(false);
  });
});

describe("loadWiki POSIX paths, sibling detail docs, and strict vs non-strict error collection", () => {
  it("loads sibling detail docs (initBiz.md, getData.md) with POSIX relativePaths on Windows", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-loader-test-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, "wiki.config.yaml"),
        `version: 1\nname: loader-test-wiki\ndomainsDir: domains\ninfrastructureDomains:\n  - business-infrastructure\n`,
        "utf8",
      );

      const sdkDir = path.join(tmpDir, "domains", "business-infrastructure", "demo-config-sdk");
      await fs.mkdir(sdkDir, { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, "domains", "business-infrastructure", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: business-infrastructure\ntitle: 业务基建\naliases: [基建]\nsummary: 共享基建知识\nmaintainers: ["@infra"]\n---\n\n## 域身份与边界\n\n共享组件说明。\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(sdkDir, "index.md"),
        `---\nschema: infrastructure-index/v1\nsceneId: demo-config-sdk\ntitle: 示例配置接入\naliases: [DemoConfig]\nsummary: 配置 SDK 接入\nmaintainers: ["@infra"]\n---\n\n## 适用场景\n\n详见 [initBiz](./initBiz.md) 与 [getData](./getData.md)。\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(sdkDir, "initBiz.md"),
        `---\ntitle: DemoConfig#initBiz 注册业务身份\n---\n\n# initBiz\n\n初始化说明。\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(sdkDir, "getData.md"),
        `# DemoConfig#getData 读取配置\n\n类型化读取说明。\n`,
        "utf8",
      );

      const wiki = await loadWiki(tmpDir, { strict: true });
      const domain = wiki.domains.get("business-infrastructure");
      const sdk = wiki.scenes.get("business-infrastructure/demo-config-sdk");

      expect(domain?.relativePath).toBe("domains/business-infrastructure/index.md");
      expect(domain?.isInfrastructureDomain).toBe(true);
      expect(sdk?.relativePath).toBe("domains/business-infrastructure/demo-config-sdk/index.md");
      expect(sdk?.details.map((d) => d.name)).toEqual(["getData", "initBiz"]);
      expect(sdk?.details.map((d) => d.relativePath)).toEqual([
        "domains/business-infrastructure/demo-config-sdk/getData.md",
        "domains/business-infrastructure/demo-config-sdk/initBiz.md",
      ]);
      expect(sdk?.details[0]?.title).toBe("DemoConfig#getData 读取配置");
      expect(sdk?.details[1]?.title).toBe("DemoConfig#initBiz 注册业务身份");

      // Verify zero backslashes across all relativePath fields
      expect(domain?.relativePath.includes("\\")).toBe(false);
      expect(sdk?.relativePath.includes("\\")).toBe(false);
      for (const detail of sdk?.details ?? []) {
        expect(detail.relativePath.includes("\\")).toBe(false);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("throws in strict mode and records parseErrors in non-strict mode when files are malformed", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-loader-errors-"));
    try {
      const brokenSceneDir = path.join(tmpDir, "domains", "demo-growth", "missing-index-scene");
      await fs.mkdir(brokenSceneDir, { recursive: true });

      await expect(loadWiki(tmpDir, { strict: true })).rejects.toThrow(/Missing index\.md/);

      const nonStrict = await loadWiki(tmpDir, { strict: false });
      expect(nonStrict.parseErrors.map((e) => e.code)).toContain("MISSING_SCENE_INDEX");
      expect(nonStrict.parseErrors.map((e) => e.code)).toContain("MISSING_DOMAIN_INDEX");
      for (const err of nonStrict.parseErrors) {
        expect(err.relativePath.includes("\\")).toBe(false);
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
