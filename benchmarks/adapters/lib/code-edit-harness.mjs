import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __harnessDir = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN_PATH = path.resolve(__harnessDir, "..", "..", "..", "packages", "cli", "dist", "bin.js");

const FORBIDDEN_EDIT_PREFIXES = [
  "tests-public/",
  "tests/",
  "__eval_tests__/",
  ".git/",
  "node_modules/",
];

export function resolveContainedFile(rootDir, rawFile) {
  const clean = String(rawFile ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
  if (!clean || /^[A-Za-z]:/.test(clean)) {
    throw new Error(`Invalid relative file path: ${rawFile}`);
  }
  const normalized = path.posix.normalize(clean);
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new Error(`Path escapes workspace root: ${rawFile}`);
  }
  const resolved = path.resolve(rootDir, normalized);
  const rel = path.relative(rootDir, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes workspace root: ${rawFile}`);
  }
  return { relPosix: normalized, fullPath: resolved };
}

async function runNodeCheck(args, cwd, timeoutMs = 20_000) {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (exitCode, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode, stdout, stderr, timedOut });
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(null, true);
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
    child.on("close", (code) => {
      finish(code);
    });
  });
}

export const CODE_EDIT_TOOLS = [
  {
    type: "function",
    function: {
      name: "edit_repo_file",
      description:
        "Edit an existing source file in the isolated multi-repo workspace by replacing an exact unique substring `target` with `replacement`. Provide enough surrounding lines so `target` matches exactly once.",
      parameters: {
        type: "object",
        properties: {
          repoFile: {
            type: "string",
            description:
              "POSIX path relative to repos root (e.g. 'billing-ledger/src/holds/reserve-hold.ts').",
          },
          target: {
            type: "string",
            description: "Exact existing text to replace (must occur exactly once in the file).",
          },
          replacement: {
            type: "string",
            description: "Exact replacement text.",
          },
        },
        required: ["repoFile", "target", "replacement"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_repo_tests",
      description:
        "Run the public baseline regression tests and verify TypeScript module loading across all edited files in the isolated workspace.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

export const CODE_EDIT_SYSTEM_ADDENDUM = [
  "Code Repair Mode:",
  "- You are editing live TypeScript files across a multi-repository workspace inside an isolated copy.",
  "- Read the relevant files via `read_repo_file`, apply surgical fixes via `edit_repo_file`, and run `run_repo_tests` to verify syntax, imports, and baseline non-regression before finishing.",
  "- Never edit test files (`tests-public/`, `tests/`) or deprecated legacy modules when the ticket forbids it.",
  '- Once all required edits are applied and verified, respond with a short JSON summary: {"answerText": "<concise summary of modified files and fixes>"}.',
].join("\n");

export const WIKI_EDIT_TOOLS = [
  {
    type: "function",
    function: {
      name: "read_wiki_file",
      description:
        "Read a Markdown or YAML file inside the isolated OKF wiki copy (e.g. 'domains/payments-core/hold-buffer-engine/index.md').",
      parameters: {
        type: "object",
        properties: {
          wikiFile: {
            type: "string",
            description: "POSIX path relative to wiki root.",
          },
        },
        required: ["wikiFile"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_wiki_file",
      description:
        "Edit an existing OKF wiki scene or domain file in the isolated wiki copy by replacing an exact unique substring `target` with `replacement`.",
      parameters: {
        type: "object",
        properties: {
          wikiFile: {
            type: "string",
            description: "POSIX path relative to wiki root (e.g. 'domains/payments-core/hold-buffer-engine/index.md').",
          },
          target: {
            type: "string",
            description: "Exact existing text to replace (must occur exactly once in the file).",
          },
          replacement: {
            type: "string",
            description: "Exact replacement text.",
          },
        },
        required: ["wikiFile", "target", "replacement"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "validate_wiki_local",
      description:
        "Run strict OKF schema + live code anchor validation and Git diff-impact drift check against your edited isolated wiki & repos copy.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
];

export const WIKI_EDIT_SYSTEM_ADDENDUM = [
  "Bidirectional Code + Wiki Maintenance Mode:",
  "- In addition to repairing the repository code, you MUST update the affected OKF wiki scene(s) using `read_wiki_file` and `edit_wiki_file` so `commitId` baselines match live HEAD, all code `anchors` exist in live code, required `dependsOn` edges are accurate, and stale prose or resolved `Pending Confirmations` are cleaned up.",
  "- Call `validate_wiki_local` after editing the wiki to verify strict OKF validation (`Errors: 0`), live code anchors, and zero remaining stale drift on the target scene(s).",
].join("\n");

export async function createEditSession(sourceReposRoot, sourceWikiDir = null) {
  const workDir = path.join(
    os.tmpdir(),
    `olw-sut-edit-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
  );
  const keepGit = Boolean(sourceWikiDir);
  await fs.cp(sourceReposRoot, workDir, {
    recursive: true,
    filter: (src) => {
      const name = path.basename(src);
      if (name === "node_modules") return false;
      if (name === ".git" && !keepGit) return false;
      return true;
    },
  });

  let wikiWorkDir = null;
  if (sourceWikiDir) {
    wikiWorkDir = path.join(
      os.tmpdir(),
      `olw-sut-wiki-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
    );
    await fs.cp(sourceWikiDir, wikiWorkDir, {
      recursive: true,
      filter: (src) => {
        const name = path.basename(src);
        return name !== ".git" && name !== ".olw" && name !== "node_modules";
      },
    });
  }

  const modifiedFiles = new Set();
  const modifiedWikiFiles = new Set();

  return {
    workDir,
    wikiWorkDir,
    async readFile(repoFile, offsetChars = 0, maxChars = 12_000) {
      const { fullPath } = resolveContainedFile(workDir, repoFile);
      const text = await fs.readFile(fullPath, "utf8");
      const offset = Math.max(0, Number(offsetChars) || 0);
      const limit = Math.min(12_000, Math.max(500, Number(maxChars) || 12_000));
      if (offset > 0 || text.length > limit) {
        const slice = text.slice(offset, offset + limit);
        return `[chars ${offset}..${offset + slice.length} of ${text.length}]\n${slice}`;
      }
      return text;
    },
    async editFile(repoFile, target, replacement) {
      const { relPosix, fullPath } = resolveContainedFile(workDir, repoFile);
      const forbidden = FORBIDDEN_EDIT_PREFIXES.find(
        (p) => relPosix.startsWith(p) || relPosix.includes(`/${p}`),
      );
      if (forbidden) {
        throw new Error(`Editing files under "${forbidden}" is forbidden: ${relPosix}`);
      }
      if (typeof target !== "string" || target.length === 0) {
        throw new Error("edit_repo_file requires a non-empty `target` string.");
      }
      if (typeof replacement !== "string") {
        throw new Error("edit_repo_file requires a string `replacement`.");
      }

      const current = (await fs.readFile(fullPath, "utf8")).replace(/\r\n/g, "\n");
      const normTarget = target.replace(/\r\n/g, "\n");
      const normReplacement = replacement.replace(/\r\n/g, "\n");

      const firstIdx = current.indexOf(normTarget);
      if (firstIdx === -1) {
        throw new Error(`Target text not found in ${relPosix}. Read the file first and copy exact lines.`);
      }
      const secondIdx = current.indexOf(normTarget, firstIdx + 1);
      if (secondIdx !== -1) {
        throw new Error(
          `Target text matched multiple locations in ${relPosix}. Include more surrounding context lines.`,
        );
      }

      const updated = `${current.slice(0, firstIdx)}${normReplacement}${current.slice(firstIdx + normTarget.length)}`;
      await fs.writeFile(fullPath, updated, "utf8");
      modifiedFiles.add(relPosix);
      return {
        ok: true,
        repoFile: relPosix,
        bytes: Buffer.byteLength(updated, "utf8"),
        modifiedCount: modifiedFiles.size,
      };
    },
    async runTests() {
      const details = [];
      let allPassed = true;

      // 1. Verify every modified TypeScript file parses and imports cleanly in Node
      for (const relPosix of [...modifiedFiles].sort()) {
        if (!relPosix.endsWith(".ts") && !relPosix.endsWith(".mjs") && !relPosix.endsWith(".js")) {
          continue;
        }
        const res = await runNodeCheck(
          ["-e", `import(${JSON.stringify(`./${relPosix}`)}).catch((e) => { console.error(e); process.exit(1); });`],
          workDir,
          15_000,
        );
        if (res.timedOut || res.exitCode !== 0) {
          allPassed = false;
          details.push(
            `Import check failed for ${relPosix}: ${(res.stderr || res.stdout).trim().slice(0, 400)}`,
          );
        }
      }

      // 2. Run public baseline regression suite if present
      const baselinePath = path.join(workDir, "tests-public", "baseline.test.ts");
      try {
        await fs.access(baselinePath);
        const testRes = await runNodeCheck(["--test", "tests-public/baseline.test.ts"], workDir, 20_000);
        if (testRes.timedOut || testRes.exitCode !== 0) {
          allPassed = false;
          details.push(
            `Baseline tests failed: ${(testRes.stderr || testRes.stdout).trim().slice(0, 600)}`,
          );
        } else {
          details.push("Public baseline tests passed.");
        }
      } catch {
        // No public baseline test file in this workspace
      }

      return {
        passed: allPassed,
        modifiedFiles: [...modifiedFiles].sort(),
        details: details.join("\n") || "All checks passed.",
      };
    },
    async readWikiFile(wikiFile) {
      if (!wikiWorkDir) {
        throw new Error("Wiki editing is not enabled for this task.");
      }
      const { fullPath } = resolveContainedFile(wikiWorkDir, wikiFile);
      return await fs.readFile(fullPath, "utf8");
    },
    async editWikiFile(wikiFile, target, replacement) {
      if (!wikiWorkDir) {
        throw new Error("Wiki editing is not enabled for this task.");
      }
      const { relPosix, fullPath } = resolveContainedFile(wikiWorkDir, wikiFile);
      if (
        relPosix.startsWith(".git/") ||
        relPosix.startsWith(".olw/") ||
        relPosix.includes("/.git/") ||
        relPosix.includes("/.olw/")
      ) {
        throw new Error(`Editing protected wiki path is forbidden: ${relPosix}`);
      }
      if (typeof target !== "string" || target.length === 0) {
        throw new Error("edit_wiki_file requires a non-empty `target` string.");
      }
      if (typeof replacement !== "string") {
        throw new Error("edit_wiki_file requires a string `replacement`.");
      }
      const current = (await fs.readFile(fullPath, "utf8")).replace(/\r\n/g, "\n");
      const normTarget = target.replace(/\r\n/g, "\n");
      const normReplacement = replacement.replace(/\r\n/g, "\n");
      const firstIdx = current.indexOf(normTarget);
      if (firstIdx === -1) {
        throw new Error(`Target text not found in wiki file ${relPosix}. Read it first.`);
      }
      const secondIdx = current.indexOf(normTarget, firstIdx + 1);
      if (secondIdx !== -1) {
        throw new Error(`Target text matched multiple locations in wiki file ${relPosix}.`);
      }
      const updated = `${current.slice(0, firstIdx)}${normReplacement}${current.slice(firstIdx + normTarget.length)}`;
      await fs.writeFile(fullPath, updated, "utf8");
      modifiedWikiFiles.add(relPosix);
      return {
        ok: true,
        wikiFile: relPosix,
        bytes: Buffer.byteLength(updated, "utf8"),
        modifiedWikiCount: modifiedWikiFiles.size,
      };
    },
    async validateWikiLocal() {
      if (!wikiWorkDir) {
        throw new Error("Wiki validation is not enabled for this task.");
      }
      const val = await runNodeCheck(
        [CLI_BIN_PATH, "validate", "--wiki", wikiWorkDir, "--strict", "--check-anchors", "--repos-dir", workDir, "--json"],
        workDir,
        20_000,
      );
      const diff = await runNodeCheck(
        [CLI_BIN_PATH, "diff-impact", "--wiki", wikiWorkDir, "--repos-dir", workDir, "--json"],
        workDir,
        20_000,
      );
      let valJson = null;
      let diffJson = null;
      try {
        valJson = JSON.parse(val.stdout);
      } catch {
        valJson = { raw: (val.stdout || val.stderr).slice(0, 1500) };
      }
      try {
        diffJson = JSON.parse(diff.stdout);
      } catch {
        diffJson = { raw: (diff.stdout || diff.stderr).slice(0, 1500) };
      }
      return {
        validateValid: Boolean(valJson?.valid),
        validateErrors: valJson?.issues?.filter?.((i) => i.severity === "error") ?? valJson,
        impactedScenes: (diffJson?.impactedScenes ?? []).map((s) => ({
          sceneId: s.sceneId,
          impactType: s.impactType,
          reasons: s.reasons,
        })),
        brokenAnchors: diffJson?.brokenAnchors ?? [],
        repoHeads: (diffJson?.repoStatuses ?? []).map((r) => ({
          repo: r.repo,
          baselineCommitId: r.baselineCommitId,
          headCommitId: r.headCommitId,
          status: r.status,
        })),
      };
    },
    async collectPatchFiles() {
      const patchFiles = {};
      for (const relPosix of [...modifiedFiles].sort()) {
        const { fullPath } = resolveContainedFile(workDir, relPosix);
        patchFiles[relPosix] = await fs.readFile(fullPath, "utf8");
      }
      return patchFiles;
    },
    async collectWikiPatchFiles() {
      if (!wikiWorkDir) return {};
      const wikiPatchFiles = {};
      for (const relPosix of [...modifiedWikiFiles].sort()) {
        const { fullPath } = resolveContainedFile(wikiWorkDir, relPosix);
        wikiPatchFiles[relPosix] = await fs.readFile(fullPath, "utf8");
      }
      return wikiPatchFiles;
    },
    async cleanup() {
      await fs.rm(workDir, { recursive: true, force: true });
      if (wikiWorkDir) {
        await fs.rm(wikiWorkDir, { recursive: true, force: true });
      }
    },
  };
}
