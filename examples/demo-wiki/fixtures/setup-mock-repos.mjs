import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NULL_DEVICE = process.platform === "win32" ? "NUL" : "/dev/null";

function makeGitEnv(isoDate) {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "Demo Bot",
    GIT_AUTHOR_EMAIL: "demo@example.com",
    GIT_AUTHOR_DATE: isoDate,
    GIT_COMMITTER_NAME: "Demo Bot",
    GIT_COMMITTER_EMAIL: "demo@example.com",
    GIT_COMMITTER_DATE: isoDate,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: NULL_DEVICE,
  };
}

function runGit(cwd, args, isoDate = "2026-01-01T00:00:00Z") {
  return execFileSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args],
    {
      cwd,
      env: makeGitEnv(isoDate),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  ).trim();
}

function writeFilesLf(repoDir, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, ...relPath.split("/"));
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const normalized = content.replace(/\r\n/g, "\n");
    fs.writeFileSync(absPath, normalized, "utf8");
  }
}

function initDeterministicRepo(targetReposDir, dirName, commits) {
  const repoDir = path.join(targetReposDir, dirName);
  fs.rmSync(repoDir, { recursive: true, force: true });
  fs.mkdirSync(repoDir, { recursive: true });

  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "core.autocrlf", "false"]);
  runGit(repoDir, ["config", "core.eol", "lf"]);
  runGit(repoDir, ["config", "user.name", "Demo Bot"]);
  runGit(repoDir, ["config", "user.email", "demo@example.com"]);

  const shas = [];
  for (const commit of commits) {
    writeFilesLf(repoDir, commit.files);
    runGit(repoDir, ["add", "-A"], commit.date);
    runGit(repoDir, ["commit", "-m", commit.message], commit.date);
    const sha = runGit(repoDir, ["rev-parse", "HEAD"], commit.date);
    shas.push(sha);
  }

  return {
    dir: repoDir,
    baseCommitId: shas[0],
    headCommitId: shas[shas.length - 1],
    commits: shas,
  };
}

/**
 * Creates deterministic local Git repository fixtures for `examples/demo-wiki/`.
 *
 * Commit 1 in each repository produces a 100% deterministic 40-char Git SHA matching
 * the `commitId` pins in `examples/demo-wiki/domains/**\/index.md`.
 * `demo-app-server` additionally includes Commit 2 on `HEAD` modifying `src/checkin/CheckinService.ts`
 * so `olw diff-impact` detects real pinned-SHA -> HEAD changes out of the box.
 */
