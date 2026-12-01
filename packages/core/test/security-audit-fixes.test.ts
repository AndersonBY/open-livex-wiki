import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import * as BrowserEntry from "../src/browser.js";
import {
  analyzeDiffImpact,
  discoverScenes,
  evaluateGovernanceGate,
  getRelations,
  isBareGitRepository,
  loadWiki,
  normalizeGitUrlKey,
  parseSafeYaml,
  resolveLocalRepoDir,
  resolveSceneRepoLocalPaths,
  sanitizeGitRemoteUrl,
  stringifySafeYaml,
  tokenizeDiscoveryQuery,
  validateWiki,
  WikiConfigSchema,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Audit Remediation Bot",
  GIT_AUTHOR_EMAIL: "audit@open-livex-wiki.local",
  GIT_COMMITTER_NAME: "Audit Remediation Bot",
  GIT_COMMITTER_EMAIL: "audit@open-livex-wiki.local",
};

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args],
    { cwd, env: GIT_ENV },
  );
  return stdout.trim();
}

async function initRepo(repoDir: string): Promise<void> {
  await fs.mkdir(repoDir, { recursive: true });
  await git(repoDir, ["init", "-b", "main"]);
}

async function commitFiles(
  repoDir: string,
  files: Record<string, string>,
  message: string,
): Promise<string> {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(repoDir, ...relPath.split("/"));
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, content, "utf8");
  }
  await git(repoDir, ["add", "-A"]);
  await git(repoDir, ["commit", "-m", message]);
  return git(repoDir, ["rev-parse", "HEAD"]);
}

function makeDomainDoc(domainId: string, title: string): string {
  return [
    "---",
    "schema: domain-index/v1",
    `domainId: ${domainId}`,
    `title: ${JSON.stringify(title)}`,
    "aliases: []",
    `summary: ${JSON.stringify(`${title} boundary`)}`,
    'maintainers: ["@owner"]',
    "---",
    "",
    "## Domain Identity & Boundaries",
    "",
    `Owns ${title}.`,
    "",
  ].join("\n");
}

function makeSceneDoc(opts: {
  sceneId: string;
  title: string;
  confidence?: number;
  dependsOn?: string[];
  repos?: Array<{ repo: string; gitUrl?: string; commitId: string; paths?: string[] }>;
  anchors?: Array<{ repo: string; file: string; symbol?: string; kind?: string }>;
  chainHeading?: string;
  l2Line?: string;
  pending?: string;
}): string {
  const conf = opts.confidence ?? 0.95;
  const fmObj: Record<string, unknown> = {
    schema: "scene-index/v1",
    sceneId: opts.sceneId,
    title: opts.title,
    aliases: [],
    summary: `${opts.title} summary`,
    maintainers: ["@owner"],
    confidence: conf,
    dependsOn: opts.dependsOn ?? [],
    repositories: (opts.repos ?? []).map((r) => ({
      repo: r.repo,
      gitUrl: r.gitUrl ?? `https://github.com/${r.repo}.git`,
      commitId: r.commitId,
      ...(r.paths ? { paths: r.paths } : {}),
    })),
    ...(opts.anchors ? { anchors: opts.anchors } : {}),
  };

  return [
    "---",
    stringifySafeYaml(fmObj).trimEnd(),
    "---",
    "",
    "## 1. Business Background",
    "",
    `${opts.title} background.`,
    "",
    "## 2. Change History",
    "",
    "- 2026-12-01: init",
    "",
    "## 3. Chain Details",
    "",
    opts.chainHeading ?? `### Main Chain: POST /api/${opts.sceneId}`,
    "",
    "- **L1 Entry**: `Controller#handle`",
    opts.l2Line ?? "- **L2 Orchestration**: `Coordinator#run`",
    "- **L3 Core**: `Engine#execute`",
    "- **L4 Storage**: `db_table`",
    "",
    "## 4. Pending Confirmations",
    "",
    opts.pending ?? "None",
    "",
  ].join("\n");
}

