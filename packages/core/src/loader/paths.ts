import fs from "node:fs/promises";
import path from "node:path";

export function isPathStrictlyInsideRoot(rootPath: string, candidatePath: string): boolean {
  const normRoot =
    process.platform === "win32" ? path.resolve(rootPath).toLowerCase() : path.resolve(rootPath);
  const normCandidate =
    process.platform === "win32"
      ? path.resolve(candidatePath).toLowerCase()
      : path.resolve(candidatePath);
  const rel = path.relative(normRoot, normCandidate);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export async function isRealpathStrictlyInside(
  rootRealPath: string,
  candidatePath: string,
): Promise<boolean> {
  try {
    const candidateRealPath = await fs.realpath(candidatePath);
    return isPathStrictlyInsideRoot(rootRealPath, candidateRealPath);
  } catch {
    return false;
  }
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
