import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  analyzeDiffImpact,
  discoverDomains,
  discoverScenes,
  extractSceneChains,
  hasExplicitChainSubheadings,
  loadWiki,
  normalizeGitUrlKey,
  resolveLocalRepoDir,
  resolveSceneRepoLocalPaths,
  tokenizeDiscoveryQuery,
  validateWiki,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

const GIT_TEST_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Dogfood Test Bot",
  GIT_AUTHOR_EMAIL: "dogfood@open-livex-wiki.local",
  GIT_COMMITTER_NAME: "Dogfood Test Bot",
  GIT_COMMITTER_EMAIL: "dogfood@open-livex-wiki.local",
};

async function git(cwd: string, args: string[]): Promise<string> {
  const res = await execFileAsync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      env: GIT_TEST_ENV,
    },
  );
  return res.stdout.trim();
}

async function createDogfoodFixtureWiki(rootDir: string): Promise<void> {
  await fs.mkdir(rootDir, { recursive: true });
  await fs.writeFile(
    path.join(rootDir, "wiki.config.yaml"),
    [
      "version: 1",
      "name: dogfood-test-wiki",
      "domainsDir: domains",
      "infrastructureDomains:",
      "  - business-infrastructure",
      "repositories:",
      "  - repo: vector-vein/vector-vein-main",
      "    gitUrl: https://codeup.aliyun.com/vector-vein/vector-vein-main.git",
      "    branch: main",
      "  - repo: vector-vein/v-claw",
      "    gitUrl: https://codeup.aliyun.com/vector-vein/v-claw.git",
      "    branch: main",
      "",
    ].join("\n"),
    "utf8",
  );

  // Domain 1: military-intel-demo-corpus
  const milDir = path.join(rootDir, "domains", "military-intel-demo-corpus");
  await fs.mkdir(path.join(milDir, "weapon-systems-industrial-base"), { recursive: true });
  await fs.mkdir(path.join(milDir, "electromagnetic-spectrum-ops"), { recursive: true });

  await fs.writeFile(
    path.join(milDir, "index.md"),
    [
      "---",
      "schema: domain-index/v1",
      "domainId: military-intel-demo-corpus",
      "title: 军事演训示例语料域",
      "aliases: [演训语料, 防务知识库]",
      "summary: 面向演示测试的装备体系与电子对抗结构化知识样本。",
      'maintainers: ["@intel-team"]',
      "---",
      "",
      "## 域身份与边界",
      "",
      "承载装备与频谱对抗演示语料，不含真实涉密数据。",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(milDir, "weapon-systems-industrial-base", "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: weapon-systems-industrial-base",
      "title: 武器装备与国防工业基础",
      "aliases: [装备谱系, 舰艇编队]",
      "summary: 覆盖水面舰艇、防空反导及工业供应链示例条目。",
      'maintainers: ["@intel-team"]',
      "confidence: 0.92",
      "dependsOn: []",
      "repositories:",
      "  - repo: vector-vein/vector-vein-main",
      "    gitUrl: git@codeup.aliyun.com:vector-vein/vector-vein-main.git",
      "    commitId: 0123456789abcdef0123456789abcdef01234567",
      "---",
      "",
      "## 1. 业务背景",
      "",
      "本场景梳理主力驱逐舰编队、区域防空拦截及高超音速滑翔飞行器防御推演参数，用于知识检索评测。",
      "",
      "## 2. 变更历史",
      "",
      "- 2026-11-30: 初始化语料。",
      "",
      "## 3. 链路详解",
      "",
      "### 装备检索接口: GET /api/v1/corpus/weapons",
      "",
      "- L1 接口: `GET /api/v1/corpus/weapons`",
      "",
      "## 4. 待确认项",
      "",
      "无",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(milDir, "electromagnetic-spectrum-ops", "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: electromagnetic-spectrum-ops",
      "title: 电磁频谱与电子战协同",
      "aliases: [频谱对抗, 电子干扰]",
      "summary: 涵盖多军兵种联合电磁压制、雷达侦察与电子战仿真流程。",
      'maintainers: ["@intel-team"]',
      "confidence: 0.91",
      "dependsOn: []",
      "repositories: []",
      "---",
      "",
      "## 1. 业务背景",
      "",
      "支持联合演训中的雷达信号分选与干扰评估。",
      "",
      "## 2. 变更历史",
      "",
      "- 2026-11-30: 初始化。",
      "",
      "## 3. 链路详解",
      "",
      "### 态势评估: POST /api/v1/ew/evaluate",
      "",
      "- L1 -> L4",
      "",
      "## 4. 待确认项",
      "",
      "无",
      "",
    ].join("\n"),
    "utf8",
  );

  // Domain 2: agent-collaboration-platform
  const agentDir = path.join(rootDir, "domains", "agent-collaboration-platform");
  await fs.mkdir(path.join(agentDir, "im-channel-delivery"), { recursive: true });
  await fs.mkdir(path.join(agentDir, "payment-subscription"), { recursive: true });

  await fs.writeFile(
    path.join(agentDir, "index.md"),
    [
      "---",
      "schema: domain-index/v1",
      "domainId: agent-collaboration-platform",
      "title: 智能体协同与渠道投递域",
      "aliases: [Agent协同, 消息渠道]",
      "summary: 负责多渠道机器人投递、订阅计费与工作流编排。",
      'maintainers: ["@platform-team"]',
      "---",
      "",
      "## 域身份与边界",
      "",
      "负责 Agent 运行时编排与外部渠道交互。",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(agentDir, "im-channel-delivery", "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: im-channel-delivery",
      "title: IM 多渠道机器人投递",
      "aliases: [消息推送, 机器人回调]",
      "summary: 支持飞书群机器人卡片、企业微信应用告警通知及人工审批闭环。",
      'maintainers: ["@platform-team"]',
      "confidence: 0.93",
      "dependsOn:",
      "  - business-infrastructure/llm-gateway",
      "repositories:",
      "  - repo: vector-vein/v-claw",
      "    gitUrl: git@codeup.aliyun.com:vector-vein/v-claw.git",
      "    commitId: fedcba9876543210fedcba9876543210fedcba98",
      "anchors:",
      "  - repo: vector-vein/v-claw",
      "    file: backend/apps/agents/views/settings_api.py",
      "    symbol: AgentAPI",
      "    kind: class",
      "---",
      "",
      "## 1. 业务背景",
      "",
      "统一管理外部 IM Webhook 与异步审批任务，在执行高风险动作前向管理员发起卡片确认（偶尔调用网关接口）。",
      "",
      "## 2. 变更历史",
      "",
      "- 2026-11-30: 初始化。",
      "",
      "## 3. 链路详解",
      "",
      "### 渠道配置更新: POST /api/agents/settings",
      "",
      "- L1 入口: `backend/apps/agents/views/settings_api.py` 中的 `AgentAPI#update_channel_settings`",
      "- L2 编排: 校验签名后分发消息通知。",
      "",
      "## 4. 待确认项",
      "",
      "无",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(agentDir, "payment-subscription", "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: payment-subscription",
      "title: 移动端订阅与内购结算",
      "aliases: [Apple IAP, 应用内购买]",
      "summary: 处理 iOS 客户端 App Store 票据验签与会员内购权益发放。",
      'maintainers: ["@platform-team"]',
      "confidence: 0.95",
      "dependsOn: []",
      "repositories: []",
      "---",
      "",
      "## 1. 业务背景",
      "",
      "负责移动端订阅续费与退款回调。",
      "",
      "## 2. 变更历史",
      "",
      "- 2026-11-30: 初始化。",
      "",
      "## 3. 链路详解",
      "",
      "### 票据核销: POST /api/billing/iap/verify",
      "",
      "- L1 -> L4",
      "",
      "## 4. 待确认项",
      "",
      "无",
      "",
    ].join("\n"),
    "utf8",
  );

  // Domain 3: business-infrastructure
  const infraDir = path.join(rootDir, "domains", "business-infrastructure");
  await fs.mkdir(path.join(infraDir, "llm-gateway"), { recursive: true });

  await fs.writeFile(
    path.join(infraDir, "index.md"),
    [
      "---",
      "schema: domain-index/v1",
      "domainId: business-infrastructure",
      "title: 业务基础设施域",
      "aliases: [公共基建]",
      "summary: 跨业务共享网关、鉴权与配置能力。",
      'maintainers: ["@infra-team"]',
      "---",
      "",
      "## 域身份与边界",
      "",
      "提供统一底层基础设施。",
      "",
    ].join("\n"),
    "utf8",
  );

  await fs.writeFile(
    path.join(infraDir, "llm-gateway", "index.md"),
    [
      "---",
      "schema: infrastructure-index/v1",
      "sceneId: llm-gateway",
      "title: LLM 统一模型网关",
      "aliases: [模型路由, 大模型网关]",
      "summary: 统一封装多厂商推理路由与配额计费。",
      'maintainers: ["@infra-team"]',
      "confidence: 0.96",
      "dependsOn: []",
      "repositories:",
      "  - repo: vector-vein/vector-vein-main",
      "    gitUrl: git@codeup.aliyun.com:vector-vein/vector-vein-main.git",
      "    commitId: 0123456789abcdef0123456789abcdef01234567",
      "---",
      "",
      "## 适用场景",
      "",
      "支持 OpenAI ChatCompletions 与 Anthropic Messages 跨厂商协议转换，入口位于 `llm_gateway_views.py`。",
      "",
    ].join("\n"),
    "utf8",
  );
}

describe("v0.3 Dogfood Optimizations — Progressive Discovery, Validator, & Git Remote Resolution", () => {
  it("tokenizes CJK compounds, mixed CJK/ASCII, and filler particles, matching body, code spans, and anchors with snippets", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-dogfood-discover-"));
    try {
      await createDogfoodFixtureWiki(tmpDir);
      const wiki = await loadWiki(tmpDir, { strict: true });

      // Tokenizer unit checks
      const iosTok = tokenizeDiscoveryQuery("关于iOS内购的相关逻辑");
      expect(iosTok.groups.map((g) => g.primary)).toEqual(["ios", "内购"]);

      const ewTok = tokenizeDiscoveryQuery("联合电子战");
      expect(ewTok.groups[0]?.primary).toBe("联合电子战");
      expect(ewTok.groups[0]?.threeGrams).toContain("电子战");
      expect(ewTok.groups[0]?.twoGrams).toEqual(expect.arrayContaining(["联合", "电子", "子战"]));

      const fileIdTok = tokenizeDiscoveryQuery("settings_api.py");
      expect(fileIdTok.groups[0]?.primary).toBe("settings_api.py");
      expect(fileIdTok.groups[0]?.subTokens).toEqual(["settings", "api"]);

      const camelIdTok = tokenizeDiscoveryQuery("AgentAPI");
      expect(camelIdTok.groups[0]?.primary).toBe("agentapi");
      expect(camelIdTok.groups[0]?.subTokens).toEqual(["agent", "api"]);

      // 1. Body-only CJK queries ("高超音速", "高超音速导弹", "驱逐舰") hit both discoverDomains and discoverScenes
      const hypersonicDomains = discoverDomains(wiki, { query: "高超音速" });
      expect(hypersonicDomains[0]?.domainId).toBe("military-intel-demo-corpus");
      expect(hypersonicDomains[0]?.matchedFields).toContain("body");
      expect(hypersonicDomains[0]?.matchSnippet).toContain("高超音速");

      const hypersonicScenes = discoverScenes(wiki, { query: "高超音速导弹" });
      expect(hypersonicScenes[0]?.id).toBe(
        "military-intel-demo-corpus/weapon-systems-industrial-base",
      );
      expect(hypersonicScenes[0]?.matchedFields).toContain("body");
      expect(hypersonicScenes[0]?.matchSnippet).toContain("高超音速");
      expect(hypersonicScenes[0]?.matchSnippet?.includes("\n")).toBe(false);

      const destroyerScenes = discoverScenes(wiki, { query: "驱逐舰" });
      expect(destroyerScenes[0]?.id).toBe(
        "military-intel-demo-corpus/weapon-systems-industrial-base",
      );

      // 2. Unspaced CJK compound queries via 2-gram / 3-gram sub-token matching
      const ewScenes = discoverScenes(wiki, { query: "联合电子战" });
      expect(ewScenes[0]?.id).toBe("military-intel-demo-corpus/electromagnetic-spectrum-ops");

      const feishuScenes = discoverScenes(wiki, { query: "飞书通知" });
      expect(feishuScenes[0]?.id).toBe("agent-collaboration-platform/im-channel-delivery");

      const wechatScenes = discoverScenes(wiki, { query: "微信审批" });
      expect(wechatScenes[0]?.id).toBe("agent-collaboration-platform/im-channel-delivery");

      const gatewayProtoScenes = discoverScenes(wiki, { query: "网关协议" });
      expect(gatewayProtoScenes[0]?.id).toBe("business-infrastructure/llm-gateway");

      // 3. Mixed CJK/ASCII transition queries ("iOS内购", "LLM网关") + Tier 1 > Tier 4 ranking
      const iosScenes = discoverScenes(wiki, { query: "iOS内购" });
      expect(iosScenes[0]?.id).toBe("agent-collaboration-platform/payment-subscription");

      const llmGatewayScenes = discoverScenes(wiki, { query: "LLM网关" });
      // `llm-gateway` matches in Tier 1 (id/title/alias) and MUST rank above `im-channel-delivery` (which mentions "网关" in body)
      expect(llmGatewayScenes[0]?.id).toBe("business-infrastructure/llm-gateway");

      // 4. Anchor & inline code span queries ("settings_api.py", "AgentAPI", "llm_gateway_views")
      const settingsDomains = discoverDomains(wiki, { query: "settings_api.py" });
      expect(settingsDomains[0]?.domainId).toBe("agent-collaboration-platform");
      expect(settingsDomains[0]?.matchedFields).toContain("anchor");

      const settingsScenes = discoverScenes(wiki, { query: "settings_api.py" });
      expect(settingsScenes[0]?.id).toBe("agent-collaboration-platform/im-channel-delivery");
      expect(settingsScenes[0]?.matchedFields).toEqual(expect.arrayContaining(["anchor", "code"]));
      expect(settingsScenes[0]?.matchSnippet).toContain("settings_api.py");

      const agentApiScenes = discoverScenes(wiki, { query: "AgentAPI" });
      expect(agentApiScenes[0]?.id).toBe("agent-collaboration-platform/im-channel-delivery");
      expect(agentApiScenes[0]?.matchedFields).toContain("anchor");

      const gatewayCodeScenes = discoverScenes(wiki, { query: "llm_gateway_views" });
      expect(gatewayCodeScenes[0]?.id).toBe("business-infrastructure/llm-gateway");
      expect(gatewayCodeScenes[0]?.matchedFields).toContain("code");
      expect(gatewayCodeScenes[0]?.matchSnippet).toContain("llm_gateway_views.py");

      // 5. Multi-synonym query does NOT dilute a strong hit toward zero
      const synonymBag = discoverScenes(wiki, {
        query: "settings_api.py AgentAPI channel_webhook extra_synonym_alpha extra_synonym_beta",
      });
      expect(synonymBag[0]?.id).toBe("agent-collaboration-platform/im-channel-delivery");
      expect(synonymBag[0]?.score ?? 0).toBeGreaterThanOrEqual(150);

      // 6. Identifier sub-token co-occurrence fallback when wiki prose says "settings API" / "llm_settings.py"
      //    instead of exact filename "user_settings_api.py", AND entity-head CJK 2-gram ranking ("网关协议")
      const unanchoredFileScenes = discoverScenes(wiki, { query: "channel_settings.py" });
      expect(unanchoredFileScenes[0]?.id).toBe("agent-collaboration-platform/im-channel-delivery");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts fallback Section 3 chains and enforces INFRA_DOMAIN_SCHEMA_MISMATCH, MISSING_CHAIN_SUBHEADINGS, and ORPHAN_CONFIG_REPO", async () => {
    // 1. Unit test `hasExplicitChainSubheadings` and `extractSceneChains` prose/bullet fallbacks
    const proseOnlyMd = [
      "## 1. 业务背景",
      "背景。",
      "## 2. 变更历史",
      "- 初始化。",
      "## 3. 链路详解",
      "客户端发起请求经过网关鉴权后写入数据库，整体为单段散文描述。",
      "## 4. 待确认项",
      "无",
    ].join("\n");
    expect(hasExplicitChainSubheadings(proseOnlyMd)).toBe(false);
    const fallbackChains = extractSceneChains(proseOnlyMd);
    expect(fallbackChains).toHaveLength(1);
    expect(fallbackChains[0]?.id).toBe("section-3-overview");
    expect(fallbackChains[0]?.title).toBe("Section 3 Overview (missing ### chain subheadings)");
    expect(fallbackChains[0]?.markdown).toContain("客户端发起请求经过网关鉴权后写入数据库");

    const bulletedChainsMd = [
      "## 1. 业务背景",
      "背景。",
      "## 2. 变更历史",
      "- 初始化。",
      "## 3. 链路详解",
      "- **飞书卡片推送: POST /api/feishu/send**: 拼装卡片并异步重试。",
      "- **企业微信审批回调: POST /api/wecom/callback**: 校验签名并更新审批状态。",
      "## 4. 待确认项",
      "无",
    ].join("\n");
    expect(hasExplicitChainSubheadings(bulletedChainsMd)).toBe(false);
    const bulletChains = extractSceneChains(bulletedChainsMd);
    expect(bulletChains).toHaveLength(2);
    expect(bulletChains[0]?.entryPoint).toBe("POST /api/feishu/send");
    expect(bulletChains[1]?.entryPoint).toBe("POST /api/wecom/callback");

    // 2. Integration test `validateWiki` authoring contract checks
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-dogfood-validator-"));
    try {
      await fs.writeFile(
        path.join(tmpDir, "wiki.config.yaml"),
        [
          "version: 1",
          "name: contract-check-wiki",
          "domainsDir: domains",
          "infrastructureDomains:",
          "  - business-infrastructure",
          "repositories:",
          "  - repo: acme/orphan-placeholder-service",
          "    gitUrl: https://github.com/acme/orphan-placeholder-service.git",
          "",
        ].join("\n"),
        "utf8",
      );

      // Empty wiki (`wiki.scenes.size === 0`) should NOT emit ORPHAN_CONFIG_REPO
      const emptyVal = await validateWiki(tmpDir, { strict: true });
      expect(emptyVal.issues.some((i) => i.code === "ORPHAN_CONFIG_REPO")).toBe(false);

      // Add domains + misconfigured infra scene (`scene-index/v1` inside `business-infrastructure`) + scene missing `###`
      const infraSceneDir = path.join(tmpDir, "domains", "business-infrastructure", "wrong-schema");
      const bizSceneDir = path.join(tmpDir, "domains", "core-biz", "legacy-prose-scene");
      await fs.mkdir(infraSceneDir, { recursive: true });
      await fs.mkdir(bizSceneDir, { recursive: true });

      await fs.writeFile(
        path.join(tmpDir, "domains", "business-infrastructure", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: business-infrastructure\ntitle: 基建\naliases: []\nsummary: 基建\nmaintainers: ["@infra"]\n---\n\n## 域身份与边界\n\n基建。\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "core-biz", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: core-biz\ntitle: 核心业务\naliases: []\nsummary: 核心业务\nmaintainers: ["@biz"]\n---\n\n## 域身份与边界\n\n业务。\n`,
        "utf8",
      );

      // Wrong schema inside `business-infrastructure`
      await fs.writeFile(
        path.join(infraSceneDir, "index.md"),
        [
          "---",
          "schema: scene-index/v1",
          "sceneId: wrong-schema",
          "title: Wrong Schema In Infra",
          "aliases: []",
          "summary: Should be infrastructure-index/v1",
          'maintainers: ["@infra"]',
          "confidence: 0.95",
          "dependsOn: []",
          "repositories: []",
          "---",
          "",
          "## 1. 业务背景",
          "背景。",
          "## 2. 变更历史",
          "- init",
          "## 3. 链路详解",
          "### Chain 1: /api/ok",
          "- L1 -> L4",
          "## 4. 待确认项",
          "无",
        ].join("\n"),
        "utf8",
      );

      // Scene without `###` chain subheadings
      await fs.writeFile(
        path.join(bizSceneDir, "index.md"),
        [
          "---",
          "schema: scene-index/v1",
          "sceneId: legacy-prose-scene",
          "title: Legacy Prose Scene",
          "aliases: []",
          "summary: Missing ### chain subheadings",
          'maintainers: ["@biz"]',
          "confidence: 0.95",
          "dependsOn: []",
          "repositories: []",
          "---",
          proseOnlyMd,
        ].join("\n"),
        "utf8",
      );

      const res = await validateWiki(tmpDir, { strict: false });
      expect(res.valid).toBe(false);

      const schemaMismatch = res.issues.find((i) => i.code === "INFRA_DOMAIN_SCHEMA_MISMATCH");
      expect(schemaMismatch?.severity).toBe("error");
      expect(schemaMismatch?.message).toContain('Change schema to "infrastructure-index/v1"');

      const missingChains = res.issues.find((i) => i.code === "MISSING_CHAIN_SUBHEADINGS");
      expect(missingChains?.severity).toBe("warning");
      expect(missingChains?.entityId).toBe("core-biz/legacy-prose-scene");

      const orphanRepo = res.issues.find((i) => i.code === "ORPHAN_CONFIG_REPO");
      expect(orphanRepo?.severity).toBe("warning");
      expect(orphanRepo?.message).toContain(
        "Repository 'acme/orphan-placeholder-service' in wiki.config.yaml is not referenced by any scene",
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("resolves renamed local repo folders via .git/config remote.origin.url, OLW_REPOS_DIR, and detects remote-tracking drift", async () => {
    expect(normalizeGitUrlKey("git@codeup.aliyun.com:vector-vein/vector-vein-main.git")).toBe(
      "codeup.aliyun.com/vector-vein/vector-vein-main",
    );
    expect(normalizeGitUrlKey("https://codeup.aliyun.com/vector-vein/vector-vein-main.git")).toBe(
      "codeup.aliyun.com/vector-vein/vector-vein-main",
    );
    expect(normalizeGitUrlKey("ssh://git@codeup.aliyun.com:22/vector-vein/vector-vein-main/")).toBe(
      "codeup.aliyun.com/vector-vein/vector-vein-main",
    );

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-dogfood-git-remote-"));
    const prevEnvReposDir = process.env.OLW_REPOS_DIR;
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");

      // 1. Renamed local checkout folder `vectorvein-backend` whose remote.origin.url is `git@codeup.aliyun.com:vector-vein/vector-vein-main.git`
      const renamedBackendDir = path.join(reposDir, "vectorvein-backend");
      await fs.mkdir(path.join(renamedBackendDir, "src"), { recursive: true });
      await git(renamedBackendDir, ["init", "-b", "main"]);
      await git(renamedBackendDir, [
        "remote",
        "add",
        "origin",
        "git@codeup.aliyun.com:vector-vein/vector-vein-main.git",
      ]);
      await fs.writeFile(
        path.join(renamedBackendDir, "src", "gateway.py"),
        "def route_llm():\n    return True\n",
        "utf8",
      );
      await git(renamedBackendDir, ["add", "."]);
      await git(renamedBackendDir, ["commit", "-m", "feat: initial backend"]);
      const backendSha1 = await git(renamedBackendDir, ["rev-parse", "HEAD"]);

      // 2. Upstream bare repo + local clone `v-claw` that fetches a new upstream commit without pulling!
      const vclawWorkSeed = path.join(tmpDir, "vclaw-seed");
      const vclawBareOrigin = path.join(tmpDir, "vclaw-origin.git");
      const vclawLocalCheckout = path.join(reposDir, "v-claw");

      await fs.mkdir(path.join(vclawWorkSeed, "src"), { recursive: true });
      await git(vclawWorkSeed, ["init", "-b", "main"]);
      await fs.writeFile(path.join(vclawWorkSeed, "src", "bot.py"), "VERSION = 1\n", "utf8");
      await git(vclawWorkSeed, ["add", "."]);
      await git(vclawWorkSeed, ["commit", "-m", "feat: v1"]);
      const vclawSha1 = await git(vclawWorkSeed, ["rev-parse", "HEAD"]);

      await git(tmpDir, ["clone", "--bare", vclawWorkSeed, vclawBareOrigin]);
      await git(tmpDir, ["clone", vclawBareOrigin, vclawLocalCheckout]);

      // Advance upstream `vclawBareOrigin` to v2, then `git fetch origin` in `vclawLocalCheckout` (without merge/pull!)
      await fs.writeFile(path.join(vclawWorkSeed, "src", "bot.py"), "VERSION = 2\n", "utf8");
      await git(vclawWorkSeed, ["add", "."]);
      await git(vclawWorkSeed, ["commit", "-m", "feat: v2 on remote"]);
      const vclawRemoteSha2 = await git(vclawWorkSeed, ["rev-parse", "HEAD"]);
      await git(vclawWorkSeed, ["push", vclawBareOrigin, "main:main"]);
      await git(vclawLocalCheckout, ["fetch", "origin"]);

      // Build wiki referencing `vector-vein/vector-vein-main` (with HTTPS gitUrl while local remote is SSH!) and `vector-vein/v-claw`
      await fs.mkdir(path.join(wikiDir, "domains", "core-biz", "agent-gateway"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        "version: 1\nname: remote-resolve-wiki\ndomainsDir: domains\n",
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "core-biz", "index.md"),
        `---\nschema: domain-index/v1\ndomainId: core-biz\ntitle: Core Biz\naliases: []\nsummary: Core\nmaintainers: ["@team"]\n---\n\n## Domain Identity & Boundaries\n\nCore.\n`,
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "core-biz", "agent-gateway", "index.md"),
        [
          "---",
          "schema: scene-index/v1",
          "sceneId: agent-gateway",
          "title: Agent Gateway",
          "aliases: []",
          "summary: Gateway",
          'maintainers: ["@team"]',
          "confidence: 0.95",
          "dependsOn: []",
          "repositories:",
          "  - repo: vector-vein/vector-vein-main",
          "    gitUrl: https://codeup.aliyun.com/vector-vein/vector-vein-main.git",
          "    branch: main",
          `    commitId: ${backendSha1}`,
          "  - repo: vector-vein/v-claw",
          "    gitUrl: https://codeup.aliyun.com/vector-vein/v-claw.git",
          "    branch: main",
          `    commitId: ${vclawSha1}`,
          "anchors:",
          "  - repo: vector-vein/vector-vein-main",
          "    file: src/gateway.py",
          "    symbol: route_llm",
          "    kind: function",
          "---",
          "",
          "## 1. Business Background",
          "Bg.",
          "## 2. Change History",
          "- init",
          "## 3. Chain Details",
          "### Route LLM: POST /api/llm",
          "- L1 -> L4",
          "## 4. Pending Confirmations",
          "None",
        ].join("\n"),
        "utf8",
      );

      // Test OLW_REPOS_DIR environment variable fallback (omitting options.reposDir!)
      process.env.OLW_REPOS_DIR = reposDir;
      const wiki = await loadWiki(wikiDir, { strict: true });

      const resolved3Arg = resolveLocalRepoDir(wiki, "vector-vein/vector-vein-main");
      expect(resolved3Arg).toBe(path.resolve(renamedBackendDir));

      // Also verify 4-arg overload `(rootDir, config, repoName, options)`
      const resolved4Arg = resolveLocalRepoDir(
        wiki.rootDir,
        wiki.config,
        "vector-vein/vector-vein-main",
        { gitUrl: "https://codeup.aliyun.com/vector-vein/vector-vein-main.git" },
      );
      expect(resolved4Arg).toBe(path.resolve(renamedBackendDir));

      // Verify `resolveSceneRepoLocalPaths` returns POSIX forward-slash paths for all existing repos
      const repoLocalPaths = resolveSceneRepoLocalPaths(wiki);
      expect(repoLocalPaths["vector-vein/vector-vein-main"]).toBe(
        path.resolve(renamedBackendDir).replace(/\\/g, "/"),
      );
      expect(repoLocalPaths["vector-vein/v-claw"]).toBe(
        path.resolve(vclawLocalCheckout).replace(/\\/g, "/"),
      );

      // Anchor validation succeeds via OLW_REPOS_DIR + renamed checkout remote matching
      const val = await validateWiki(wiki, { strict: true, checkAnchors: true });
      expect(val.valid).toBe(true);
      expect(val.issues).toEqual([]);

      // `analyzeDiffImpact` resolves `vectorvein-backend` as reachable AND surfaces `behindRemote: true` on `v-claw`!
      const impact = await analyzeDiffImpact(wiki);
      expect(impact.hasUnreachableSources).toBe(false);
      expect(impact.summary.unreachableRepoCount).toBe(0);

      const backendStatus = impact.repoStatuses.find(
        (r) => r.repo === "vector-vein/vector-vein-main",
      );
      expect(backendStatus?.reachable).toBe(true);
      expect(backendStatus?.upToDate).toBe(true);
      expect(backendStatus?.behindRemote).toBeUndefined();

      const vclawStatus = impact.repoStatuses.find((r) => r.repo === "vector-vein/v-claw");
      expect(vclawStatus?.reachable).toBe(true);
      expect(vclawStatus?.upToDate).toBe(true);
      expect(vclawStatus?.headCommitId).toBe(vclawSha1);
      expect(vclawStatus?.remoteHeadCommitId).toBe(vclawRemoteSha2);
      expect(vclawStatus?.behindRemote).toBe(true);
    } finally {
      if (prevEnvReposDir === undefined) {
        delete process.env.OLW_REPOS_DIR;
      } else {
        process.env.OLW_REPOS_DIR = prevEnvReposDir;
      }
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
