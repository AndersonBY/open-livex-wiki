import fs from "node:fs/promises";
import path from "node:path";
import {
  inspectGitFileAtRef,
  isBareGitRepository,
  isGitRepoRoot,
  resolveGitCommit,
} from "../git-utils.js";
import { isPathStrictlyInsideRoot } from "../loader/paths.js";
import type { Anchor, CorpusSourceRef } from "../types.js";
import { containsSymbol, isSafeContainedRelativePath, toPosixPath } from "../utils.js";
import { computeFileSha256 } from "./source-resolver.js";

async function resolveContainedRegularFile(
  resolvedRootDir: string,
  rootRealDir: string,
  ownerLabel: string,
  ownerKind: "repository" | "source",
  normRelFile: string,
): Promise<{ ok: true; realFilePath: string } | { ok: false; message: string }> {
  const targetFile = path.resolve(resolvedRootDir, normRelFile);
  if (
    !isSafeContainedRelativePath(normRelFile) ||
    !isPathStrictlyInsideRoot(resolvedRootDir, targetFile)
  ) {
    return {
      ok: false,
      message: `File "${normRelFile}" escapes ${ownerKind} root "${ownerLabel}"`,
    };
  }

  try {
    const lstat = await fs.lstat(targetFile);
    const targetRealFile = await fs.realpath(targetFile);
    if (!isPathStrictlyInsideRoot(rootRealDir, targetRealFile)) {
      return {
        ok: false,
        message: `File "${normRelFile}" resolves via symlink/junction outside ${ownerKind} root "${ownerLabel}"`,
      };
    }
    const stat = lstat.isSymbolicLink() ? await fs.stat(targetRealFile) : lstat;
    if (!stat.isFile()) {
      return {
        ok: false,
        message: `Path "${normRelFile}" in ${ownerKind} "${ownerLabel}" is not a regular file`,
      };
    }
    return { ok: true, realFilePath: targetRealFile };
  } catch {
    let ancestor = path.dirname(targetFile);
    while (isPathStrictlyInsideRoot(resolvedRootDir, ancestor)) {
      try {
        const ancestorReal = await fs.realpath(ancestor);
        if (!isPathStrictlyInsideRoot(rootRealDir, ancestorReal)) {
          return {
            ok: false,
            message: `Path "${normRelFile}" traverses a symlink/junction outside ${ownerKind} root "${ownerLabel}"`,
          };
        }
        break;
      } catch {
        ancestor = path.dirname(ancestor);
      }
    }
    return {
      ok: false,
      message: `File "${normRelFile}" not found in ${ownerKind} "${ownerLabel}"`,
    };
  }
}

export async function verifySourceAnchorOnDisk(
  sourceDir: string | undefined,
  anchor: Anchor,
): Promise<
  | { ok: true }
  | {
      ok: false;
      code: "ANCHOR_SOURCE_UNREACHABLE" | "BROKEN_ANCHOR_FILE" | "BROKEN_ANCHOR_SYMBOL";
      message: string;
    }
> {
  const sourceLabel = anchor.source ?? "unknown-source";
  if (!sourceDir) {
    return {
      ok: false,
      code: "ANCHOR_SOURCE_UNREACHABLE",
      message: `No local path configured for corpus source "${sourceLabel}"`,
    };
  }

  const resolvedSourceDir = path.resolve(sourceDir);
  let sourceRealDir: string;
  try {
    await fs.access(resolvedSourceDir);
    sourceRealDir = await fs.realpath(resolvedSourceDir);
    if (!(await fs.stat(sourceRealDir)).isDirectory()) {
      return {
        ok: false,
        code: "ANCHOR_SOURCE_UNREACHABLE",
        message: `Corpus source path "${sourceDir}" for "${sourceLabel}" is not a directory`,
      };
    }
  } catch {
    return {
      ok: false,
      code: "ANCHOR_SOURCE_UNREACHABLE",
      message: `Corpus source directory "${sourceDir}" for "${sourceLabel}" does not exist`,
    };
  }

  const normAnchorFile = toPosixPath(anchor.file).replace(/^(?:\.\/|\/)+/, "");
  const fileCheck = await resolveContainedRegularFile(
    resolvedSourceDir,
    sourceRealDir,
    sourceLabel,
    "source",
    normAnchorFile,
  );
  if (!fileCheck.ok) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_FILE",
      message: `Anchor ${fileCheck.message}`,
    };
  }

  if (anchor.symbol) {
    const content = await fs.readFile(fileCheck.realFilePath, "utf8");
    if (!containsSymbol(content, anchor.symbol)) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_SYMBOL",
        message: `Anchor symbol "${anchor.symbol}" not found in "${normAnchorFile}" (${sourceLabel})`,
      };
    }
  }

  return { ok: true };
}

