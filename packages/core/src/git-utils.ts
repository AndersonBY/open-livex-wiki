import { execFile, spawn } from "node:child_process";
import fsSync from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { toPosixPath } from "./utils.js";

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const FULL_COMMIT_SHA_REGEX = /^[0-9a-f]{40}$/i;

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || /\s/.test(value[i] ?? "")) {
      return true;
    }
  }
  return false;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export interface RunGitOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
}

/**
 * Returns `true` iff `ref` is a safe single Git revision token (never starts with `-`,
 * contains no whitespace, NUL/control characters, range `..`, or colon `:`).
 * Prevents Git option injection such as `--output=...`, `--upload-pack=...`, or `-c`.
 */
export function isSafeGitRef(ref: string): boolean {
  if (typeof ref !== "string" || ref.length === 0 || ref.length > 256) {
    return false;
  }
  if (ref.startsWith("-") || hasControlOrWhitespace(ref)) {
    return false;
  }
  if (ref.includes("..") || ref.includes(":")) {
    return false;
  }
  return true;
}

/**
 * Validates `ref` via `isSafeGitRef` and throws a descriptive error on unsafe input.
 */
export function assertSafeGitRef(ref: string, label = "git ref"): string {
  if (!isSafeGitRef(ref)) {
    throw new Error(
      `Unsafe or malformed ${label} "${ref}": revisions must not start with "-", contain whitespace/control characters, "..", or ":"`,
    );
  }
  return ref;
}

function isSafeGitTreePath(posixFilePath: string): boolean {
  if (!posixFilePath || posixFilePath.startsWith("-")) {
    return false;
  }
  if (hasControlChars(posixFilePath)) {
    return false;
  }
  const segments = posixFilePath.split("/");
  return segments.every((seg) => seg !== "..");
}

/**
 * Executes `git` safely via `execFile` (no shell interpolation, Windows-safe paths,
 * `core.quotepath=false` so UTF-8 paths are never octal-escaped).
 */
