import type { Anchor, SceneDoc } from "../types.js";
import type { ResolvedCoverageTarget } from "./targets.js";

export const extension = /\.(?:pdf|docx?|markdown|md|txt|csv|tsv)/i;
export const documentExtension = new RegExp(extension.source + "$", "i");
export const unsafeSourcePath = /(?:^|\/)\.\.(?:\/|$)|:\/\//;
export const normalizeFile = (path: string) =>
  path.trim().replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function sceneSourcePaths(scene: SceneDoc): string[] {
  const paths = (scene.frontmatter.sources ?? []).flatMap((ref) => (ref.path ? [ref.path] : []));
  for (const anchor of scene.frontmatter.anchors ?? []) {
    if (anchor.kind !== "document" && !documentExtension.test(anchor.file)) continue;
    if (!documentOwners(scene, anchor).length) paths.push(anchor.file);
  }
  return paths;
}

function documentOwners(scene: SceneDoc, anchor: Anchor): string[] {
  const file = normalizeFile(anchor.file);
  const paths = (scene.frontmatter.sources ?? [])
    .filter((ref) => !anchor.source || ref.source === anchor.source)
    .flatMap((ref) => (ref.path ? [normalizeFile(ref.path)] : []));
  return paths.includes(file) ? [file] : paths.filter((path) => path.endsWith("/" + file));
}

export function sceneSourceFiles(scene: SceneDoc): string[] {
  return sceneSourcePaths(scene).map(normalizeFile);
}

export function matchesSourcePath(candidate: string, target: ResolvedCoverageTarget): boolean {
  const file = target.resolvedSourcePath ?? normalizeFile(target.label);
  if (target.exactSourcePath) return candidate === file;
  return file.includes("/")
    ? candidate === file || candidate.endsWith("/" + file)
    : basename(candidate) === file;
}

export function matchesSceneSourceFile(scene: SceneDoc, target: ResolvedCoverageTarget): boolean {
  return sceneSourceFiles(scene).some((path) => matchesSourcePath(path, target));
}

export function matchesAnchorSourceFile(
  scene: SceneDoc,
  anchor: Anchor,
  target: ResolvedCoverageTarget,
) {
  const file = normalizeFile(anchor.file);
  const document = anchor.kind === "document" || documentExtension.test(file);
  if (document) {
    const owners = documentOwners(scene, anchor);
    return owners.length
      ? owners.every((path) => matchesSourcePath(path, target))
      : matchesSourcePath(file, target);
  }
  const references = (scene.frontmatter.sources ?? [])
    .filter((ref) => !anchor.source || ref.source === anchor.source)
    .flatMap((ref) => (ref.path ? [normalizeFile(ref.path)] : []));
  // An asset path has no document basename. Its source must identify the owner unambiguously.
  const paths = anchor.source ? references : sceneSourceFiles(scene);
  return paths.length > 0 && paths.every((path) => matchesSourcePath(path, target));
}
