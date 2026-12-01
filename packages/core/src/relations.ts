import type {
  GetRelationsOptions,
  LoadedWiki,
  RelationEdge,
  RelationsNodeSummary,
  RelationsResult,
  SceneDoc,
} from "./types.js";
import { toPosixPath } from "./utils.js";

function toNodeSummary(scene: SceneDoc): RelationsNodeSummary {
  return {
    id: scene.id,
    domainId: scene.domainId,
    sceneId: scene.sceneId,
    kind: scene.kind,
    title: scene.frontmatter.title,
    summary: scene.frontmatter.summary,
    ...(scene.frontmatter.confidence !== undefined
      ? { confidence: scene.frontmatter.confidence }
      : {}),
    relativePath: scene.relativePath,
  };
}

function canonicalCycleRotationKey(ring: string[]): string {
  if (ring.length === 0) {
    return "";
  }
  let minIdx = 0;
  for (let i = 1; i < ring.length; i++) {
    if (ring[i]!.localeCompare(ring[minIdx]!) < 0) {
      minIdx = i;
    }
  }
  return [...ring.slice(minIdx), ...ring.slice(0, minIdx)].join(" -> ");
}

function detectSubgraphCyclesThreeColor(
  edges: RelationEdge[],
  rootTarget: string,
  cyclesSet: Set<string>,
): void {
  const adjacency = new Map<string, string[]>();
  const allNodes = new Set<string>();

  for (const edge of edges) {
    if (edge.missingTarget) {
      continue;
    }
    allNodes.add(edge.from);
    allNodes.add(edge.to);
    const list = adjacency.get(edge.from);
    if (list) {
      if (!list.includes(edge.to)) {
        list.push(edge.to);
      }
    } else {
      adjacency.set(edge.from, [edge.to]);
    }
  }

  for (const neighbors of adjacency.values()) {
    neighbors.sort((a, b) => a.localeCompare(b));
  }

  const seenCanonicalKeys = new Set<string>();
  for (const existing of cyclesSet) {
    const parts = existing.split(" -> ").filter(Boolean);
    if (parts.length >= 2 && parts[0] === parts[parts.length - 1]) {
      seenCanonicalKeys.add(canonicalCycleRotationKey(parts.slice(0, -1)));
    }
  }

  // 0 = unvisited, 1 = visiting (on stack), 2 = done
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  function dfs(nodeId: string): void {
    color.set(nodeId, 1);
    stack.push(nodeId);

    const neighbors = adjacency.get(nodeId) ?? [];
    for (const nextId of neighbors) {
      const nextColor = color.get(nextId) ?? 0;
      if (nextColor === 1) {
        const idx = stack.indexOf(nextId);
        if (idx !== -1) {
          const ring = stack.slice(idx);
          const key = canonicalCycleRotationKey(ring);
          if (key && !seenCanonicalKeys.has(key)) {
            seenCanonicalKeys.add(key);
            cyclesSet.add([...ring, nextId].join(" -> "));
          }
        }
      } else if (nextColor === 0) {
        dfs(nextId);
      }
    }

    stack.pop();
    color.set(nodeId, 2);
  }

  const orderedNodes = [
    ...(allNodes.has(rootTarget) ? [rootTarget] : []),
    ...Array.from(allNodes)
      .filter((id) => id !== rootTarget)
      .sort((a, b) => a.localeCompare(b)),
  ];

  for (const nodeId of orderedNodes) {
    if ((color.get(nodeId) ?? 0) === 0) {
      dfs(nodeId);
    }
  }
}

/**
 * Traverses direct and transitive scene dependencies (`dependsOn`) and/or reverse dependents,
 * enforcing a strict depth limit and `visited` cycle guard.
 */