describe("Security Audit Remediation — [01 & 14] URL Sanitizer, Port/Namespace URL Key, & Lossless YAML", () => {
  it("strips credentials across HTTPS/SSH/Git/SCP URLs while preserving SCP user@host and non-default ports", () => {
    expect(BrowserEntry.sanitizeGitRemoteUrl).toBe(sanitizeGitRemoteUrl);

    expect(sanitizeGitRemoteUrl("https://oauth2:ghp_SUPER_SECRET@github.com/org/repo.git")).toBe(
      "https://github.com/org/repo.git",
    );
    expect(sanitizeGitRemoteUrl("https://ghp_TOKEN_ONLY@github.com/org/repo.git")).toBe(
      "https://github.com/org/repo.git",
    );
    expect(
      sanitizeGitRemoteUrl(
        "https://ci-user:glpat-secret@gitlab.example.com:8443/group/subgroup/service.git",
      ),
    ).toBe("https://gitlab.example.com:8443/group/subgroup/service.git");
    expect(
      sanitizeGitRemoteUrl("ssh://git:ssh_secret@gitlab.example.com:2222/group/subgroup/repo.git"),
    ).toBe("ssh://gitlab.example.com:2222/group/subgroup/repo.git");
    expect(sanitizeGitRemoteUrl("git@github.com:org/repo.git")).toBe("git@github.com:org/repo.git");
    expect(sanitizeGitRemoteUrl("deploy:top_secret_pw@gitlab.example.com:group/sub/repo.git")).toBe(
      "deploy@gitlab.example.com:group/sub/repo.git",
    );
    expect(sanitizeGitRemoteUrl(":top_secret_pw@gitlab.example.com:group/sub/repo.git")).toBe(
      "gitlab.example.com:group/sub/repo.git",
    );

    // Non-default port & full multi-segment namespace preservation + idempotency
    const sshCustomPort = normalizeGitUrlKey(
      "ssh://git:secret@gitlab.example.com:2222/group/subgroup/deep/service.git",
    );
    expect(sshCustomPort).toBe("gitlab.example.com:2222/group/subgroup/deep/service");
    expect(normalizeGitUrlKey(sshCustomPort)).toBe(sshCustomPort);

    const httpsCustomPort = normalizeGitUrlKey(
      "https://user:token@gitlab.example.com:8443/group/subgroup/service.git",
    );
    expect(httpsCustomPort).toBe("gitlab.example.com:8443/group/subgroup/service");
    expect(normalizeGitUrlKey(httpsCustomPort)).toBe(httpsCustomPort);

    // Default ports (:443, :80, :22, :9418) collapse cleanly to match SCP `git@host:path`
    expect(normalizeGitUrlKey("https://github.com:443/org/sub/repo.git")).toBe(
      "github.com/org/sub/repo",
    );
    expect(normalizeGitUrlKey("ssh://git@github.com:22/org/sub/repo.git")).toBe(
      "github.com/org/sub/repo",
    );
    expect(normalizeGitUrlKey("git@github.com:org/sub/repo.git")).toBe("github.com/org/sub/repo");
  });

  it("round-trips scientific-notation kebab IDs ('1e3') and empty arrays ([]) losslessly via stringifySafeYaml", () => {
    const configInput = {
      version: 1,
      name: "1e3",
      domainsDir: "domains",
      infrastructureDomains: [] as string[],
      repositories: [] as unknown[],
      governance: {
        autoMergeMinConfidence: 0.9,
        requireZeroPendingForAutoMerge: true,
        protectedSchemas: [] as Array<
          "domain-index/v1" | "infrastructure-index/v1" | "scene-index/v1"
        >,
      },
    };

    const validatedBefore = WikiConfigSchema.parse(configInput);
    const yamlText = stringifySafeYaml(validatedBefore);
    const parsedBack = parseSafeYaml(yamlText) as Record<string, unknown>;
    const validatedAfter = WikiConfigSchema.parse(parsedBack);

    expect(typeof parsedBack.name).toBe("string");
    expect(validatedAfter.name).toBe("1e3");
    expect(validatedAfter.infrastructureDomains).toEqual([]);
    expect(validatedAfter.repositories).toEqual([]);
    expect(validatedAfter.governance?.protectedSchemas).toEqual([]);

    // Also verify string scalars that resemble YAML booleans/null/numbers stay strings
    const trickyStrings = { a: "true", b: "false", c: "null", d: "0123", e: "0x10", f: "1e3" };
    expect(parseSafeYaml(stringifySafeYaml(trickyStrings))).toEqual(trickyStrings);
  });
});

