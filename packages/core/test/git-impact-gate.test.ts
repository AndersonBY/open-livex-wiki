import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { analyzeDiffImpact, evaluateGovernanceGate } from "../src/index.js";

const execFileAsync = promisify(execFile);

const GIT_TEST_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "LiveX Git Test",
  GIT_AUTHOR_EMAIL: "git-test@open-livex-wiki.local",
  GIT_COMMITTER_NAME: "LiveX Git Test",
  GIT_COMMITTER_EMAIL: "git-test@open-livex-wiki.local",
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

function makeDomainMd(domainId: string, title: string): string {
  return `---\nschema: domain-index/v1\ndomainId: ${domainId}\ntitle: ${title}\naliases:\n  - ${title}\nsummary: ${title} 领域说明\nmaintainers:\n  - "@maintainer"\n---\n\n## 域身份与边界\n\n负责 ${title} 的核心能力边界。\n`;
}

function makeSceneMd(opts: {
  sceneId: string;
  title: string;
  confidence?: number;
  dependsOn?: string[];
  repos?: Array<{ repo: string; commitId: string; paths?: string[] }>;
  anchors?: Array<{ repo: string; file: string; symbol?: string; kind?: string }>;
  pendingText?: string;
}): string {
  const confidence = opts.confidence ?? 0.95;
  const dependsYaml =
    opts.dependsOn && opts.dependsOn.length > 0
      ? `dependsOn:\n${opts.dependsOn.map((d) => `  - ${d}`).join("\n")}`
      : "dependsOn: []";
  const reposYaml =
    opts.repos && opts.repos.length > 0
      ? `repositories:\n${opts.repos
          .map(
            (r) =>
              `  - repo: ${r.repo}\n    gitUrl: https://example.com/${r.repo}.git\n    commitId: "${r.commitId}"${
                r.paths ? `\n    paths:\n${r.paths.map((p) => `      - "${p}"`).join("\n")}` : ""
              }`,
          )
          .join("\n")}`
      : "repositories: []";
  const anchorsYaml =
    opts.anchors && opts.anchors.length > 0
      ? `\nanchors:\n${opts.anchors
          .map(
            (a) =>
              `  - repo: ${a.repo}\n    file: ${a.file}${a.symbol ? `\n    symbol: ${a.symbol}` : ""}${
                a.kind ? `\n    kind: ${a.kind}` : ""
              }`,
          )
          .join("\n")}`
      : "";

  return `---\nschema: scene-index/v1\nsceneId: ${opts.sceneId}\ntitle: ${opts.title}\naliases:\n  - ${opts.title}\nsummary: ${opts.title} 场景知识\nmaintainers:\n  - "@maintainer"\nconfidence: ${confidence}\n${dependsYaml}\n${reposYaml}${anchorsYaml}\n---\n\n## 1. 业务背景\n\n${opts.title} 业务背景与核心架构。\n\n## 2. 变更历史\n\n- 2026-11-30: 初始化场景文档\n\n## 3. 链路详解\n\n### 核心接口链路：mtop.example.${opts.sceneId.replace(/-/g, "_")}.execute\n\nL1 -> L2 -> L3 -> L4\n\n## 4. 待确认项\n\n${opts.pendingText ?? "无"}\n`;
}