export async function verifyCorpusSourceRefOnDisk(
  sourceDir: string | undefined,
  sourceRef: CorpusSourceRef,
  fallbackDocFile: string | undefined,
  sha256Cache?: Map<string, string>,
): Promise<
  | { ok: true; normPath?: string }
  | {
      ok: false;
      code: "SOURCE_UNREACHABLE" | "BROKEN_SOURCE_FILE" | "SOURCE_SHA256_MISMATCH";
      normPath?: string;
      actualSha256?: string;
      message: string;
    }
> {
  if (!sourceDir) {
    return {
      ok: false,
      code: "SOURCE_UNREACHABLE",
      message: `No local path configured for corpus source "${sourceRef.source}"`,
    };
  }

  const resolvedSourceDir = path.resolve(sourceDir);
  let sourceRealDir: string;
  try {
    await fs.access(resolvedSourceDir);
    sourceRealDir = await fs.realpath(resolvedSourceDir);
    if (!(await fs.stat(sourceRealDir)).isDirectory()) {
      return {
        ok: false,
        code: "SOURCE_UNREACHABLE",
        message: `Corpus source path "${sourceDir}" for "${sourceRef.source}" is not a directory`,
      };
    }
  } catch {
    return {
      ok: false,
      code: "SOURCE_UNREACHABLE",
      message: `Corpus source directory "${sourceDir}" for "${sourceRef.source}" does not exist`,
    };
  }

  const rawTargetRel = sourceRef.path ?? (sourceRef.sha256 ? fallbackDocFile : undefined);
  if (!rawTargetRel) {
    if (sourceRef.sha256) {
      return {
        ok: false,
        code: "BROKEN_SOURCE_FILE",
        message: `Source "${sourceRef.source}" specifies sha256 without a file path`,
      };
    }
    return { ok: true };
  }

  const normRel = toPosixPath(rawTargetRel).replace(/^(?:\.\/|\/)+/, "");
  const fileCheck = await resolveContainedRegularFile(
    resolvedSourceDir,
    sourceRealDir,
    sourceRef.source,
    "source",
    normRel,
  );
  if (!fileCheck.ok) {
    return {
      ok: false,
      code: "BROKEN_SOURCE_FILE",
      normPath: normRel,
      message: fileCheck.message,
    };
  }

  if (sourceRef.sha256) {
    const actualSha256 = await computeFileSha256(fileCheck.realFilePath, sha256Cache);
    if (actualSha256.toLowerCase() !== sourceRef.sha256.toLowerCase()) {
      return {
        ok: false,
        code: "SOURCE_SHA256_MISMATCH",
        normPath: normRel,
        actualSha256,
        message: `Source "${sourceRef.source}" file "${normRel}" SHA-256 mismatch (pinned ${sourceRef.sha256.slice(0, 12)}..., actual ${actualSha256.slice(0, 12)}...)`,
      };
    }
  }

  return { ok: true, normPath: normRel };
}

