import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  analyzeDiffImpact,
  assertSafeGitRef,
  evaluateGovernanceGate,
  extractMarkdownHeadings,
  extractPendingConfirmations,
  isSafeGitRef,
  loadWiki,
  validateWiki,
  WikiConfigSchema,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "commit.gpgsign=false", ...args], { cwd });
  return stdout.trim();
}

describe("Phase C Codex Security & Robustness Remediation", () => {
  let tmpRoot: string;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "olw-codex-sec-"));
  });

  afterAll(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("[HIGH-1] blocks Git option injection (--output=, --upload-pack=, -c) in gate & diff-impact", async () => {
    expect(isSafeGitRef("HEAD")).toBe(true);
    expect(isSafeGitRef("HEAD~1")).toBe(true);
    expect(isSafeGitRef("origin/main")).toBe(true);
    expect(isSafeGitRef("--output=/tmp/pwn")).toBe(false);
    expect(isSafeGitRef("--upload-pack=evil")).toBe(false);
    expect(isSafeGitRef("-c")).toBe(false);
    expect(isSafeGitRef("HEAD..main")).toBe(false);
    expect(isSafeGitRef("HEAD:file.md")).toBe(false);
    expect(() => assertSafeGitRef("--output=x", "baseRef")).toThrow(/Unsafe or malformed baseRef/);

    const repoDir = path.join(tmpRoot, "git-opt-inject-wiki");
    await fs.mkdir(path.join(repoDir, "domains", "biz", "scene-a"), { recursive: true });
    await fs.writeFile(
      path.join(repoDir, "wiki.config.yaml"),
      "version: 1\nname: sec-wiki\ndomainsDir: domains\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "domains", "biz", "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        "domainId: biz",
        "title: Biz Domain",
        "aliases: []",
        "summary: Biz summary",
        "maintainers: ['@owner']",
        "---",
        "",
        "## Domain Identity & Boundaries",
        "In scope.",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(repoDir, "domains", "biz", "scene-a", "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: scene-a",
        "title: Scene A",
        "aliases: []",
        "summary: Scene A summary",
        "maintainers: ['@owner']",
        "confidence: 0.95",
        "dependsOn: []",
        "repositories:",
        "  - repo: acme/svc",
        "    gitUrl: https://github.com/acme/svc.git",
        '    commitId: "111111111111111111111111111111111111111a"',
        "---",
        "",
        "## 1. Business Background",
        "Background.",
        "## 2. Change History",
        "- Initial.",
        "## 3. Chain Details",
        "### Main: /api/a",
        "- L1 -> L4",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      "utf8",
    );

    await git(repoDir, ["init"]);
    await git(repoDir, ["config", "user.email", "sec@example.com"]);
    await git(repoDir, ["config", "user.name", "Sec Bot"]);
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "chore: init"]);
    await fs.writeFile(
      path.join(repoDir, "domains", "biz", "scene-a", "index.md"),
      (await fs.readFile(path.join(repoDir, "domains", "biz", "scene-a", "index.md"), "utf8")) +
        "\n",
      "utf8",
    );
    await git(repoDir, ["add", "."]);
    await git(repoDir, ["commit", "-m", "docs: touch"]);

    const markerBase = path.join(tmpRoot, "pwn-git-output");
    await expect(
      evaluateGovernanceGate(repoDir, {
        baseRef: `--output=${markerBase}`,
        headRef: "HEAD",
      }),
    ).rejects.toThrow(/Unsafe or malformed baseRef/);

    await expect(
      evaluateGovernanceGate(repoDir, {
        baseRef: "HEAD~1",
        headRef: "--upload-pack=evil",
      }),
    ).rejects.toThrow(/Unsafe or malformed headRef/);

    await expect(
      evaluateGovernanceGate(repoDir, {
        baseRef: "-c",
        headRef: "HEAD",
      }),
    ).rejects.toThrow(/Unsafe or malformed baseRef/);

    // Verify neither markerBase nor `${markerBase}..HEAD` was created on disk
    const rootEntries = await fs.readdir(tmpRoot);
    expect(rootEntries.some((name) => name.startsWith("pwn-git-output"))).toBe(false);

    // Also verify analyzeDiffImpact safely rejects option-like targetRef
    const svcDir = path.join(tmpRoot, "repos", "svc");
    await fs.mkdir(svcDir, { recursive: true });
    await git(svcDir, ["init"]);
    await git(svcDir, ["config", "user.email", "sec@example.com"]);
    await git(svcDir, ["config", "user.name", "Sec Bot"]);
    await fs.writeFile(path.join(svcDir, "index.ts"), "export const x = 1;\n", "utf8");
    await git(svcDir, ["add", "."]);
    await git(svcDir, ["commit", "-m", "init"]);

    const impact = await analyzeDiffImpact(repoDir, {
      reposDir: path.join(tmpRoot, "repos"),
      targetRef: `--output=${markerBase}`,
    });
    expect(impact.hasUnreachableSources).toBe(true);
    expect(impact.repoStatuses[0]?.reachable).toBe(false);
    expect(impact.repoStatuses[0]?.error).toContain("Unsafe or malformed targetRef");
    const afterEntries = await fs.readdir(tmpRoot);
    expect(afterEntries.some((name) => name.startsWith("pwn-git-output"))).toBe(false);
  });

  it("[HIGH-5] rejects domainsDir path traversal (../outside) and symlink/junction escape outside wiki root", async () => {
    expect(WikiConfigSchema.safeParse({ name: "w", domainsDir: "../outside" }).success).toBe(false);
    expect(
      WikiConfigSchema.safeParse({ name: "w", domainsDir: "domains/../../outside" }).success,
    ).toBe(false);
    expect(WikiConfigSchema.safeParse({ name: "w", domainsDir: "/etc/outside" }).success).toBe(
      false,
    );
    expect(WikiConfigSchema.safeParse({ name: "w", domainsDir: "C:\\outside" }).success).toBe(
      false,
    );
    expect(WikiConfigSchema.safeParse({ name: "w", domainsDir: "." }).success).toBe(false);
    expect(WikiConfigSchema.safeParse({ name: "w", domainsDir: "domains" }).success).toBe(true);

    // Create an external directory containing valid domain & scene Markdown
    const outsideDomains = path.join(tmpRoot, "outside-domains");
    await fs.mkdir(path.join(outsideDomains, "secret-domain", "secret-scene"), { recursive: true });
    await fs.writeFile(
      path.join(outsideDomains, "secret-domain", "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        "domainId: secret-domain",
        "title: Secret External Domain",
        "aliases: []",
        "summary: Should never load",
        "maintainers: ['@sec']",
        "---",
        "",
        "## Domain Identity & Boundaries",
        "External.",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(outsideDomains, "secret-domain", "secret-scene", "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: secret-scene",
        "title: Secret External Scene",
        "aliases: []",
        "summary: Should never load",
        "maintainers: ['@sec']",
        "confidence: 0.99",
        "dependsOn: []",
        "repositories: []",
        "---",
        "",
        "## 1. Business Background",
        "Secret.",
        "## 2. Change History",
        "- Secret.",
        "## 3. Chain Details",
        "- Secret.",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      "utf8",
    );

    // Case 1: wiki.config.yaml with `domainsDir: ../outside-domains`
    const traversalWiki = path.join(tmpRoot, "traversal-wiki");
    await fs.mkdir(traversalWiki, { recursive: true });
    await fs.writeFile(
      path.join(traversalWiki, "wiki.config.yaml"),
      "version: 1\nname: traversal-wiki\ndomainsDir: ../outside-domains\n",
      "utf8",
    );
    await expect(loadWiki(traversalWiki, { strict: true })).rejects.toThrow(/domainsDir/);
    const traversalVal = await validateWiki(traversalWiki, { strict: true });
    expect(traversalVal.valid).toBe(false);
    expect(traversalVal.domainCount).toBe(0);
    expect(traversalVal.sceneCount).toBe(0);

    // Case 2: `domains` inside wiki root is a directory junction/symlink pointing to `outsideDomains`
    const symlinkWiki = path.join(tmpRoot, "symlink-wiki");
    await fs.mkdir(symlinkWiki, { recursive: true });
    await fs.writeFile(
      path.join(symlinkWiki, "wiki.config.yaml"),
      "version: 1\nname: symlink-wiki\ndomainsDir: domains\n",
      "utf8",
    );
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fs.symlink(outsideDomains, path.join(symlinkWiki, "domains"), linkType);

    await expect(loadWiki(symlinkWiki, { strict: true })).rejects.toThrow(/escapes wiki root/);
    const symlinkVal = await validateWiki(symlinkWiki, { strict: true });
    expect(symlinkVal.valid).toBe(false);
    expect(symlinkVal.issues.some((i) => i.code === "UNSAFE_DOMAINS_DIR")).toBe(true);
    expect(symlinkVal.domainCount).toBe(0);
    expect(symlinkVal.sceneCount).toBe(0);
  });

  it("[HIGH-6] rejects spoofed headings and Pending Confirmations inside HTML comments, indented code blocks, and fenced blocks", async () => {
    const htmlCommentSpoof = [
      "<!--",
      "## 1. Business Background",
      "## 2. Change History",
      "## 3. Chain Details",
      "## 4. Pending Confirmations",
      "None",
      "-->",
      "",
      "Unstructured body with zero real headings.",
    ].join("\n");
    expect(extractMarkdownHeadings(htmlCommentSpoof)).toEqual([]);
    expect(extractPendingConfirmations(htmlCommentSpoof).sectionFound).toBe(false);

    const singleLineCommentSpoof = [
      "<!-- ## 1. Business Background -->",
      "<!-- x --> ## 2. Change History",
      "    ## 3. Chain Details",
      "\t## 4. Pending Confirmations",
      "    None",
    ].join("\n");
    expect(extractMarkdownHeadings(singleLineCommentSpoof)).toEqual([]);

    const fencedSpoof = [
      "```markdown",
      "## 1. Business Background",
      "## 2. Change History",
      "## 3. Chain Details",
      "## 4. Pending Confirmations",
      "None",
      "```",
    ].join("\n");
    expect(extractMarkdownHeadings(fencedSpoof)).toEqual([]);

    // End-to-end validate --strict & olw gate check on a Git repo
    const spoofWiki = path.join(tmpRoot, "spoof-heading-wiki");
    const sceneIndexPath = path.join(spoofWiki, "domains", "biz", "spoofed-scene", "index.md");
    await fs.mkdir(path.dirname(sceneIndexPath), { recursive: true });
    await fs.writeFile(
      path.join(spoofWiki, "wiki.config.yaml"),
      "version: 1\nname: spoof-wiki\ndomainsDir: domains\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(spoofWiki, "domains", "biz", "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        "domainId: biz",
        "title: Biz",
        "aliases: []",
        "summary: Biz domain",
        "maintainers: ['@owner']",
        "---",
        "",
        "## Domain Identity & Boundaries",
        "Boundary.",
      ].join("\n"),
      "utf8",
    );

    const makeSceneFile = (body: string) =>
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: spoofed-scene",
        "title: Spoofed Scene",
        "aliases: []",
        "summary: Spoof test",
        "maintainers: ['@owner']",
        "confidence: 0.95",
        "dependsOn: []",
        "repositories: []",
        "---",
        "",
        body,
      ].join("\n");

    // Baseline valid commit
    await fs.writeFile(
      sceneIndexPath,
      makeSceneFile(
        [
          "## 1. Business Background",
          "Valid bg.",
          "## 2. Change History",
          "- Init",
          "## 3. Chain Details",
          "### API: /v1/ok",
          "- L1 -> L4",
          "## 4. Pending Confirmations",
          "None",
        ].join("\n"),
      ),
      "utf8",
    );
    await git(spoofWiki, ["init"]);
    await git(spoofWiki, ["config", "user.email", "sec@example.com"]);
    await git(spoofWiki, ["config", "user.name", "Sec Bot"]);
    await git(spoofWiki, ["add", "."]);
    await git(spoofWiki, ["commit", "-m", "chore: baseline"]);

    const attackBodies = [
      htmlCommentSpoof,
      singleLineCommentSpoof,
      fencedSpoof,
      // Real headings, but Section 4 body hidden inside HTML comment or indented code block
      [
        "## 1. Business Background",
        "Valid bg.",
        "## 2. Change History",
        "- Init",
        "## 3. Chain Details",
        "- L1 -> L4",
        "## 4. Pending Confirmations",
        "<!-- None -->",
      ].join("\n"),
      [
        "## 1. Business Background",
        "Valid bg.",
        "## 2. Change History",
        "- Init",
        "## 3. Chain Details",
        "- L1 -> L4",
        "## 4. Pending Confirmations",
        "",
        "    None",
      ].join("\n"),
      // CommonMark HTML block Types 1, 3, 4, 5, 6, 7 spoofing required headings
      [
        "<div>",
        "## 1. Business Background",
        "## 2. Change History",
        "## 3. Chain Details",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      [
        "<details>",
        "## 1. Business Background",
        "## 2. Change History",
        "## 3. Chain Details",
        "## 4. Pending Confirmations",
        "None",
        "</details>",
      ].join("\n"),
      [
        "<script>",
        "## 1. Business Background",
        "",
        "## 2. Change History",
        "## 3. Chain Details",
        "## 4. Pending Confirmations",
        "None",
        "</script>",
      ].join("\n"),
      [
        "<?xml version='1.0'",
        "## 1. Business Background",
        "## 2. Change History",
        "## 3. Chain Details",
        "## 4. Pending Confirmations",
        "None ?>",
      ].join("\n"),
      [
        "<![CDATA[",
        "## 1. Business Background",
        "## 2. Change History",
        "## 3. Chain Details",
        "## 4. Pending Confirmations",
        "None ]]>",
      ].join("\n"),
    ];

    for (let idx = 0; idx < attackBodies.length; idx++) {
      const body = attackBodies[idx]!;
      await fs.writeFile(sceneIndexPath, makeSceneFile(body), "utf8");

      const val = await validateWiki(spoofWiki, { strict: true });
      expect(val.valid).toBe(false);
      expect(val.errorCount).toBeGreaterThan(0);

      // Verify both working-tree gate and committed baseRef..headRef gate return `blocked`
      if (idx === 0 || idx === 5) {
        await git(spoofWiki, ["add", "."]);
        await git(spoofWiki, ["commit", "-m", `test: spoof attempt ${idx}`]);
        const committedGate = await evaluateGovernanceGate(spoofWiki, {
          baseRef: "HEAD~1",
          headRef: "HEAD",
          strict: true,
        });
        expect(committedGate.decision).toBe("blocked");
      } else {
        const worktreeGate = await evaluateGovernanceGate(spoofWiki, {
          baseRef: "HEAD",
          headRef: "WORKTREE",
          strict: true,
        });
        expect(worktreeGate.decision).toBe("blocked");
      }
    }
  });

  it("[MEDIUM-2] rejects anchor files escaping source repository root via symlink/junction", async () => {
    const extSecretDir = path.join(tmpRoot, "ext-anchor-secret");
    await fs.mkdir(extSecretDir, { recursive: true });
    await fs.writeFile(
      path.join(extSecretDir, "Secret.ts"),
      "export function secretExternalFn() { return 42; }\n",
      "utf8",
    );

    const reposDir = path.join(tmpRoot, "anchor-repos");
    const appRepo = path.join(reposDir, "app-repo");
    await fs.mkdir(path.join(appRepo, "src"), { recursive: true });
    await git(appRepo, ["init"]);
    await git(appRepo, ["config", "user.email", "sec@example.com"]);
    await git(appRepo, ["config", "user.name", "Sec Bot"]);
    await fs.writeFile(
      path.join(appRepo, "src", "Real.ts"),
      "export function realFn() {}\n",
      "utf8",
    );
    await git(appRepo, ["add", "."]);
    await git(appRepo, ["commit", "-m", "init"]);

    // Create junction inside repo `src/escaped` -> `extSecretDir`
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await fs.symlink(extSecretDir, path.join(appRepo, "src", "escaped"), linkType);

    const anchorWiki = path.join(tmpRoot, "anchor-escape-wiki");
    await fs.mkdir(path.join(anchorWiki, "domains", "biz", "scene-x"), { recursive: true });
    await fs.writeFile(
      path.join(anchorWiki, "wiki.config.yaml"),
      "version: 1\nname: anchor-wiki\ndomainsDir: domains\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(anchorWiki, "domains", "biz", "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        "domainId: biz",
        "title: Biz",
        "aliases: []",
        "summary: Biz",
        "maintainers: ['@owner']",
        "---",
        "",
        "## Domain Identity & Boundaries",
        "In scope.",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(anchorWiki, "domains", "biz", "scene-x", "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: scene-x",
        "title: Scene X",
        "aliases: []",
        "summary: Anchor escape test",
        "maintainers: ['@owner']",
        "confidence: 0.95",
        "dependsOn: []",
        "repositories: []",
        "anchors:",
        "  - repo: acme/app-repo",
        "    file: src/escaped/Secret.ts",
        "    symbol: secretExternalFn",
        "    kind: function",
        "---",
        "",
        "## 1. Business Background",
        "Bg.",
        "## 2. Change History",
        "- Init.",
        "## 3. Chain Details",
        "- L1 -> L4",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      "utf8",
    );

    const val = await validateWiki(anchorWiki, {
      strict: true,
      checkAnchors: true,
      reposDir,
    });
    expect(val.valid).toBe(false);
    expect(val.issues.some((i) => i.code === "BROKEN_ANCHOR_FILE")).toBe(true);
  });
});
