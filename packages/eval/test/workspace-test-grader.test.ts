import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type EvalTask, gradeEvalTask } from "../src/index.js";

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
});