export async function verifyAnchorOnDisk(
  repoDir: string | undefined,
  anchor: Anchor,
): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
  if (!repoDir) {
    return {
      ok: false,
      code: "ANCHOR_REPO_UNREACHABLE",
      message: `No local checkout path configured for repository "${anchor.repo}"`,
    };
  }

  try {
    await fs.access(repoDir);
  } catch {
    return {
      ok: false,
      code: "ANCHOR_REPO_UNREACHABLE",
      message: `Repository checkout "${repoDir}" for "${anchor.repo}" does not exist`,
    };
  }

  const normAnchorFile = toPosixPath(anchor.file).replace(/^(?:\.\/|\/)+/, "");
  const resolvedRepoDir = path.resolve(repoDir);
  const targetFile = path.resolve(resolvedRepoDir, normAnchorFile);

  if (
    !isSafeContainedRelativePath(normAnchorFile) ||
    !isPathStrictlyInsideRoot(resolvedRepoDir, targetFile)
  ) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_FILE",
      message: `Anchor file "${normAnchorFile}" escapes repository root "${anchor.repo}"`,
    };
  }

  let repoRealDir = resolvedRepoDir;
  try {
    repoRealDir = await fs.realpath(resolvedRepoDir);
  } catch {
    return {
      ok: false,
      code: "ANCHOR_REPO_UNREACHABLE",
      message: `Repository checkout "${repoDir}" for "${anchor.repo}" could not be resolved`,
    };
  }

  const isBareRepo = isGitRepoRoot(resolvedRepoDir) && (await isBareGitRepository(resolvedRepoDir));

  // Bare Git repository: verify `HEAD:<file>` exists strictly as a `"blob"` (rejecting `"tree"` directories)
  if (isBareRepo) {
    const headSha = await resolveGitCommit(resolvedRepoDir, "HEAD");
    if (!headSha) {
      return {
        ok: false,
        code: "ANCHOR_REPO_UNREACHABLE",
        message: `Repository "${anchor.repo}" at "${resolvedRepoDir}" has no resolvable HEAD commit`,
      };
    }

    const gitBlob = await inspectGitFileAtRef(
      resolvedRepoDir,
      headSha,
      normAnchorFile,
      Boolean(anchor.symbol),
    );
    if (!gitBlob.exists) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_FILE",
        message: `Anchor file "${normAnchorFile}" not found as blob in bare repo "${anchor.repo}"`,
      };
    }

    if (anchor.symbol && (!gitBlob.content || !containsSymbol(gitBlob.content, anchor.symbol))) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_SYMBOL",
        message: `Anchor symbol "${anchor.symbol}" not found in "${normAnchorFile}" (${anchor.repo})`,
      };
    }

    return { ok: true };
  }

  // Non-bare working-tree checkout: inspect live file on disk ONLY (never fall back to deleted files in `HEAD`!)
  let content: string | undefined;
  let fileExists = false;

  try {
    const lstat = await fs.lstat(targetFile);
    const targetRealFile = await fs.realpath(targetFile);
    if (!isPathStrictlyInsideRoot(repoRealDir, targetRealFile)) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_FILE",
        message: `Anchor file "${normAnchorFile}" resolves via symlink/junction outside repository root "${anchor.repo}"`,
      };
    }
    const stat = lstat.isSymbolicLink() ? await fs.stat(targetRealFile) : lstat;
    if (!stat.isFile()) {
      return {
        ok: false,
        code: "BROKEN_ANCHOR_FILE",
        message: `Anchor path "${normAnchorFile}" in repo "${anchor.repo}" is not a regular file`,
      };
    }
    fileExists = true;
    if (anchor.symbol) {
      content = await fs.readFile(targetRealFile, "utf8");
    }
  } catch {
    let ancestor = path.dirname(targetFile);
    while (isPathStrictlyInsideRoot(resolvedRepoDir, ancestor)) {
      try {
        const ancestorReal = await fs.realpath(ancestor);
        if (!isPathStrictlyInsideRoot(repoRealDir, ancestorReal)) {
          return {
            ok: false,
            code: "BROKEN_ANCHOR_FILE",
            message: `Anchor path "${normAnchorFile}" traverses a symlink/junction outside repository root "${anchor.repo}"`,
          };
        }
        break;
      } catch {
        ancestor = path.dirname(ancestor);
      }
    }
  }

  if (!fileExists) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_FILE",
      message: `Anchor file "${normAnchorFile}" not found in working tree of repo "${anchor.repo}"`,
    };
  }

  if (anchor.symbol && (!content || !containsSymbol(content, anchor.symbol))) {
    return {
      ok: false,
      code: "BROKEN_ANCHOR_SYMBOL",
      message: `Anchor symbol "${anchor.symbol}" not found in "${normAnchorFile}" (${anchor.repo})`,
    };
  }

  return { ok: true };
}