describe("Security Audit Remediation — [03, 04 & 05] Gate Snapshot Isolation, Allowlist & Draft Guard", () => {
  it("[03] audits the exact Git commit B snapshot even when local working tree has dirty uncommitted edits", async () => {
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-gate-snap-"));
    try {
      await initRepo(wikiDir);

      const shaA = await commitFiles(
        wikiDir,
        {
          "wiki.config.yaml": "version: 1\nname: snap-wiki\ndomainsDir: domains\n",
          "domains/biz/index.md": makeDomainDoc("biz", "Core Biz"),
          "domains/biz/checkout/index.md": makeSceneDoc({
            sceneId: "checkout",
            title: "Checkout",
            confidence: 0.95,
          }),
        },
        "chore: baseline commit A",
      );

      // Commit B has low confidence `0.6` (must NOT auto-merge!)
      const shaB = await commitFiles(
        wikiDir,
        {
          "domains/biz/checkout/index.md": makeSceneDoc({
            sceneId: "checkout",
            title: "Checkout Updated",
            confidence: 0.6,
          }),
        },
        "docs: commit B with 0.6 confidence",
      );

      // Dirty local working tree overwrites `checkout/index.md` to `confidence: 0.99` WITHOUT committing!
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "checkout", "index.md"),
        makeSceneDoc({
          sceneId: "checkout",
          title: "Dirty Local Override",
          confidence: 0.99,
        }),
        "utf8",
      );

      const gateCommitB = await evaluateGovernanceGate(wikiDir, {
        baseRef: shaA,
        headRef: shaB,
        strict: true,
      });
      expect(gateCommitB.decision).toBe("maintainer_review");
      expect(gateCommitB.touchedScenes[0]?.confidence).toBe(0.6);
      expect(gateCommitB.reasons.some((r) => r.includes("0.6"))).toBe(true);

      // Explicit WORKTREE mode inspects the uncommitted working tree (`0.99`)
      const gateWorktree = await evaluateGovernanceGate(wikiDir, {
        baseRef: shaA,
        headRef: "WORKTREE",
        strict: true,
      });
      expect(gateWorktree.decision).toBe("auto_merge");
      expect(gateWorktree.touchedScenes[0]?.confidence).toBe(0.99);

      // Reverse direction: Commit C is valid `0.95`, while dirty working tree is broken YAML -> auditing C still passes!
      const shaC = await commitFiles(
        wikiDir,
        {
          "domains/biz/checkout/index.md": makeSceneDoc({
            sceneId: "checkout",
            title: "Checkout Verified",
            confidence: 0.95,
          }),
        },
        "docs: commit C verified 0.95",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "checkout", "index.md"),
        "---\nbroken: [unclosed\n---\n",
        "utf8",
      );

      const gateCommitC = await evaluateGovernanceGate(wikiDir, {
        baseRef: shaB,
        headRef: shaC,
        strict: true,
      });
      expect(gateCommitC.decision).toBe("auto_merge");
    } finally {
      await fs.rm(wikiDir, { recursive: true, force: true });
    }
  });

  it("[04 & 05] routes regular scene detail docs and unedited scaffold/zero-SHA drafts to maintainer_review", async () => {
    const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-gate-allowlist-"));
    try {
      await initRepo(wikiDir);

      const baseSha = await commitFiles(
        wikiDir,
        {
          "wiki.config.yaml": "version: 1\nname: allowlist-wiki\ndomainsDir: domains\n",
          "domains/biz/index.md": makeDomainDoc("biz", "Core Biz"),
          "domains/biz/orders/index.md": makeSceneDoc({
            sceneId: "orders",
            title: "Orders",
            confidence: 0.96,
          }),
        },
        "chore: base",
      );

      // [04] Adding ONLY `notes.md` (`schema === "detail"`) under a clean scene -> `maintainer_review`!
      const detailSha = await commitFiles(
        wikiDir,
        {
          "domains/biz/orders/notes.md": "# Notes\n\nExtra detail doc.\n",
        },
        "docs: add notes.md detail doc",
      );
      const detailGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: baseSha,
        headRef: detailSha,
      });
      expect(detailGate.decision).toBe("maintainer_review");
      expect(detailGate.changedFiles[0]?.schema).toBe("detail");

      // [05] Adding a high-confidence scene that still has `<API / Handler>` or `<Service / Coordinator>` or `0000...` SHA
      const draftSha = await commitFiles(
        wikiDir,
        {
          "domains/biz/raw-draft/index.md": makeSceneDoc({
            sceneId: "raw-draft",
            title: "Raw Scaffold Draft",
            confidence: 0.95,
            chainHeading: "### Chain 1: Primary Entry (<API / Handler>)",
            l2Line: "- **L2 Orchestration**: <Service / Coordinator>",
            repos: [
              {
                repo: "acme/orders-svc",
                commitId: "0000000000000000000000000000000000000000",
              },
            ],
          }),
        },
        "docs: add unedited draft scene",
      );

      const nonStrictVal = await validateWiki(wikiDir, { strict: false });
      expect(nonStrictVal.valid).toBe(true);
      expect(nonStrictVal.issues.some((i) => i.code === "PLACEHOLDER_CONTENT")).toBe(true);

      const strictVal = await validateWiki(wikiDir, { strict: true });
      expect(strictVal.valid).toBe(false);

      const draftGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: detailSha,
        headRef: draftSha,
        strict: false,
      });
      expect(draftGate.decision).toBe("maintainer_review");
      expect(draftGate.reasons.some((r) => r.includes("unverified draft placeholders"))).toBe(true);

      // Replacing placeholders and zero-SHA with verified evidence unlocks `auto_merge`
      const verifiedSha = await commitFiles(
        wikiDir,
        {
          "domains/biz/raw-draft/index.md": makeSceneDoc({
            sceneId: "raw-draft",
            title: "Verified Scene",
            confidence: 0.95,
            repos: [
              {
                repo: "acme/orders-svc",
                commitId: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
              },
            ],
          }),
        },
        "docs: fill verified chain and commit SHA",
      );
      const verifiedGate = await evaluateGovernanceGate(wikiDir, {
        baseRef: draftSha,
        headRef: verifiedSha,
        strict: true,
      });
      expect(verifiedGate.decision).toBe("auto_merge");
    } finally {
      await fs.rm(wikiDir, { recursive: true, force: true });
    }
  });
});

