import {
  type AnySceneFrontmatter,
  type LoadedWiki,
  type ReferenceLinkCandidateScene,
  type ReferenceScopeMode,
  type SceneFrontmatter,
  referenceCandidate,
  planReferenceUpdates,
  type SceneDoc,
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
  const ids = new Set(right);
  return left.length === right.length && left.every((id) => ids.has(id));
}

export async function writeDependencies(
  wiki: LoadedWiki,
  scene: SceneDoc,
  dependsOn: string[],
  auto: string[] | undefined,
) {
  const { data, content } = parseFrontmatterMarkdown(scene.raw);
  data.dependsOn = dependsOn;
  if (auto !== undefined) data.autoDependsOn = auto;
  else delete data.autoDependsOn;
  await writeFileAtomic(
    scene.filePath,
    ["---", stringifySafeYaml(data).trimEnd(), "---", content].join("\n"),
    wiki.rootDir,
  );
}

export async function migrateReferences(
  wiki: LoadedWiki,
  scopeMode: ReferenceScopeMode,
  pruneUnattributed: boolean,
  apply: boolean,
) {
  const { updates } = planReferenceUpdates(wiki, { scopeMode, pruneUnattributed });
  const changes = [];
  for (const { id, dependsOn, autoDependsOn } of updates) {
    const scene = wiki.scenes.get(id)!;
    const meta = scene.frontmatter;
    if (
      sameIds(dependsOn, meta.dependsOn) &&
      sameIds(autoDependsOn, meta.autoDependsOn ?? []) &&
      !(dependsOn.length && meta.autoDependsOn === undefined)
    )
      continue;
    changes.push({ id, dependsOn, autoDependsOn });
    if (apply) await writeDependencies(wiki, scene, dependsOn, autoDependsOn);
  }
  return { applied: apply, updates: changes };
}

export async function syncReferences(
  wiki: LoadedWiki,
  pending: Map<string, PendingScene>,
  scopeMode: ReferenceScopeMode,
) {
  const replacements = new Map<string, ReferenceLinkCandidateScene>();
  for (const [id, scene] of pending)
    replacements.set(
      id,
      referenceCandidate(
        id,
        scene.domainId,
        scene.frontmatter,
        scene.body,
        wiki.scenes.get(id)?.details ?? [],
      ),
    );
  const { links, updates } = planReferenceUpdates(wiki, { scopeMode }, replacements);
  for (const { id, dependsOn, autoDependsOn } of updates) {
    const planned = pending.get(id);
    const scene = wiki.scenes.get(id);
    const prev = scene?.frontmatter.autoDependsOn;
    const auto =
      autoDependsOn.length || (prev !== undefined && dependsOn.length) ? autoDependsOn : undefined;
    if (planned) {
      planned.frontmatter.dependsOn = dependsOn;
      if (auto) planned.frontmatter.autoDependsOn = auto;
    } else if (
      scene &&
      !(sameIds(dependsOn, scene.frontmatter.dependsOn) && sameIds(autoDependsOn, prev ?? []))
    ) {
      await writeDependencies(wiki, scene, dependsOn, auto);
    }
  }
  return links;
}