export function getRelations(
  wiki: LoadedWiki,
  sceneRef: string,
  options: GetRelationsOptions = {},
): RelationsResult {
  const normalizedTarget = toPosixPath(sceneRef.trim()).replace(/^\/+|\/+$/g, "");
  const direction = options.direction ?? "both";
  const maxDepth = options.depth !== undefined ? Math.max(0, Math.floor(options.depth)) : 1;
  const rootScene = wiki.scenes.get(normalizedTarget);

  const initialVisited = Array.from(options.visited ?? [], (id) =>
    toPosixPath(id.trim()).replace(/^\/+|\/+$/g, ""),
  ).filter(Boolean);

  const visitedSet = new Set<string>(initialVisited);
  visitedSet.add(normalizedTarget);

  if (!rootScene) {
    return {
      target: normalizedTarget,
      exists: false,
      direction,
      maxDepth,
      dependencies: [],
      dependents: [],
      edges: [],
      visited: Array.from(visitedSet),
      cycles: [],
      danglingTargets: [],
    };
  }

  const reverseMap = wiki.reverseDependencies;

  const edges: RelationEdge[] = [];
  const dependenciesMap = new Map<string, RelationsNodeSummary>();
  const dependentsMap = new Map<string, RelationsNodeSummary>();
  const cyclesSet = new Set<string>();
  const danglingSet = new Set<string>();

  if ((direction === "both" || direction === "deps") && maxDepth > 0) {
    const visitedDeps = new Set<string>(initialVisited);
    visitedDeps.add(normalizedTarget);

    const queue: Array<{ current: string; depth: number; path: string[] }> = [
      { current: normalizedTarget, depth: 0, path: [normalizedTarget] },
    ];

    while (queue.length > 0) {
      const item = queue.shift()!;
      if (item.depth >= maxDepth) {
        continue;
      }

      const currentDoc = wiki.scenes.get(item.current);
      if (!currentDoc) {
        continue;
      }

      const uniqueDeps = Array.from(new Set(currentDoc.frontmatter.dependsOn));
      for (const depId of uniqueDeps) {
        const targetDoc = wiki.scenes.get(depId);
        const missing = !targetDoc;
        if (missing) {
          danglingSet.add(depId);
        }

        edges.push({
          from: item.current,
          to: depId,
          depth: item.depth + 1,
          direction: "deps",
          ...(missing ? { missingTarget: true } : {}),
        });

        const cycleIdx = item.path.indexOf(depId);
        if (cycleIdx !== -1) {
          cyclesSet.add([...item.path.slice(cycleIdx), depId].join(" -> "));
          continue;
        }

        if (targetDoc && !dependenciesMap.has(depId) && depId !== normalizedTarget) {
          dependenciesMap.set(depId, toNodeSummary(targetDoc));
        }

        if (!visitedDeps.has(depId) && targetDoc) {
          visitedDeps.add(depId);
          visitedSet.add(depId);
          queue.push({
            current: depId,
            depth: item.depth + 1,
            path: [...item.path, depId],
          });
        }
      }
    }
  }

  if ((direction === "both" || direction === "dependents") && maxDepth > 0) {
    const visitedRev = new Set<string>(initialVisited);
    visitedRev.add(normalizedTarget);

    const queue: Array<{ current: string; depth: number; path: string[] }> = [
      { current: normalizedTarget, depth: 0, path: [normalizedTarget] },
    ];

    while (queue.length > 0) {
      const item = queue.shift()!;
      if (item.depth >= maxDepth) {
        continue;
      }

      const incoming = reverseMap.get(item.current) ?? [];
      for (const dependentId of incoming) {
        const dependentDoc = wiki.scenes.get(dependentId);
        edges.push({
          from: dependentId,
          to: item.current,
          depth: item.depth + 1,
          direction: "dependents",
        });

        const cycleIdx = item.path.indexOf(dependentId);
        if (cycleIdx !== -1) {
          cyclesSet.add([dependentId, ...item.path.slice(cycleIdx).reverse()].join(" -> "));
          continue;
        }

        if (dependentDoc && !dependentsMap.has(dependentId) && dependentId !== normalizedTarget) {
          dependentsMap.set(dependentId, toNodeSummary(dependentDoc));
        }

        if (!visitedRev.has(dependentId) && dependentDoc) {
          visitedRev.add(dependentId);
          visitedSet.add(dependentId);
          queue.push({
            current: dependentId,
            depth: item.depth + 1,
            path: [...item.path, dependentId],
          });
        }
      }
    }
  }

  detectSubgraphCyclesThreeColor(edges, normalizedTarget, cyclesSet);

  return {
    target: normalizedTarget,
    exists: true,
    direction,
    maxDepth,
    dependencies: Array.from(dependenciesMap.values()),
    dependents: Array.from(dependentsMap.values()),
    edges,
    visited: Array.from(visitedSet),
    cycles: Array.from(cyclesSet),
    danglingTargets: Array.from(danglingSet),
  };
}
