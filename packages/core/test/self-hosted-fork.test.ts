import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { loadWiki, resolveLocalRepoDir, validateWiki } from "../src/index.js";

const execFileAsync = promisify(execFile);

async function initGitRepoWithOrigin(dir: string, originUrl: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  await execFileAsync("git", ["init", "-q"], { cwd: dir });
  await execFileAsync("git", ["config", "user.name", "OLW Test"], { cwd: dir });
  await execFileAsync("git", ["config", "user.email", "olw-test@example.com"], { cwd: dir });
  await execFileAsync("git", ["remote", "add", "origin", originUrl], { cwd: dir });
  await fs.mkdir(path.join(dir, "src"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "src", "anchor.ts"),
    "export function liveAnchor() { return 1; }\n",
  );
  await execFileAsync("git", ["add", "."], { cwd: dir });
  await execFileAsync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  const { stdout } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir });
  return stdout.trim();
}

async function writeMinimalWiki(
  wikiDir: string,
  repositoriesYaml: string,
  commitId: string,
  repoId = "upstream-org/demo-toolkit",
  gitUrl = "https://github.com/upstream-org/demo-toolkit.git",
): Promise<void> {
  await fs.mkdir(path.join(wikiDir, "domains", "arch", "core-scene"), { recursive: true });
  await fs.writeFile(
    path.join(wikiDir, "wiki.config.yaml"),
    [
      "version: 1",
      "name: self-hosted-test",
      "domainsDir: domains",
      "repositories:",
      repositoriesYaml,
      "",
    ].join("\n"),
  );
  await fs.writeFile(
    path.join(wikiDir, "domains", "arch", "index.md"),
    [
      "---",
      "schema: domain-index/v1",
      "domainId: arch",
      "title: Architecture",
      "aliases: [arch-domain]",
      "summary: Architecture contracts.",
      "maintainers: [owner]",
      "---",
      "",
      "## Domain Identity & Boundaries",
      "",
      "- Owns core architecture.",
      "",
    ].join("\n"),
  );
  await fs.writeFile(
    path.join(wikiDir, "domains", "arch", "core-scene", "index.md"),
    [
      "---",
      "schema: scene-index/v1",
      "sceneId: core-scene",
      "title: Core Scene",
      "aliases: [core-scene-alias]",
      "summary: Core scene anchored to source.",
      "maintainers: [owner]",
      "confidence: 0.95",
      "dependsOn: []",
      "repositories:",
      `  - repo: ${repoId}`,
      `    gitUrl: ${gitUrl}`,
      `    commitId: ${commitId}`,
      "    paths: [src/anchor.ts]",
      "anchors:",
      `  - repo: ${repoId}`,
      "    file: src/anchor.ts",
      "    symbol: liveAnchor",
      "    kind: function",
      "---",
      "",
      "## 1. Business Background",
      "",
      "Self-hosted architecture doc.",
      "",
      "## 2. Change History",
      "",
      "- Initial baseline.",
      "",
      "## 3. Chain Details",
      "",
      "### Chain 1: Live Anchor",
      "- Uses `liveAnchor`.",
      "",
      "## 4. Pending Confirmations",
      "",
      "None",
      "",
    ].join("\n"),
  );
}

describe("self-hosted enclosing repository fork resolution", () => {
  it("resolves and validates an in-repo docs/wiki on a renamed fork or mirror", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-fork-enclosing-"));
    try {
      const forkRoot = path.join(tmpDir, "alice-fork");
      const sha = await initGitRepoWithOrigin(
        forkRoot,
        "https://github.com/alice/my-custom-fork.git",
      );
      const wikiDir = path.join(forkRoot, "docs", "wiki");
      await writeMinimalWiki(
        wikiDir,
        [
          "  - repo: upstream-org/demo-toolkit",
          "    gitUrl: https://github.com/upstream-org/demo-toolkit.git",
          "    localPath: ../..",
        ].join("\n"),
        sha,
      );

      const wiki = await loadWiki(wikiDir);
      expect(resolveLocalRepoDir(wiki, "upstream-org/demo-toolkit")).toBe(path.resolve(forkRoot));

      const validation = await validateWiki(wikiDir, { strict: true, checkAnchors: true });
      expect(validation.valid).toBe(true);
      expect(validation.errorCount).toBe(0);
      expect(validation.warningCount).toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("still rejects conflicting origin on sibling localPath, nested independent wiki repo, and ambiguous multi-repo enclosing configs", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-fork-guards-"));
    try {
      // 1. Sibling repo with conflicting origin must still be rejected
      const siblingRepo = path.join(tmpDir, "wrong-sibling");
      const siblingSha = await initGitRepoWithOrigin(
        siblingRepo,
        "https://github.com/other-org/unrelated.git",
      );
      const siblingWikiDir = path.join(tmpDir, "standalone-wiki");
      await writeMinimalWiki(
        siblingWikiDir,
        [
          "  - repo: upstream-org/demo-toolkit",
          "    gitUrl: https://github.com/upstream-org/demo-toolkit.git",
          "    localPath: ../wrong-sibling",
        ].join("\n"),
        siblingSha,
      );
      expect(
        resolveLocalRepoDir(await loadWiki(siblingWikiDir), "upstream-org/demo-toolkit"),
      ).toBeUndefined();

      // 2. Independent nested wiki (.git inside wiki dir) pointing `..` at an outer conflicting repo must still be rejected
      const outerRepo = path.join(tmpDir, "outer-repo");
      const outerSha = await initGitRepoWithOrigin(
        outerRepo,
        "https://github.com/other-org/outer.git",
      );
      const nestedWiki = path.join(outerRepo, "wiki");
      await initGitRepoWithOrigin(nestedWiki, "https://github.com/org/nested-wiki.git");
      await writeMinimalWiki(
        nestedWiki,
        [
          "  - repo: upstream-org/demo-toolkit",
          "    gitUrl: https://github.com/upstream-org/demo-toolkit.git",
          "    localPath: ..",
        ].join("\n"),
        outerSha,
      );
      expect(
        resolveLocalRepoDir(await loadWiki(nestedWiki), "upstream-org/demo-toolkit"),
      ).toBeUndefined();

      // 3. Multi-repo config where two entries point to the same enclosing repo must not bypass origin conflict
      const multiRepoRoot = path.join(tmpDir, "multi-fork");
      const multiSha = await initGitRepoWithOrigin(
        multiRepoRoot,
        "https://github.com/alice/multi-fork.git",
      );
      const multiWiki = path.join(multiRepoRoot, "docs", "wiki");
      await writeMinimalWiki(
        multiWiki,
        [
          "  - repo: upstream-org/demo-toolkit",
          "    gitUrl: https://github.com/upstream-org/demo-toolkit.git",
          "    localPath: ../..",
          "  - repo: upstream-org/other-service",
          "    gitUrl: https://github.com/upstream-org/other-service.git",
          "    localPath: ../..",
        ].join("\n"),
        multiSha,
      );
      expect(
        resolveLocalRepoDir(await loadWiki(multiWiki), "upstream-org/demo-toolkit"),
      ).toBeUndefined();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
