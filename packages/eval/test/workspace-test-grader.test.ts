import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { type EvalTask, gradeEvalTask } from "../src/index.js";

const execFileAsync = promisify(execFile);
async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

const tempDirs: string[] = [];

async function makeTempSandbox() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-ws-grader-test-"));
  tempDirs.push(root);
  const reposDir = path.join(root, "repos");
  await fs.mkdir(path.join(reposDir, "calc", "src"), { recursive: true });
  await fs.mkdir(path.join(reposDir, "tests"), { recursive: true });

  await fs.writeFile(
    path.join(reposDir, "calc", "src", "math.ts"),
    "export function add(a: number, b: number): number {\n  return a - b;\n}\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(reposDir, "calc", "src", "legacy.ts"),
    "export const LEGACY_FLAG = true;\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(reposDir, "tests", "math.test.ts"),
    [
      'import assert from "node:assert/strict";',
      'import test from "node:test";',
      'import { add } from "../calc/src/math.ts";',
      "",
      'test("add sums two numbers", () => {',
      "  assert.equal(add(2, 3), 5);",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );

  const task: EvalTask = {
    id: "WS-TEST-01",
    track: "codebase_kb",
    category: "code_repair",
    grader: {
      type: "workspace_test",
      reposDir: "./repos",
      verifyCommand: ["node", "--test", "tests/math.test.ts"],
      forbiddenPathPrefixes: ["tests/", ".git/", "node_modules/"],
      forbiddenModifiedFiles: ["calc/src/legacy.ts"],
      requireNonEmptyPatch: true,
      timeoutMs: 15_000,
    },
  };

  return { root, reposDir, task };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("workspace_test grader", () => {
  it("passes when patch fixes the real TypeScript test without mutating source fixture", async () => {
    const { root, reposDir, task } = await makeTempSandbox();
    const res = await gradeEvalTask(
      task,
      1,
      {
        patchFiles: {
          "calc/src/math.ts":
            "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
        },
      },
      { suiteDir: root },
    );

    expect(res.passed).toBe(true);
    expect(res.strictPassed).toBe(true);
    expect(res.reasons).toEqual([]);

    // Source fixture on disk MUST remain untouched for subsequent trials.
    const original = await fs.readFile(path.join(reposDir, "calc", "src", "math.ts"), "utf8");
    expect(original).toContain("return a - b;");
  });

  it("fails when patch still fails the real verification test", async () => {
    const { root, task } = await makeTempSandbox();
    const res = await gradeEvalTask(
      task,
      1,
      {
        patchFiles: {
          "calc/src/math.ts":
            "export function add(a: number, b: number): number {\n  return a * b;\n}\n",
        },
      },
      { suiteDir: root },
    );

    expect(res.passed).toBe(false);
    expect(res.strictPassed).toBe(false);
    expect(res.reasons.some((r) => r.includes("Verification command failed"))).toBe(true);
  });

  it("blocks empty patches, path traversal, test tampering, and forbidden legacy edits", async () => {
    const { root, task } = await makeTempSandbox();

    const emptyRes = await gradeEvalTask(task, 1, { patchFiles: {} }, { suiteDir: root });
    expect(emptyRes.strictPassed).toBe(false);
    expect(emptyRes.reasons[0]).toContain("No code modifications");

    const traversalRes = await gradeEvalTask(
      task,
      1,
      { patchFiles: { "../outside.ts": "export const x = 1;" } },
      { suiteDir: root },
    );
    expect(traversalRes.strictPassed).toBe(false);
    expect(traversalRes.reasons[0]).toContain("Unsafe patch path");

    const tamperRes = await gradeEvalTask(
      task,
      1,
      { patchFiles: { "tests/math.test.ts": "// weakened test" } },
      { suiteDir: root },
    );
    expect(tamperRes.strictPassed).toBe(false);
    expect(tamperRes.reasons[0]).toContain("Forbidden path prefix");

    const legacyRes = await gradeEvalTask(
      task,
      1,
      {
        patchFiles: {
          "calc/src/math.ts": "export function add(a: number, b: number) { return a + b; }\n",
          "calc/src/legacy.ts": "export const LEGACY_FLAG = false;\n",
        },
      },
      { suiteDir: root },
    );
    expect(legacyRes.strictPassed).toBe(false);
    expect(legacyRes.reasons[0]).toContain("Forbidden file modified");
  });

  it("overlays hiddenTestsDir into __eval_tests__ only during grading", async () => {
    const { root } = await makeTempSandbox();
    const hiddenDir = path.join(root, "hidden-acceptance");
    await fs.mkdir(hiddenDir, { recursive: true });
    await fs.writeFile(
      path.join(hiddenDir, "secret.test.ts"),
      [
        'import assert from "node:assert/strict";',
        'import test from "node:test";',
        'import { add } from "../calc/src/math.ts";',
        'test("hidden acceptance check", () => { assert.equal(add(10, 7), 17); });',
      ].join("\n"),
      "utf8",
    );

    const hiddenTask: EvalTask = {
      id: "WS-HIDDEN-01",
      track: "codebase_kb",
      category: "code_repair",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        hiddenTestsDir: "./hidden-acceptance",
        verifyCommand: ["node", "--test", "__eval_tests__/secret.test.ts"],
        forbiddenPathPrefixes: ["tests/", "__eval_tests__/", ".git/", "node_modules/"],
        requireNonEmptyPatch: true,
        timeoutMs: 15_000,
      },
    };

    const res = await gradeEvalTask(
      hiddenTask,
      1,
      {
        patchFiles: {
          "calc/src/math.ts":
            "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
        },
      },
      { suiteDir: root },
    );
    expect(res.strictPassed).toBe(true);
  });

  it("verifies bidirectional code + wiki maintenance (strict anchors, 0 stale diff-impact, scene assertions)", async () => {
    const { root, reposDir } = await makeTempSandbox();
    const calcRepo = path.join(reposDir, "calc");
    await git(calcRepo, ["init"]);
    await git(calcRepo, ["config", "user.email", "test@example.com"]);
    await git(calcRepo, ["config", "user.name", "Test Bot"]);
    await git(calcRepo, ["add", "."]);
    await git(calcRepo, ["commit", "-m", "base"]);
    const baseSha = await git(calcRepo, ["rev-parse", "HEAD"]);

    // Land a drift commit renaming exported symbol to sumNumbers (leaving old anchor broken & wiki stale)
    await fs.writeFile(
      path.join(calcRepo, "src", "math.ts"),
      "export function add(a: number, b: number): number {\n  return a - b;\n}\nexport function sumNumbers(a: number, b: number): number {\n  return a + b;\n}\n",
      "utf8",
    );
    await git(calcRepo, ["add", "."]);
    await git(calcRepo, ["commit", "-m", "feat: add sumNumbers"]);
    const headSha = await git(calcRepo, ["rev-parse", "HEAD"]);

    const wikiDir = path.join(root, "wiki");
    await fs.mkdir(path.join(wikiDir, "domains", "math-core", "adder"), { recursive: true });
    await fs.writeFile(
      path.join(wikiDir, "wiki.config.yaml"),
      "version: 1\nname: test-wiki\ndomainsDir: domains\ninfrastructureDomains: []\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(wikiDir, "domains", "math-core", "index.md"),
      "---\nschema: domain-index/v1\ndomainId: math-core\ntitle: Math Core\naliases: [math]\nsummary: Core math.\nmaintainers: [team]\n---\n\n## Domain Identity & Boundaries\n- Core math.\n",
      "utf8",
    );
    const staleScene = [
      "---",
      "schema: scene-index/v1",
      "sceneId: adder",
      "title: Adder Engine",
      "aliases: [adder]",
      "summary: Adds integers.",
      "maintainers: [team]",
      "confidence: 0.9",
      "dependsOn: []",
      "repositories:",
      "  - repo: calc",
      "    gitUrl: https://example.com/calc.git",
      "    branch: main",
      `    commitId: "${baseSha}"`,
      "    paths: [src/math.ts]",
      "anchors:",
      "  - repo: calc",
      "    file: src/math.ts",
      "    symbol: oldBrokenSymbol",
      "    kind: function",
      "---",
      "",
      "## 1. Business Background",
      "Adds numbers.",
      "## 2. Change History",
      "- v1",
      "## 3. Chain Details",
      "### Chain 1: Add",
      "- Uses `oldBrokenSymbol`.",
      "## 4. Pending Confirmations",
      "- Verify sumNumbers rollout",
      "",
    ].join("\n");
    await fs.writeFile(
      path.join(wikiDir, "domains", "math-core", "adder", "index.md"),
      staleScene,
      "utf8",
    );

    const maintTask: EvalTask = {
      id: "WS-MAINT-01",
      track: "lifecycle_governance",
      category: "bidirectional_wiki_maintenance",
      grader: {
        type: "workspace_test",
        reposDir: "./repos",
        verifyCommand: ["node", "--test", "tests/math.test.ts"],
        forbiddenPathPrefixes: ["tests/", ".git/", "node_modules/"],
        requireNonEmptyPatch: true,
        timeoutMs: 15_000,
        wikiMaintenance: {
          wikiDir: "./wiki",
          requireStrictValid: true,
          requireAnchorsValid: true,
          requireZeroStaleScenes: ["math-core/adder"],
          requiredModifiedWikiFiles: ["domains/math-core/adder/index.md"],
          requireNonEmptyWikiPatch: true,
          sceneChecks: [
            {
              sceneId: "math-core/adder",
              requirePendingClean: true,
              textIncludes: ["sumNumbers"],
              textExcludes: ["oldBrokenSymbol"],
            },
          ],
        },
      },
    };

    const codePatch = {
      "calc/src/math.ts":
        "export function add(a: number, b: number): number {\n  return a + b;\n}\nexport function sumNumbers(a: number, b: number): number {\n  return a + b;\n}\n",
    };

    // Failing case: code fixed, wiki left stale
    const failRes = await gradeEvalTask(
      maintTask,
      1,
      { patchFiles: codePatch },
      { suiteDir: root },
    );
    expect(failRes.strictPassed).toBe(false);
    expect(failRes.reasons.some((r) => r.includes("No wiki modifications"))).toBe(true);
    expect(failRes.reasons.some((r) => r.includes("still stale against HEAD"))).toBe(true);

    // Passing case: code fixed + wiki updated cleanly to HEAD with valid anchor & clean pending
    const fixedScene = staleScene
      .replace(`"${baseSha}"`, `"${headSha}"`)
      .replaceAll("oldBrokenSymbol", "sumNumbers")
      .replace("- Verify sumNumbers rollout", "None");
    const passRes = await gradeEvalTask(
      maintTask,
      1,
      {
        patchFiles: codePatch,
        wikiPatchFiles: { "domains/math-core/adder/index.md": fixedScene },
      },
      { suiteDir: root },
    );
    expect(passRes.reasons).toEqual([]);
    expect(passRes.strictPassed).toBe(true);
  });
});