export async function runGit(
  args: string[],
  options: RunGitOptions,
): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: options.cwd,
    maxBuffer: GIT_MAX_BUFFER,
    env: options.env ? { ...process.env, ...options.env } : process.env,
  });
  return {
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

/**
 * Checks whether `dirPath` itself is the root of a working-tree Git repository,
 * a Git worktree, or a bare Git repository (preventing accidental climb to an ancestor `.git`).
 */
export function isGitRepoRoot(dirPath: string): boolean {
  const resolved = path.resolve(dirPath);
  if (!fsSync.existsSync(resolved)) {
    return false;
  }

  // Standard checkout or git worktree has `.git` directory or file
  if (fsSync.existsSync(path.join(resolved, ".git"))) {
    return true;
  }

  // Bare git repository has `HEAD` file and `objects` directory
  const headPath = path.join(resolved, "HEAD");
  const objectsPath = path.join(resolved, "objects");
  try {
    return fsSync.statSync(headPath).isFile() && fsSync.statSync(objectsPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Returns `true` iff `repoDir` is a bare Git repository (`git rev-parse --is-bare-repository`).
 */
export async function isBareGitRepository(repoDir: string): Promise<boolean> {
  const resolved = path.resolve(repoDir);
  if (!isGitRepoRoot(resolved)) {
    return false;
  }
  try {
    const { stdout } = await runGit(["rev-parse", "--is-bare-repository"], { cwd: resolved });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

/**
 * Resolves a Git revision (`HEAD`, branch, tag, or commit SHA) to a validated 40-char commit SHA.
 */
export async function resolveGitCommit(repoDir: string, rev: string): Promise<string | undefined> {
  if (!isSafeGitRef(rev)) {
    return undefined;
  }
  try {
    const { stdout } = await runGit(
      ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`],
      { cwd: repoDir },
    );
    const sha = stdout.trim();
    return FULL_COMMIT_SHA_REGEX.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks whether `<ref>:<posixFilePath>` exists strictly as a `"blob"` object (rejecting `"tree"`
 * directories and commits) in a Git repository via `git cat-file -t <ref>:<file>`, and optionally
 * reads its UTF-8 blob content.
 */
export async function inspectGitFileAtRef(
  repoDir: string,
  ref: string,
  posixFilePath: string,
  readContent: boolean,
): Promise<{ exists: boolean; content?: string }> {
  if (!isSafeGitRef(ref) || !isSafeGitTreePath(posixFilePath)) {
    return { exists: false };
  }

  const spec = `${ref}:${posixFilePath}`;
  try {
    const { stdout: objType } = await runGit(["cat-file", "-t", spec], { cwd: repoDir });
    if (objType.trim() !== "blob") {
      return { exists: false };
    }
  } catch {
    return { exists: false };
  }

  if (!readContent) {
    return { exists: true };
  }

  try {
    const { stdout } = await runGit(["cat-file", "blob", spec], { cwd: repoDir });
    return { exists: true, content: stdout };
  } catch {
    return { exists: false };
  }
}

export interface GitTreeEntry {
  mode: string;
  type: string;
  oid: string;
  path: string;
}

/**
 * Lists all recursive tree entries at `treeSpec` (e.g. `<commitSha>` or `<commitSha>:<prefix>`)
 * using NUL-delimited `git ls-tree -r -z`.
 */
export async function listGitTreeEntriesAtRef(
  repoDir: string,
  treeSpec: string,
): Promise<GitTreeEntry[]> {
  try {
    const { stdout } = await runGit(["ls-tree", "-r", "-z", treeSpec], { cwd: repoDir });
    const entries: GitTreeEntry[] = [];
    for (const record of stdout.split("\0")) {
      if (!record) {
        continue;
      }
      const match = /^([0-7]+)\s+(\S+)\s+([0-9a-f]{40,64})\t([\s\S]+)$/i.exec(record);
      if (match?.[1] && match[2] && match[3] && match[4]) {
        entries.push({
          mode: match[1],
          type: match[2],
          oid: match[3].toLowerCase(),
          path: toPosixPath(match[4]),
        });
      }
    }
    return entries;
  } catch {
    return [];
  }
}

/**
 * Reads multiple Git blob objects in a single `git cat-file --batch` subprocess.
 */
export async function readGitBlobsBatch(
  repoDir: string,
  oids: string[],
): Promise<Map<string, Buffer>> {
  const uniqueOids = Array.from(
    new Set(oids.map((id) => id.trim().toLowerCase()).filter((id) => /^[0-9a-f]{40,64}$/.test(id))),
  );
  const blobs = new Map<string, Buffer>();
  if (uniqueOids.length === 0) {
    return blobs;
  }

  const rawBuffer = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", ["-c", "core.quotepath=false", "cat-file", "--batch"], {
      cwd: repoDir,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks));
      } else {
        reject(
          new Error(
            `git cat-file --batch exited with code ${code}: ${Buffer.concat(stderrChunks).toString("utf8").trim()}`,
          ),
        );
      }
    });

    child.stdin.end(`${uniqueOids.join("\n")}\n`);
  });

  let offset = 0;
  while (offset < rawBuffer.length) {
    const nlIdx = rawBuffer.indexOf(0x0a, offset);
    if (nlIdx === -1) {
      break;
    }
    const header = rawBuffer.subarray(offset, nlIdx).toString("utf8").replace(/\r$/, "");
    const parts = header.split(" ");
    const oid = (parts[0] ?? "").toLowerCase();
    const typeOrMissing = parts[1] ?? "";
    if (!oid || typeOrMissing === "missing") {
      offset = nlIdx + 1;
      continue;
    }
    const size = Number.parseInt(parts[2] ?? "0", 10);
    const bodyStart = nlIdx + 1;
    const bodyEnd = bodyStart + size;
    if (Number.isNaN(size) || size < 0 || bodyEnd > rawBuffer.length) {
      break;
    }
    if (typeOrMissing === "blob") {
      blobs.set(oid, Buffer.from(rawBuffer.subarray(bodyStart, bodyEnd)));
    }
    offset = bodyEnd;
    if (rawBuffer[offset] === 0x0d && rawBuffer[offset + 1] === 0x0a) {
      offset += 2;
    } else if (rawBuffer[offset] === 0x0a) {
      offset += 1;
    }
  }

  return blobs;
}

/**
 * Checks and reads multiple `<ref>:<file>` blobs in a single `git cat-file --batch` subprocess.
 * Directories (`tree` objects) and missing paths return `{ exists: false }`, matching `inspectGitFileAtRef`.
 */
export async function inspectGitFilesAtRefBatch(
  repoDir: string,
  ref: string,
  requests: ReadonlyArray<{ file: string; readContent: boolean }>,
): Promise<Map<string, { exists: boolean; content?: string }>> {
  const results = new Map<string, { exists: boolean; content?: string }>();
  if (!isSafeGitRef(ref) || requests.length === 0) {
    return results;
  }

  const validReqs: Array<{ file: string; posixFile: string; readContent: boolean }> = [];
  for (const req of requests) {
    const posixFile = toPosixPath(req.file).replace(/^(?:\.\/|\/)+/, "");
    if (!isSafeGitTreePath(posixFile)) {
      results.set(req.file, { exists: false });
      continue;
    }
    validReqs.push({ file: req.file, posixFile, readContent: req.readContent });
  }
  if (validReqs.length === 0) {
    return results;
  }

  const rawBuffer = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn("git", ["-c", "core.quotepath=false", "cat-file", "--batch"], {
      cwd: repoDir,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks));
      } else {
        reject(
          new Error(
            `git cat-file --batch exited with code ${code}: ${Buffer.concat(stderrChunks).toString("utf8").trim()}`,
          ),
        );
      }
    });

    child.stdin.end(`${validReqs.map((r) => `${ref}:${r.posixFile}`).join("\n")}\n`);
  });

  let offset = 0;
  for (const req of validReqs) {
    if (offset >= rawBuffer.length) {
      results.set(req.file, { exists: false });
      continue;
    }
    const nlIdx = rawBuffer.indexOf(0x0a, offset);
    if (nlIdx === -1) {
      results.set(req.file, { exists: false });
      break;
    }
    const header = rawBuffer.subarray(offset, nlIdx).toString("utf8").replace(/\r$/, "");
    const objMatch = /^([0-9a-f]{40,64}) (blob|tree|commit|tag) (\d+)$/i.exec(header);
    if (!objMatch) {
      results.set(req.file, { exists: false });
      offset = nlIdx + 1;
      continue;
    }
    const objType = objMatch[2]!.toLowerCase();
    const size = Number.parseInt(objMatch[3]!, 10);
    const bodyStart = nlIdx + 1;
    const bodyEnd = bodyStart + size;
    if (Number.isNaN(size) || size < 0 || bodyEnd > rawBuffer.length) {
      results.set(req.file, { exists: false });
      break;
    }
    if (objType === "blob") {
      results.set(
        req.file,
        req.readContent
          ? { exists: true, content: rawBuffer.subarray(bodyStart, bodyEnd).toString("utf8") }
          : { exists: true },
      );
    } else {
      results.set(req.file, { exists: false });
    }
    offset = bodyEnd;
    if (rawBuffer[offset] === 0x0d && rawBuffer[offset + 1] === 0x0a) {
      offset += 2;
    } else if (rawBuffer[offset] === 0x0a) {
      offset += 1;
    }
  }

  return results;
}

export async function changedGitFiles(cwd: string, base: string, head: string): Promise<string[]> {
  if (base === head) return [];
  const { stdout } = await runGit(
    ["diff", "--no-renames", "--name-only", "-z", "--end-of-options", `${base}..${head}`],
    { cwd },
  );
  return Array.from(new Set(stdout.split("\0").filter(Boolean).map(toPosixPath))).sort((a, b) =>
    a.localeCompare(b),
  );
}

/** --revs-only stops at the first unresolved ref. HEAD must come first. */
export async function resolveHeadAndBaseline(
  dir: string,
  baseline: string,
): Promise<{ head?: string; base?: string }> {
  if (!isSafeGitRef(baseline)) throw new Error("Invalid Git baseline");
  const { stdout } = await runGit(
    ["rev-parse", "--revs-only", "--end-of-options", "HEAD^{commit}", `${baseline}^{commit}`],
    { cwd: dir },
  );
  const [head, base] = stdout.trim().split(/\r?\n/);
  return {
    head: head && FULL_COMMIT_SHA_REGEX.test(head) ? head : undefined,
    base: base && FULL_COMMIT_SHA_REGEX.test(base) ? base : undefined,
  };
}
