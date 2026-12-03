import type {
  ComputeCrossSceneReferenceLinksOptions,
  CrossSceneReferenceLinksResult,
  ReferenceLinkCandidateScene,
} from "./types.js";
import { scopedReferenceGroups, type ReferenceGroup } from "./reference-groups.js";
export {
  extractReferenceCodes,
  extractReferenceLabels,
  inferReferenceNamespace,
  normalizeReferenceCode,
} from "./reference-groups.js";

export type {
  ComputeCrossSceneReferenceLinksOptions,
  CrossSceneReferenceLinksResult,
  ExpandRelationsOption,
  ReferenceLinkCandidateScene,
  ReferenceNamespaceMeta,
  ReferenceScopeMode,
} from "./types.js";
export { discoverScenesWithRelations } from "./discover.js";

function canReach(edges: Map<string, Set<string>>, from: string, target: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === target) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of edges.get(id) ?? []) stack.push(next);
  }
  return false;
}

export function linkableGroups(
  scenes: Iterable<ReferenceLinkCandidateScene>,
  options: ComputeCrossSceneReferenceLinksOptions = {},
) {
  const { groups, bridgeDegree, ambiguousCodes } = scopedReferenceGroups(
    scenes,
    options.scopeMode ?? "auto",
    { excludeDocBoilerplate: true },
  );
  const max = options.maxGroupSize ?? 8;
  const skipped = new Map<string, number>();
  const linkable: ReferenceGroup[] = [];
  for (const group of groups) {
    if (group.members.length <= max) linkable.push(group);
    else {
      skipped.set(group.code, Math.max(skipped.get(group.code) ?? 0, group.members.length));
      const bridges = group.members.filter((m) => bridgeDegree.get(m.id)! >= 2);
      if (bridges.length >= 2 && bridges.length <= max)
        linkable.push({ ...group, members: bridges });
    }
  }
  return {
    groups: linkable,
    ambiguousCodes,
    skippedHubCodes: [...skipped].map(([code, sceneCount]) => ({ code, sceneCount })),
  };
}

export function undirectedKey(a: string, b: string) {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

export function referencePairs(groups: readonly ReferenceGroup[], crossDocumentOnly = true) {
  const pairs = new Map<string, string[]>();
  for (const { code, members } of groups) {
    for (const [i, a] of members.entries())
      for (const b of members.slice(i + 1)) {
        if (crossDocumentOnly && a.docKey === b.docKey) continue;
        const key = undirectedKey(a.id, b.id);
        const codes = pairs.get(key) ?? [];
        if (!codes.includes(code)) codes.push(code);
        pairs.set(key, codes);
      }
  }
  return pairs;
}

export function computeCrossSceneReferenceLinks(
  scenes: Iterable<ReferenceLinkCandidateScene>,
  options: ComputeCrossSceneReferenceLinksOptions = {},
): CrossSceneReferenceLinksResult {
  const candidates = [...scenes];
  const data = linkableGroups(candidates, options);
  return connectReferenceGroups(candidates, data, options);
}

export function connectReferenceGroups(
  scenes: ReferenceLinkCandidateScene[],
  data: ReturnType<typeof linkableGroups>,
  options: ComputeCrossSceneReferenceLinksOptions,
) {
  const { crossDocumentOnly = true, mutableSceneIds } = options;
  const edges = new Map(scenes.map((s) => [s.id, new Set(s.existingDependsOn)]));
  const dependsOnByScene = new Map<string, string[]>();
  let edgeCount = 0;
  function connect(from: ReferenceGroup["members"][number], to: ReferenceGroup["members"][number]) {
    if (crossDocumentOnly && from.docKey === to.docKey) return;
    if (edges.get(from.id)!.has(to.id) || canReach(edges, to.id, from.id)) return;
    edges.get(from.id)!.add(to.id);
    const links = dependsOnByScene.get(from.id) ?? [];
    links.push(to.id);
    dependsOnByScene.set(from.id, links);
    edgeCount++;
  }
  for (const { members: group } of data.groups) {
    if (!mutableSceneIds) {
      for (const other of group.slice(1)) connect(group[0]!, other);
    } else {
      for (const from of group) {
        if (!mutableSceneIds.has(from.id)) continue;
        for (const to of group) {
          if (!mutableSceneIds.has(to.id) || from.id < to.id) connect(from, to);
        }
      }
    }
  }
  for (const links of dependsOnByScene.values()) links.sort();
  return {
    dependsOnByScene,
    edgeCount,
    ambiguousCodes: data.ambiguousCodes,
    skippedHubCodes: data.skippedHubCodes,
  };
}
