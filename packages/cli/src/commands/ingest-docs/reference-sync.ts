import {
  type AnySceneFrontmatter,
  type LoadedWiki,
  type ReferenceLinkCandidateScene,
  type ReferenceScopeMode,
  type SceneFrontmatter,
  computeCrossSceneReferenceLinks,
  parseFrontmatterMarkdown,
  stringifySafeYaml,
} from "@open-livex-wiki/core";
import { writeFileAtomic } from "../../repo-utils.js";

export interface PendingScene {
  domainId: string;
  targetPath: string;
  frontmatter: SceneFrontmatter;
  body: string;
}

export function manualDependencies(meta?: AnySceneFrontmatter): string[] {
  const auto = new Set(meta?.autoDependsOn);
  return meta?.dependsOn.filter((dep) => !auto.has(dep)) ?? [];
}

function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export async function syncReferences(
  wiki: LoadedWiki,
  pending: Map<string, PendingScene>,
  scopeMode: ReferenceScopeMode,
) {
  const candidates: ReferenceLinkCandidateScene[] = [];
  function addCandidate(id: string, domainId: string, meta: AnySceneFrontmatter, body: string) {
    const source = meta.sources?.[0];
    const document = meta.anchors?.find((anchor) => anchor.kind === "document");
    const details = wiki.scenes.get(id)?.details ?? [];
    candidates.push({
      id,
      domainId,
      title: meta.title,
      source: source?.source ?? document?.source,
      file: source?.path ?? document?.file,
      text: [meta.title, meta.summary, body, ...details.map((detail) => detail.content)].join("\n"),
      existingDependsOn: manualDependencies(meta),
    });
  }
  for (const [id, scene] of pending)
    addCandidate(id, scene.domainId, scene.frontmatter, scene.body);
  for (const scene of wiki.scenes.values()) {
    if (!pending.has(scene.id))
      addCandidate(scene.id, scene.domainId, scene.frontmatter, scene.content);
  }

  const links = computeCrossSceneReferenceLinks(candidates, { scopeMode });
  for (const { id, existingDependsOn } of candidates) {
    const manual = new Set(existingDependsOn);
    const auto = (links.dependsOnByScene.get(id) ?? []).filter((dep) => !manual.has(dep)).sort();
    const dependsOn = [...new Set([...manual, ...auto])].sort();
    const planned = pending.get(id);
    if (planned) {
      planned.frontmatter.dependsOn = dependsOn;
      if (auto.length) planned.frontmatter.autoDependsOn = auto;
      else delete planned.frontmatter.autoDependsOn;
      continue;
    }
    const scene = wiki.scenes.get(id)!;
    if (
      sameIds(dependsOn, scene.frontmatter.dependsOn) &&
      sameIds(auto, scene.frontmatter.autoDependsOn ?? [])
    )
      continue;
    // Keep extension fields and the original body when only the dependency lists change.
    const updated = {
      ...parseFrontmatterMarkdown(scene.raw).data,
      ...scene.frontmatter,
      dependsOn,
    };
    if (auto.length) updated.autoDependsOn = auto;
    else delete updated.autoDependsOn;
    await writeFileAtomic(
      scene.filePath,
      ["---", stringifySafeYaml(updated).trimEnd(), "---", scene.content].join("\n"),
      wiki.rootDir,
    );
  }
  return links;
}