export function setupMockRepos(targetReposDir) {
  const resolvedTarget = path.resolve(targetReposDir);
  fs.mkdirSync(resolvedTarget, { recursive: true });

  const demoAppServer = initDeterministicRepo(resolvedTarget, "demo-app-server", [
    {
      date: "2026-01-01T00:00:00Z",
      message: "feat: initial checkin and points mall services",
      files: {
        "src/checkin/CheckinController.ts": `import { CheckinService } from "./CheckinService.js";

export class CheckinController {
  constructor(private readonly checkinService: CheckinService) {}

  /** MTOP entry: mtop.example.checkin.init */
  async initCheckinHome(userId: string) {
    return this.checkinService.loadCheckinHome(userId);
  }

  /** MTOP entry: mtop.example.checkin.do */
  async doDailyCheckin(userId: string, bizDate: string) {
    return this.checkinService.doCheckin(userId, bizDate);
  }
}
`,
        "src/checkin/CheckinService.ts": `export interface CheckinConfig {
  basePoints: number;
  streakBonusThreshold: number;
  streakBonusPoints: number;
}

export class CheckinService {
  async loadCheckinHome(userId: string) {
    return { userId, checkedInToday: false, streakDays: 2 };
  }

  evaluateStreakBonus(streakDays: number, config: CheckinConfig): number {
    return streakDays >= config.streakBonusThreshold ? config.streakBonusPoints : 0;
  }

  async doCheckin(userId: string, bizDate: string) {
    const config: CheckinConfig = {
      basePoints: 10,
      streakBonusThreshold: 7,
      streakBonusPoints: 50,
    };
    const bonus = this.evaluateStreakBonus(3, config);
    return { userId, bizDate, pointsGranted: config.basePoints + bonus };
  }
}
`,
        "src/mall/PointsMallController.ts": `import { PointsMallService } from "./PointsMallService.js";

export class PointsMallController {
  constructor(private readonly mallService: PointsMallService) {}

  /** MTOP entry: mtop.example.mall.exchange */
  async exchangeReward(userId: string, skuId: string, requestId: string) {
    return this.mallService.redeemPointsForReward(userId, skuId, requestId);
  }
}
`,
        "src/mall/PointsMallService.ts": `export class PointsMallService {
  async redeemPointsForReward(userId: string, skuId: string, requestId: string) {
    return {
      orderId: \`mall-\${requestId}\`,
      userId,
      skuId,
      status: "FULFILLED",
    };
  }
}
`,
      },
    },
    {
      date: "2026-01-15T08:00:00Z",
      message: "feat(checkin): add weekend double-points multiplier to streak bonus",
      files: {
        "src/checkin/CheckinService.ts": `export interface CheckinConfig {
  basePoints: number;
  streakBonusThreshold: number;
  streakBonusPoints: number;
  weekendMultiplier?: number;
}

export class CheckinService {
  async loadCheckinHome(userId: string) {
    return { userId, checkedInToday: false, streakDays: 2 };
  }

  evaluateStreakBonus(streakDays: number, config: CheckinConfig, isWeekend = false): number {
    const rawBonus = streakDays >= config.streakBonusThreshold ? config.streakBonusPoints : 0;
    const multiplier = isWeekend ? (config.weekendMultiplier ?? 2) : 1;
    return rawBonus * multiplier;
  }

  async doCheckin(userId: string, bizDate: string) {
    const config: CheckinConfig = {
      basePoints: 10,
      streakBonusThreshold: 7,
      streakBonusPoints: 50,
      weekendMultiplier: 2,
    };
    const bonus = this.evaluateStreakBonus(3, config, false);
    return { userId, bizDate, pointsGranted: config.basePoints + bonus };
  }
}
`,
      },
    },
  ]);

  const demoCommonLibs = initDeterministicRepo(resolvedTarget, "demo-common-libs", [
    {
      date: "2026-01-01T00:00:00Z",
      message: "feat: initial DemoConfig and ExperimentAbSdk libraries",
      files: {
        "src/config/DemoConfig.ts": `export interface ConfigKey {
  bizCode: string;
  subBizCode: string;
  schemaCode: string;
}

export class DemoConfig {
  private static readonly initialized = new Set<string>();

  static initBiz(bizCode: string): void {
    DemoConfig.initialized.add(bizCode);
  }

  static getData<T>(key: ConfigKey, fallback: T): T {
    if (!DemoConfig.initialized.has(key.bizCode)) {
      return fallback;
    }
    return fallback;
  }
}
`,
        "src/experiment/ExperimentAbSdk.ts": `export interface ExperimentAssignment {
  experimentKey: string;
  bucket: "control" | "treatment_a" | "treatment_b";
}

export class ExperimentAbSdk {
  static assignBucket(experimentKey: string, userId: string): ExperimentAssignment {
    const bucket = userId.length % 2 === 0 ? "treatment_a" : "control";
    return { experimentKey, bucket };
  }

  static exposeVariation(experimentKey: string, userId: string, bucket: string): void {
    void experimentKey;
    void userId;
    void bucket;
  }
}
`,
      },
    },
  ]);

  const liveInteractionService = initDeterministicRepo(resolvedTarget, "live-interaction-service", [
    {
      date: "2026-01-01T00:00:00Z",
      message: "feat: initial live room red-packet rain service",
      files: {
        "src/redpacket/RedPacketRainController.ts": `import { RedPacketRainService } from "./RedPacketRainService.js";

export class RedPacketRainController {
  constructor(private readonly rainService: RedPacketRainService) {}

  /** MTOP entry: mtop.example.live.redpacket.trigger */
  async triggerRedPacketRain(roomId: string, anchorId: string, campaignId: string) {
    return this.rainService.dispatchRoomRain(roomId, anchorId, campaignId);
  }

  /** MTOP entry: mtop.example.live.redpacket.claim */
  async claimRedPacket(roomId: string, userId: string, rainId: string) {
    return this.rainService.settleRedPacketPoints(roomId, userId, rainId);
  }
}
`,
        "src/redpacket/RedPacketRainService.ts": `export class RedPacketRainService {
  async dispatchRoomRain(roomId: string, anchorId: string, campaignId: string) {
    return {
      rainId: \`rain-\${roomId}-\${campaignId}\`,
      anchorId,
      durationSec: 15,
    };
  }

  async settleRedPacketPoints(roomId: string, userId: string, rainId: string) {
    return {
      roomId,
      userId,
      rainId,
      pointsEarned: 25,
    };
  }
}
`,
      },
    },
  ]);

  return {
    reposDir: resolvedTarget,
    repos: {
      "demo-team/demo-app-server": demoAppServer,
      "demo-team/demo-common-libs": demoCommonLibs,
      "demo-team/live-interaction-service": liveInteractionService,
    },
  };
}

const isCli =
  process.argv[1] !== undefined &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isCli) {
  const targetDir = process.argv[2] ?? path.resolve(process.cwd(), ".tmp-demo-repos");
  const result = setupMockRepos(targetDir);
  console.log(JSON.stringify(result, null, 2));
}