describe("analyzeDiffImpact (Real Local Working-Tree & Bare Git Repositories)", () => {
  it("tracks pinned-SHA to HEAD diffs, path/glob filters, broken symbol/file anchors, bare repos, and 1-hop dependents", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-diff-impact-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");
      const appServerDir = path.join(reposDir, "demo-app-server");
      const commonLibsWorkingDir = path.join(tmpDir, "common-libs-work");
      const commonLibsBareDir = path.join(reposDir, "demo-common-libs.git");

      // 1. Setup working-tree repo `demo-app-server`
      await initGitRepo(appServerDir);
      const appSha1 = await writeAndCommit(
        appServerDir,
        {
          "src/checkin/CheckInService.ts":
            "export class CheckInService {\n  doCheckIn() { return 10; }\n}\n",
          "src/unrelated/FeedController.ts": "export function loadFeed() {}\n",
          "configs/checkin.yaml": "points: 10\n",
        },
        "feat: initial app server",
      );

      // 2. Setup bare repo `demo-common-libs.git`
      await initGitRepo(commonLibsWorkingDir);
      const libsSha1 = await writeAndCommit(
        commonLibsWorkingDir,
        {
          "src/config/DemoConfig.ts":
            "export class DemoConfig {\n  static initBiz(id: string) { return id; }\n}\n",
        },
        "feat: initial common libs",
      );
      await git(tmpDir, ["clone", "--bare", commonLibsWorkingDir, commonLibsBareDir]);

      // 3. Create wiki pinned to appSha1 (7-char short SHA!) and libsSha1 (40-char SHA)
      await fs.mkdir(wikiDir, { recursive: true });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        `version: 1\nname: impact-test-wiki\ndomainsDir: domains\ninfrastructureDomains:\n  - business-infrastructure\n`,
        "utf8",
      );

      await fs.mkdir(path.join(wikiDir, "domains", "business-infrastructure", "demo-config-sdk"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(wikiDir, "domains", "business-infrastructure", "index.md"),
        makeDomainMd("business-infrastructure", "业务基建"),
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "business-infrastructure", "demo-config-sdk", "index.md"),
        `---\nschema: infrastructure-index/v1\nsceneId: demo-config-sdk\ntitle: 示例配置SDK\naliases: [DemoConfig]\nsummary: 配置SDK\nmaintainers: ["@infra"]\nrepositories:\n  - repo: demo-team/demo-common-libs\n    gitUrl: https://example.com/demo-team/demo-common-libs.git\n    commitId: "${libsSha1}"\nanchors:\n  - repo: demo-team/demo-common-libs\n    file: src/config/DemoConfig.ts\n    symbol: DemoConfig#initBiz\n    kind: function\n---\n\n## 适用场景\n\n共享配置接入。\n`,
        "utf8",
      );

      await fs.mkdir(path.join(wikiDir, "domains", "demo-growth", "daily-check-in"), {
        recursive: true,
      });
      await fs.mkdir(path.join(wikiDir, "domains", "demo-growth", "points-mall"), {
        recursive: true,
      });
      await fs.mkdir(path.join(wikiDir, "domains", "live-interaction", "red-packet-rain"), {
        recursive: true,
      });

      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "index.md"),
        makeDomainMd("demo-growth", "互动增长"),
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "live-interaction", "index.md"),
        makeDomainMd("live-interaction", "直播互动"),
        "utf8",
      );

      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "daily-check-in", "index.md"),
        makeSceneMd({
          sceneId: "daily-check-in",
          title: "每日签到",
          dependsOn: ["business-infrastructure/demo-config-sdk"],
          repos: [
            {
              repo: "demo-team/demo-app-server",
              commitId: appSha1.slice(0, 8),
              paths: ["src/checkin/**", "configs/*.yaml"],
            },
          ],
          anchors: [
            {
              repo: "demo-team/demo-app-server",
              file: "src/checkin/CheckInService.ts",
              symbol: "doCheckIn",
              kind: "function",
            },
          ],
        }),
        "utf8",
      );

      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "points-mall", "index.md"),
        makeSceneMd({
          sceneId: "points-mall",
          title: "积分商城",
          dependsOn: ["demo-growth/daily-check-in"],
        }),
        "utf8",
      );

      await fs.writeFile(
        path.join(wikiDir, "domains", "live-interaction", "red-packet-rain", "index.md"),
        makeSceneMd({
          sceneId: "red-packet-rain",
          title: "红包雨",
          dependsOn: ["business-infrastructure/demo-config-sdk", "demo-growth/daily-check-in"],
        }),
        "utf8",
      );

      // Case A: All repos at pinned SHA -> zero impact
      const cleanImpact = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(cleanImpact.hasUnreachableSources).toBe(false);
      expect(cleanImpact.impactedScenes).toEqual([]);
      expect(cleanImpact.repoStatuses.every((r) => r.reachable && r.upToDate)).toBe(true);

      // Case B: Commit touching ONLY `src/unrelated/FeedController.ts` (outside watched paths!)
      await writeAndCommit(
        appServerDir,
        {
          "src/unrelated/FeedController.ts": "export function loadFeed(limit = 20) {}\n",
        },
        "feat: update unrelated feed controller",
      );

      const filteredOutImpact = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(filteredOutImpact.impactedScenes).toEqual([]);
      const appStatusAfterUnrelated = filteredOutImpact.repoStatuses.find((r) =>
        r.repo.endsWith("demo-app-server"),
      );
      expect(appStatusAfterUnrelated?.commitCount).toBe(1);
      expect(appStatusAfterUnrelated?.changedFiles).toEqual(["src/unrelated/FeedController.ts"]);

      // Case C: Commit modifying `src/checkin/CheckInService.ts` AND renaming `doCheckIn` -> `doCheckInV2`
      await writeAndCommit(
        appServerDir,
        {
          "src/checkin/CheckInService.ts":
            "export class CheckInService {\n  doCheckInV2() { return 20; }\n}\n",
        },
        "refactor: rename doCheckIn to doCheckInV2",
      );

      // Also push a new commit to the BARE repository `demo-common-libs.git`!
      await writeAndCommit(
        commonLibsWorkingDir,
        {
          "src/config/DemoConfig.ts":
            "export class DemoConfig {\n  static initBiz(id: string, env = 'prod') { return id + ':' + env; }\n}\n",
        },
        "feat: add env param to DemoConfig.initBiz",
      );
      await git(commonLibsWorkingDir, ["push", commonLibsBareDir, "main:main"]);

      const fullImpact = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(fullImpact.hasUnreachableSources).toBe(false);
      expect(fullImpact.summary.directImpactedCount).toBe(2);
      expect(fullImpact.summary.dependentImpactedCount).toBe(2);
      expect(fullImpact.summary.brokenAnchorCount).toBe(1);
      expect(fullImpact.brokenAnchors[0]?.reason).toBe("symbol_missing");

      const byScene = new Map(fullImpact.impactedScenes.map((s) => [s.sceneId, s]));
      expect(byScene.get("business-infrastructure/demo-config-sdk")?.impactType).toBe("direct");
      expect(byScene.get("demo-growth/daily-check-in")?.impactType).toBe("direct");
      expect(byScene.get("demo-growth/points-mall")?.impactType).toBe("dependent");

      // `red-packet-rain` depends on BOTH `demo-config-sdk` and `daily-check-in`: both reasons must be merged!
      const redPacket = byScene.get("live-interaction/red-packet-rain");
      expect(redPacket?.impactType).toBe("dependent");
      expect(redPacket?.reasons).toHaveLength(2);
      expect(redPacket?.matchedRepos).toEqual([
        "demo-team/demo-app-server",
        "demo-team/demo-common-libs",
      ]);

      // Verify `includeDependents: false` omits 1-hop dependents
      const directOnly = await analyzeDiffImpact(wikiDir, {
        reposDir,
        includeDependents: false,
      });
      expect(directOnly.impactedScenes.map((s) => s.sceneId)).toEqual([
        "business-infrastructure/demo-config-sdk",
        "demo-growth/daily-check-in",
      ]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("NEVER infers zero impact when a repository is unreachable or pinnedCommitId is missing", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-diff-unreachable-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");
      const existingRepoDir = path.join(reposDir, "existing-repo");

      await initGitRepo(existingRepoDir);
      await writeAndCommit(existingRepoDir, { "src/index.ts": "export const x = 1;\n" }, "init");

      await fs.mkdir(path.join(wikiDir, "domains", "demo-growth", "missing-sha-scene"), {
        recursive: true,
      });
      await fs.mkdir(path.join(wikiDir, "domains", "demo-growth", "unreachable-repo-scene"), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        "name: unreachable-wiki\n",
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "index.md"),
        makeDomainMd("demo-growth", "互动增长"),
        "utf8",
      );

      // Scene 1: repo exists, but pinnedCommitId `deadbeefdeadbeef` is NOT in history
      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "missing-sha-scene", "index.md"),
        makeSceneMd({
          sceneId: "missing-sha-scene",
          title: "缺失SHA场景",
          repos: [{ repo: "demo-team/existing-repo", commitId: "deadbeefdeadbeef" }],
        }),
        "utf8",
      );

      // Scene 2: repo directory does not exist at all + anchor file missing repo
      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "unreachable-repo-scene", "index.md"),
        makeSceneMd({
          sceneId: "unreachable-repo-scene",
          title: "不可达仓库场景",
          repos: [{ repo: "demo-team/ghost-repo", commitId: "0123456789abcdef" }],
          anchors: [{ repo: "demo-team/ghost-repo", file: "src/Ghost.ts", symbol: "Ghost" }],
        }),
        "utf8",
      );

      const result = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(result.hasUnreachableSources).toBe(true);
      expect(result.summary.unreachableRepoCount).toBe(2);
      expect(result.brokenAnchors[0]?.reason).toBe("repo_unreachable");

      for (const scene of result.impactedScenes) {
        expect(scene.impactType).toBe("unverified_source");
      }
      expect(result.impactedScenes.map((s) => s.sceneId)).toEqual([
        "demo-growth/missing-sha-scene",
        "demo-growth/unreachable-repo-scene",
      ]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("evaluateGovernanceGate (Real Local Git Commits & Tiered Auto-Merge Policy)", () => {
  it("classifies auto_merge, maintainer_review (low confidence, pending items, infra, domain, config, delete, rename, single-commit), and blocked", async () => {
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-gate-git-"));
    try {
      await initGitRepo(wikiDir);

      // Commit 1 (Single-commit repository!): scaffold base wiki with domain + infra + initial scene
      await writeAndCommit(
        wikiDir,
        {
          "wiki.config.yaml":
            "version: 1\nname: gate-test-wiki\ndomainsDir: domains\ninfrastructureDomains:\n  - business-infrastructure\n",
          "AGENTS.md": "# Wiki Contract\n",
          CODEOWNERS: "* @maintainer\n",
          "domains/business-infrastructure/index.md": makeDomainMd(
            "business-infrastructure",
            "业务基建",
          ),
          "domains/business-infrastructure/demo-config-sdk/index.md": `---\nschema: infrastructure-index/v1\nsceneId: demo-config-sdk\ntitle: 配置SDK\naliases: [DemoConfig]\nsummary: 配置SDK\nmaintainers: ["@infra"]\n---\n\n## 适用场景\n\n配置说明。\n`,
          "domains/business-infrastructure/demo-config-sdk/initBiz.md": "# initBiz\n\n初始化。\n",
          "domains/demo-growth/index.md": makeDomainMd("demo-growth", "互动增长"),
          "domains/demo-growth/daily-check-in/index.md": makeSceneMd({
            sceneId: "daily-check-in",
            title: "每日签到",
            confidence: 0.95,
            dependsOn: ["business-infrastructure/demo-config-sdk"],
          }),
        },
        "chore: initial wiki commit",
      );

      // Single-commit repo check (where HEAD~1 does NOT exist): should NOT throw and requires maintainer_review (since config/domain/infra were added in root commit)
      const singleCommitGate = await evaluateGovernanceGate(wikiDir);
      expect(singleCommitGate.decision).toBe("maintainer_review");
      expect(singleCommitGate.changedFiles.length).toBeGreaterThanOrEqual(5);

      // Single-commit repo with dirty working-tree scene update (confidence >= 0.9, zero pending) -> auto_merge!
      await fs.writeFile(
        path.join(wikiDir, "domains", "demo-growth", "daily-check-in", "index.md"),
        makeSceneMd({
          sceneId: "daily-check-in",
          title: "每日签到（补充链路说明）",
          confidence: 0.95,
          dependsOn: ["business-infrastructure/demo-config-sdk"],
        }),
        "utf8",
      );
      const singleCommitDirtyGate = await evaluateGovernanceGate(wikiDir);
      expect(singleCommitDirtyGate.decision).toBe("auto_merge");

      // Commit 2: Clean high-confidence `scene-index/v1` addition -> `auto_merge`
      const baseMainSha = await git(wikiDir, ["rev-parse", "HEAD"]);
      const autoMergeSha = await writeAndCommit(
        wikiDir,
        {
          "domains/demo-growth/points-mall/index.md": makeSceneMd({
            sceneId: "points-mall",
            title: "积分商城",
            confidence: 0.9,
            dependsOn: ["demo-growth/daily-check-in"],
          }),
        },
        "feat(wiki): add points-mall scene with high confidence",
      );

      const autoMergeGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: baseMainSha,
        headRef: autoMergeSha,
        strict: true,
      });
      expect(autoMergeGate.decision).toBe("auto_merge");
      expect(autoMergeGate.validation.valid).toBe(true);

      // Commit 2b: Adding a sibling `detail` doc (`faq.md`) under a regular scene -> `maintainer_review` (strict scene-index/v1 allowlist)
      const sceneDetailSha = await writeAndCommit(
        wikiDir,
        {
          "domains/demo-growth/points-mall/faq.md": "# FAQ\n\n补充说明。\n",
        },
        "docs(wiki): add points-mall faq detail doc",
      );
      const sceneDetailGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: autoMergeSha,
        headRef: sceneDetailSha,
        strict: true,
      });
      expect(sceneDetailGate.decision).toBe("maintainer_review");
      expect(sceneDetailGate.reasons.some((r) => r.includes("detail document change"))).toBe(true);

      // Commit 3: Scene with confidence < 0.9 (0.85) -> `maintainer_review`
      const lowConfSha = await writeAndCommit(
        wikiDir,
        {
          "domains/demo-growth/points-mall/index.md": makeSceneMd({
            sceneId: "points-mall",
            title: "积分商城",
            confidence: 0.85,
            dependsOn: ["demo-growth/daily-check-in"],
          }),
        },
        "docs(wiki): lower confidence on points-mall",
      );
      const lowConfGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: sceneDetailSha,
        headRef: lowConfSha,
      });
      expect(lowConfGate.decision).toBe("maintainer_review");
      expect(lowConfGate.reasons.some((r) => r.includes("below auto-merge threshold"))).toBe(true);

      // Commit 4: Scene with confidence >= 0.95 BUT unresolved `4. 待确认项` -> `maintainer_review`
      const pendingSha = await writeAndCommit(
        wikiDir,
        {
          "domains/demo-growth/points-mall/index.md": makeSceneMd({
            sceneId: "points-mall",
            title: "积分商城",
            confidence: 0.95,
            dependsOn: ["demo-growth/daily-check-in"],
            pendingText: "- 待与风控团队确认单日兑换上限阈值",
          }),
        },
        "docs(wiki): add pending confirmation item",
      );
      const pendingGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: lowConfSha,
        headRef: pendingSha,
      });
      expect(pendingGate.decision).toBe("maintainer_review");
      expect(pendingGate.reasons.some((r) => r.includes("Pending Confirmations"))).toBe(true);

      // Commit 5: Edit sibling detail doc inside infrastructure scene (`initBiz.md`) -> `maintainer_review`
      // First clean up points-mall pending item so ONLY infra detail triggers review
      const cleanAgainSha = await writeAndCommit(
        wikiDir,
        {
          "domains/demo-growth/points-mall/index.md": makeSceneMd({
            sceneId: "points-mall",
            title: "积分商城",
            confidence: 0.95,
            dependsOn: ["demo-growth/daily-check-in"],
          }),
        },
        "docs(wiki): resolve pending item",
      );
      const infraDetailSha = await writeAndCommit(
        wikiDir,
        {
          "domains/business-infrastructure/demo-config-sdk/initBiz.md":
            "# initBiz\n\n更新共享接入参数约束。\n",
        },
        "docs(infra): update initBiz detail doc",
      );
      const infraDetailGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: cleanAgainSha,
        headRef: infraDetailSha,
      });
      expect(infraDetailGate.decision).toBe("maintainer_review");
      expect(infraDetailGate.reasons.some((r) => r.includes("infrastructure detail"))).toBe(true);

      // Commit 6: Governance file (`CODEOWNERS`) modification -> `maintainer_review`
      const codeownersSha = await writeAndCommit(
        wikiDir,
        {
          CODEOWNERS: "* @maintainer @lead\n",
        },
        "chore: update CODEOWNERS",
      );
      const codeownersGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: infraDetailSha,
        headRef: codeownersSha,
      });
      expect(codeownersGate.decision).toBe("maintainer_review");
      expect(codeownersGate.reasons.some((r) => r.includes("Governance/configuration"))).toBe(true);

      // Commit 7: Rename scene detail doc (`faq.md` -> `guide.md`) and delete it -> `maintainer_review`
      await git(wikiDir, [
        "mv",
        "domains/demo-growth/points-mall/faq.md",
        "domains/demo-growth/points-mall/guide.md",
      ]);
      await git(wikiDir, ["commit", "-m", "docs: rename faq to guide"]);
      const renameSha = await git(wikiDir, ["rev-parse", "HEAD"]);
      const renameGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: codeownersSha,
        headRef: renameSha,
      });
      expect(renameGate.decision).toBe("maintainer_review");
      expect(renameGate.reasons.some((r) => r.includes("File renamed"))).toBe(true);

      await git(wikiDir, ["rm", "domains/demo-growth/points-mall/guide.md"]);
      await git(wikiDir, ["commit", "-m", "docs: delete guide"]);
      const deleteSha = await git(wikiDir, ["rev-parse", "HEAD"]);
      const deleteGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: renameSha,
        headRef: deleteSha,
      });
      expect(deleteGate.decision).toBe("maintainer_review");
      expect(deleteGate.reasons.some((r) => r.includes("File deleted"))).toBe(true);

      // Commit 8: Introduce dangling `dependsOn` reference -> `blocked`
      const blockedSha = await writeAndCommit(
        wikiDir,
        {
          "domains/demo-growth/points-mall/index.md": makeSceneMd({
            sceneId: "points-mall",
            title: "积分商城",
            confidence: 0.95,
            dependsOn: ["demo-growth/does-not-exist"],
          }),
        },
        "docs: broken dependency",
      );
      const blockedGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: deleteSha,
        headRef: blockedSha,
      });
      expect(blockedGate.decision).toBe("blocked");
      expect(blockedGate.validation.valid).toBe(false);
    } finally {
      await fs.rm(wikiDir, { recursive: true, force: true });
    }
  });
});