describe("Security Audit Remediation — [09, 10, 11, 12 & 13] Loader, Repo Resolution, Diff-Impact & Anchors", () => {
  it("[11] distinguishes missing wiki, valid bare wiki without domains/, and incomplete wiki with parseErrors", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-loader-"));
    try {
      // 1. Non-existent typo directory -> `valid: false` (`MISSING_WIKI_CONFIG`)
      const missingDir = path.join(tmpDir, "does-not-exist-typo");
      const missingVal = await validateWiki(missingDir, { strict: false });
      expect(missingVal.valid).toBe(false);
      expect(missingVal.issues.some((i) => i.code === "MISSING_WIKI_CONFIG")).toBe(true);

      // 2. Existing directory without `wiki.config.yaml` -> `configExists: false`, `valid: false`
      const uninitDir = path.join(tmpDir, "empty-folder");
      await fs.mkdir(uninitDir, { recursive: true });
      const loadedUninit = await loadWiki(uninitDir);
      expect(loadedUninit.configExists).toBe(false);
      const uninitVal = await validateWiki(loadedUninit);
      expect(uninitVal.valid).toBe(false);
      expect(uninitVal.issues.some((i) => i.code === "MISSING_WIKI_CONFIG")).toBe(true);

      // 3. Valid `--bare` wiki (`wiki.config.yaml` present, `domains/` not yet created on disk) -> `valid: true`
      const bareDir = path.join(tmpDir, "bare-wiki");
      await fs.mkdir(bareDir, { recursive: true });
      await fs.writeFile(path.join(bareDir, "wiki.config.yaml"), "version: 1\nname: bare-wiki\n");
      const loadedBare = await loadWiki(bareDir, { strict: true });
      expect(loadedBare.configExists).toBe(true);
      expect(loadedBare.domains.size).toBe(0);
      expect(loadedBare.scenes.size).toBe(0);
      const bareVal = await validateWiki(loadedBare, { strict: true });
      expect(bareVal.valid).toBe(true);
      expect(bareVal.errorCount).toBe(0);
      expect(bareVal.warningCount).toBe(0);

      // 4. Incomplete wiki where the sole scene fails frontmatter parsing -> `hasIncompleteWiki: true` in diff-impact!
      const brokenDir = path.join(tmpDir, "broken-wiki");
      await fs.mkdir(path.join(brokenDir, "domains", "biz", "broken-scene"), { recursive: true });
      await fs.writeFile(path.join(brokenDir, "wiki.config.yaml"), "version: 1\nname: broken\n");
      await fs.writeFile(
        path.join(brokenDir, "domains", "biz", "index.md"),
        makeDomainDoc("biz", "Biz"),
      );
      await fs.writeFile(
        path.join(brokenDir, "domains", "biz", "broken-scene", "index.md"),
        "---\nschema: scene-index/v1\nsceneId: INVALID_UPPERCASE\n---\n",
      );

      const impact = await analyzeDiffImpact(brokenDir);
      expect(impact.hasIncompleteWiki).toBe(true);
      expect(impact.parseErrorCount).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("[09 & 10] falls through missing localPath, blocks traversal/escape, disambiguates orgA/service vs orgB/service, and rejects ambiguous clones", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-repos-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");
      const outsideRepo = path.join(tmpDir, "outside-secret");

      await initRepo(outsideRepo);
      await commitFiles(outsideRepo, { "a.ts": "export const a = 1;\n" }, "init outside");

      // Setup orgB/service at `repos/service` (colliding basename!)
      const orgBCheckout = path.join(reposDir, "service");
      await initRepo(orgBCheckout);
      await git(orgBCheckout, ["remote", "add", "origin", "https://github.com/orgB/service.git"]);
      const orgBSha = await commitFiles(orgBCheckout, { "b.ts": "export const b = 1;\n" }, "orgB");

      // Create symlink/junction inside `repos/escaped` pointing outside `reposDir`
      const linkType = process.platform === "win32" ? "junction" : "dir";
      await fs.symlink(outsideRepo, path.join(reposDir, "escaped"), linkType);

      // Wiki configured with stale dev-laptop `localPath: ../missing-laptop-service` for `orgA/service`
      await fs.mkdir(path.join(wikiDir, "domains", "biz", "svc-scene"), { recursive: true });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        [
          "version: 1",
          "name: repo-resolve-wiki",
          "repositories:",
          "  - repo: orgA/service",
          "    gitUrl: https://github.com/orgA/service.git",
          "    localPath: ../missing-laptop-service",
        ].join("\n"),
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "index.md"),
        makeDomainDoc("biz", "Biz"),
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "svc-scene", "index.md"),
        makeSceneDoc({
          sceneId: "svc-scene",
          title: "Service Scene",
          repos: [
            {
              repo: "orgA/service",
              gitUrl: "https://github.com/orgA/service.git",
              commitId: orgBSha,
            },
          ],
        }),
      );

      const wiki = await loadWiki(wikiDir, { strict: true });

      // 1. Traversal / absolute / symlink-escape inside `reposDir` must return `undefined`
      expect(resolveLocalRepoDir(wiki, "../outside-secret", { reposDir })).toBeUndefined();
      expect(resolveLocalRepoDir(wiki, outsideRepo, { reposDir })).toBeUndefined();
      expect(resolveLocalRepoDir(wiki, "escaped", { reposDir })).toBeUndefined();

      // 2. Only `orgB/service` is at `repos/service` -> `orgA/service` MUST NOT match `orgB`!
      expect(resolveLocalRepoDir(wiki, "orgA/service", { reposDir })).toBeUndefined();
      expect(resolveSceneRepoLocalPaths(wiki, { reposDir })).toEqual({});

      // 3. Clone `orgA/service` at `repos/orgA-checkout`: missing `localPath` falls through and finds `orgA-checkout`!
      const orgACheckout = path.join(reposDir, "orgA-checkout");
      await initRepo(orgACheckout);
      await git(orgACheckout, ["remote", "add", "origin", "git@github.com:orgA/service.git"]);
      await commitFiles(orgACheckout, { "a.ts": "export const a = 1;\n" }, "orgA");

      expect(resolveLocalRepoDir(wiki, "orgA/service", { reposDir })).toBe(
        path.resolve(orgACheckout),
      );

      // 4. Add a second distinct clone `repos/orgA-duplicate` with the same `orgA/service` remote -> ambiguous (`undefined`)!
      const orgADup = path.join(reposDir, "orgA-duplicate");
      await initRepo(orgADup);
      await git(orgADup, ["remote", "add", "origin", "https://github.com/orgA/service.git"]);
      await commitFiles(orgADup, { "a.ts": "export const a = 2;\n" }, "orgA dup");

      expect(resolveLocalRepoDir(wiki, "orgA/service", { reposDir })).toBeUndefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("[12 & 13] detects git mv out of watched paths (--no-renames -z) and rejects deleted working-tree files & directory anchors", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-diff-anchor-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const reposDir = path.join(tmpDir, "repos");
      const ordersRepo = path.join(reposDir, "orders-svc");
      const bareSeed = path.join(tmpDir, "bare-seed");
      const bareRepo = path.join(reposDir, "shared-lib.git");

      await initRepo(ordersRepo);
      const baseSha = await commitFiles(
        ordersRepo,
        {
          "src/orders/a.ts": "export function processOrder() { return true; }\n",
          "src/orders/spaced file .ts": "export const spaced = 1;\n",
        },
        "feat: initial orders",
      );

      await initRepo(bareSeed);
      const bareSha = await commitFiles(
        bareSeed,
        {
          "src/lib/index.ts": "export const lib = 1;\n",
        },
        "feat: initial lib",
      );
      await git(tmpDir, ["clone", "--bare", bareSeed, bareRepo]);

      expect(await isBareGitRepository(ordersRepo)).toBe(false);
      expect(await isBareGitRepository(bareRepo)).toBe(true);

      // Move `src/orders/a.ts` -> `src/archive/a.ts` AND edit `src/orders/spaced file .ts`
      await fs.mkdir(path.join(ordersRepo, "src", "archive"), { recursive: true });
      await git(ordersRepo, ["mv", "src/orders/a.ts", "src/archive/a.ts"]);
      await git(ordersRepo, ["commit", "-m", "refactor: move a.ts out of src/orders"]);

      await fs.mkdir(path.join(wikiDir, "domains", "biz", "order-flow"), { recursive: true });
      await fs.mkdir(path.join(wikiDir, "domains", "biz", "order-settlement"), { recursive: true });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        "version: 1\nname: move-out-wiki\n",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "index.md"),
        makeDomainDoc("biz", "Biz"),
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "order-flow", "index.md"),
        makeSceneDoc({
          sceneId: "order-flow",
          title: "Order Flow",
          repos: [
            {
              repo: "acme/orders-svc",
              commitId: baseSha,
              paths: ["src/orders/**"],
            },
          ],
        }),
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "order-settlement", "index.md"),
        makeSceneDoc({
          sceneId: "order-settlement",
          title: "Order Settlement",
          dependsOn: ["biz/order-flow"],
        }),
      );

      // [12] Even without anchors, moving `src/orders/a.ts` -> `src/archive/a.ts` hits `src/orders/**`!
      const moveImpact = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(moveImpact.summary.directImpactedCount).toBe(1);
      expect(moveImpact.summary.dependentImpactedCount).toBe(1);
      const orderFlowImpact = moveImpact.impactedScenes.find((s) => s.sceneId === "biz/order-flow");
      expect(orderFlowImpact?.impactType).toBe("direct");
      expect(orderFlowImpact?.matchedFiles).toContain("acme/orders-svc:src/orders/a.ts");

      // Also verify filename with trailing space is NOT mangled by `.trim()`
      await commitFiles(
        ordersRepo,
        { "src/orders/spaced file .ts": "export const spaced = 2;\n" },
        "fix: touch file with trailing space",
      );
      const spacedImpact = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(spacedImpact.repoStatuses[0]?.changedFiles).toContain("src/orders/spaced file .ts");

      // [13a] Working-tree deleted file (still present in `HEAD`!) MUST fail `--check-anchors`
      const headNow = await git(ordersRepo, ["rev-parse", "HEAD"]);
      await fs.unlink(path.join(ordersRepo, "src", "archive", "a.ts"));
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "order-flow", "index.md"),
        makeSceneDoc({
          sceneId: "order-flow",
          title: "Order Flow",
          repos: [{ repo: "acme/orders-svc", commitId: headNow }],
          anchors: [{ repo: "acme/orders-svc", file: "src/archive/a.ts", symbol: "processOrder" }],
        }),
      );
      const deletedWorktreeVal = await validateWiki(wikiDir, { checkAnchors: true, reposDir });
      expect(deletedWorktreeVal.valid).toBe(false);
      expect(deletedWorktreeVal.issues.some((i) => i.code === "BROKEN_ANCHOR_FILE")).toBe(true);

      // [13b] Directory anchor (`src/orders` in working tree AND `src/lib` in bare repo, without symbol) MUST fail!
      await fs.writeFile(
        path.join(wikiDir, "domains", "biz", "order-flow", "index.md"),
        makeSceneDoc({
          sceneId: "order-flow",
          title: "Order Flow",
          repos: [
            { repo: "acme/orders-svc", commitId: headNow },
            { repo: "acme/shared-lib", commitId: bareSha },
          ],
          anchors: [
            { repo: "acme/orders-svc", file: "src/orders" },
            { repo: "acme/shared-lib", file: "src/lib" },
          ],
        }),
      );
      const dirAnchorVal = await validateWiki(wikiDir, { checkAnchors: true, reposDir });
      expect(dirAnchorVal.valid).toBe(false);
      const brokenDirIssues = dirAnchorVal.issues.filter((i) => i.code === "BROKEN_ANCHOR_FILE");
      expect(brokenDirIssues).toHaveLength(2);

      const dirAnchorImpact = await analyzeDiffImpact(wikiDir, { reposDir });
      expect(dirAnchorImpact.brokenAnchors).toHaveLength(2);
      expect(dirAnchorImpact.brokenAnchors.every((b) => b.reason === "file_missing")).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Security Audit Remediation — [17 & 20] CJK Discovery Precision & Subgraph Cycle Detection", () => {
  it("[17] preserves '中' in '中台服务', prevents false recall to '前台服务', and discounts stripped stems", async () => {
    const tok = tokenizeDiscoveryQuery("中台服务");
    expect(tok.groups[0]?.primary).toBe("中台服务");
    expect(tok.groups[0]?.threeGrams).toEqual([]);
    expect(tok.groups[0]?.twoGrams).toEqual(["中台", "服务"]);

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-cjk-"));
    try {
      await fs.mkdir(path.join(tmpDir, "domains", "biz", "mid-office"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "domains", "biz", "front-stage"), { recursive: true });
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "version: 1\nname: cjk-wiki\n");
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "index.md"),
        makeDomainDoc("biz", "业务域"),
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "mid-office", "index.md"),
        makeSceneDoc({ sceneId: "mid-office", title: "中台服务" }),
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "front-stage", "index.md"),
        makeSceneDoc({ sceneId: "front-stage", title: "前台服务" }),
      );

      const wikiBoth = await loadWiki(tmpDir, { strict: true });
      const hitsBoth = discoverScenes(wikiBoth, { query: "中台服务" });
      expect(hitsBoth.map((h) => h.id)).toEqual(["biz/mid-office"]);
      expect(hitsBoth[0]?.score).toBeGreaterThanOrEqual(100);

      // Stripped-stem query ("关于中台问题" -> stem "中台") scores strictly lower than raw query "中台"
      const rawMidHits = discoverScenes(wikiBoth, { query: "中台" });
      const strippedMidHits = discoverScenes(wikiBoth, { query: "关于中台问题" });
      expect(rawMidHits[0]?.id).toBe("biz/mid-office");
      expect(strippedMidHits[0]?.id).toBe("biz/mid-office");
      expect(strippedMidHits[0]!.score!).toBeLessThan(rawMidHits[0]!.score!);

      // Remove `mid-office` so Wiki ONLY contains `前台服务` -> querying `中台服务` must return `[]`!
      await fs.rm(path.join(tmpDir, "domains", "biz", "mid-office"), {
        recursive: true,
        force: true,
      });
      const wikiOnlyFront = await loadWiki(tmpDir, { strict: true });
      const hitsOnlyFront = discoverScenes(wikiOnlyFront, { query: "中台服务" });
      expect(hitsOnlyFront).toEqual([]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("[20] detects cross-branch cycles (A->B, A->C, B->C, C->B) within bounded getRelations neighborhood", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-audit-cycles-"));
    try {
      for (const s of ["scene-a", "scene-b", "scene-c"]) {
        await fs.mkdir(path.join(tmpDir, "domains", "biz", s), { recursive: true });
      }
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "version: 1\nname: cycle-wiki\n");
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "index.md"),
        makeDomainDoc("biz", "Biz"),
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "scene-a", "index.md"),
        makeSceneDoc({
          sceneId: "scene-a",
          title: "Scene A",
          dependsOn: ["biz/scene-b", "biz/scene-c"],
        }),
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "scene-b", "index.md"),
        makeSceneDoc({
          sceneId: "scene-b",
          title: "Scene B",
          dependsOn: ["biz/scene-c"],
        }),
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "biz", "scene-c", "index.md"),
        makeSceneDoc({
          sceneId: "scene-c",
          title: "Scene C",
          dependsOn: ["biz/scene-b"],
        }),
      );

      const wiki = await loadWiki(tmpDir, { strict: false });
      const relDeps = getRelations(wiki, "biz/scene-a", { direction: "deps", depth: 3 });
      expect(relDeps.cycles).toHaveLength(1);
      expect(relDeps.cycles[0]).toBe("biz/scene-b -> biz/scene-c -> biz/scene-b");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
