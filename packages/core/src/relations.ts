import type {
  GetRelationsOptions,
  LoadedWiki,
  RelationEdge,
  RelationsNodeSummary,
  RelationsResult,
  SceneDoc,
} from "./types.js";
import { toPosixPath } from "./utils.js";

interface SortedNeighbors {
  owner: string;
  direction: RelationEdge["direction"];
  original: string[];
  entries: { id: string; edgeKey: string }[];
}

// Repeated seed queries share adjacency lists. Check their contents because SDK callers can edit them.
const sortedNeighbors = new WeakMap<string[], SortedNeighbors>();

function neighbors(owner: string, ids: string[] | undefined, direction: RelationEdge["direction"]) {
  if (!ids?.length) return [];
  const cached = sortedNeighbors.get(ids);
  if (
    cached?.owner === owner &&
    cached.direction === direction &&
    cached.original.length === ids.length &&
    ids.every((id, i) => id === cached.original[i])
  ) {
    return cached.entries;
  }
  const entries = [...new Set(ids)].sort().map((id) => ({
    id,
    edgeKey: direction === "deps" ? `${owner}\0${id}` : `${id}\0${owner}`,
  }));
  sortedNeighbors.set(ids, { owner, direction, original: [...ids], entries });
  return entries;
}

function toNodeSummary(scene: SceneDoc): RelationsNodeSummary {
  const node: RelationsNodeSummary = {
    id: scene.id,
    domainId: scene.domainId,
    sceneId: scene.sceneId,
    kind: scene.kind,
    title: scene.frontmatter.title,
    summary: scene.frontmatter.summary,
    relativePath: scene.relativePath,
  };
  if (scene.frontmatter.confidence !== undefined) node.confidence = scene.frontmatter.confidence;
  return node;
}

function canonicalCycleRotationKey(ring: string[]): string {
  if (ring.length === 0) {
    return "";
  }
  let minIdx = 0;
  for (let i = 1; i < ring.length; i++) {
    if (ring[i]! < ring[minIdx]!) {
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
  // A strict ordering of every edge is already a topological ordering.
  if (edges.every((e) => e.from < e.to) || edges.every((e) => e.from > e.to)) return;
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.missingTarget) {
      continue;
    }
    const list = adjacency.get(edge.from);
    if (list) {
      list.push(edge.to);
    } else {
      adjacency.set(edge.from, [edge.to]);
    }
  }

  for (const neighbors of adjacency.values()) {
    neighbors.sort();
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
      } else if (nextColor === 0 && adjacency.has(nextId)) {
        dfs(nextId);
      }
    }

    stack.pop();
    color.set(nodeId, 2);
  }

  if (adjacency.has(rootTarget)) dfs(rootTarget);
  for (const nodeId of [...adjacency.keys()].sort()) {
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

  if ((direction === "both" || direction === "undirected") && maxDepth > 0) {
    const seenDirectedEdges = new Set<string>();
    let frontier = [normalizedTarget];
    for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
      const next = new Set<string>();
      for (const current of frontier) {
        for (const { id: depId, edgeKey } of neighbors(
          current,
          wiki.scenes.get(current)!.frontmatter.dependsOn,
          "deps",
        )) {
          const doc = wiki.scenes.get(depId);
          if (!seenDirectedEdges.has(edgeKey)) {
            seenDirectedEdges.add(edgeKey);
            edges.push({
              from: current,
              to: depId,
              depth,
              direction: "deps",
              ...(!doc ? { missingTarget: true } : {}),
            });
          }
          if (!doc) {
            danglingSet.add(depId);
            continue;
          }
          if (depId !== normalizedTarget && !dependenciesMap.has(depId))
            dependenciesMap.set(depId, toNodeSummary(doc));
          if (!visitedSet.has(depId)) next.add(depId);
        }
        for (const { id: dependentId, edgeKey } of neighbors(
          current,
          reverseMap.get(current),
          "dependents",
        )) {
          if (!seenDirectedEdges.has(edgeKey)) {
            seenDirectedEdges.add(edgeKey);
            edges.push({ from: dependentId, to: current, depth, direction: "dependents" });
          }
          const doc = wiki.scenes.get(dependentId);
          if (!doc) continue;
          if (dependentId !== normalizedTarget && !dependentsMap.has(dependentId))
            dependentsMap.set(dependentId, toNodeSummary(doc));
          if (!visitedSet.has(dependentId)) next.add(dependentId);
        }
      }
      frontier = [...next].sort();
      for (const id of frontier) visitedSet.add(id);
    }
  }

  if (direction === "deps" && maxDepth > 0) {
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

  if (direction === "dependents" && maxDepth > 0) {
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
