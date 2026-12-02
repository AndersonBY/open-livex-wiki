import type { GraphData, GraphEdge, GraphNode, GraphNodeType } from "@open-livex-wiki/core/browser";
import { type GraphNodeWithFreshness, isNodeStale } from "./graph-data.js";

export type NodeTypeFilter = "all" | GraphNodeType;

export type HealthFilter = "all" | "stale" | "fresh" | "unverified" | "pending" | "low_confidence";

export interface GraphFilterCriteria {
  domainId?: string;
  nodeType?: NodeTypeFilter;
  health?: HealthFilter;
  query?: string;
  showBelongsTo?: boolean;
}

export interface FilteredGraphResult {
  nodes: GraphNode[];
  edges: GraphEdge[];
  matchedNodeIds: Set<string>;
  visibleNodeIds: Set<string>;
}

/**
 * Formats the node count status indicator (`显示 X / Y 节点` when filtered, `Y 节点` when unfiltered).
 */
export function formatNodeCountIndicator(
  visibleDataNodeCount: number,
  totalDataNodeCount: number,
): string {
  if (visibleDataNodeCount < totalDataNodeCount) {
    return `显示 ${visibleDataNodeCount} / ${totalDataNodeCount} 节点`;
  }
  return `${totalDataNodeCount} 节点`;
}

/**
 * Checks whether a single GraphNode matches a free-text search query across title, ID, domainId,
 * sceneId, aliases, and summary.
 */
export function matchesSearchQuery(node: GraphNode, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    return true;
  }
  if (node.id.toLowerCase().includes(q)) {
    return true;
  }
  if (node.title.toLowerCase().includes(q)) {
    return true;
  }
  if (node.domainId.toLowerCase().includes(q)) {
    return true;
  }
  if (node.sceneId?.toLowerCase().includes(q)) {
    return true;
  }
  if (node.aliases.some((alias) => alias.toLowerCase().includes(q))) {
    return true;
  }
  if (node.summary.toLowerCase().includes(q)) {
    return true;
  }
  return false;
}

/**
 * Searches and ranks graph nodes for instant typeahead / command-K lookup.
 */
export function searchGraphNodes(data: GraphData, rawQuery: string, limit = 12): GraphNode[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    return [];
  }

  const scored: Array<{ node: GraphNode; score: number }> = [];
  for (const node of data.nodes) {
    let score = 0;
    const idLower = node.id.toLowerCase();
    const titleLower = node.title.toLowerCase();
    const sceneLower = node.sceneId?.toLowerCase() ?? "";
    const aliasesLower = node.aliases.map((a) => a.toLowerCase());

    if (idLower === q || titleLower === q || sceneLower === q || aliasesLower.includes(q)) {
      score = 100;
    } else if (
      titleLower.startsWith(q) ||
      idLower.startsWith(q) ||
      sceneLower.startsWith(q) ||
      aliasesLower.some((a) => a.startsWith(q))
    ) {
      score = 80;
    } else if (titleLower.includes(q) || aliasesLower.some((a) => a.includes(q))) {
      score = 65;
    } else if (idLower.includes(q) || node.domainId.toLowerCase().includes(q)) {
      score = 50;
    } else if (node.summary.toLowerCase().includes(q)) {
      score = 30;
    }

    if (score > 0) {
      const typeBoost = node.type === "domain" ? 3 : node.type === "scene" ? 2 : 1;
      scored.push({ node, score: score + typeBoost });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  return scored.slice(0, limit).map((item) => item.node);
}

export function matchesHealthFilter(node: GraphNode, health: HealthFilter): boolean {
  const nodeWithFreshness = node as GraphNodeWithFreshness;
  switch (health) {
    case "all":
      return true;
    case "stale":
      return isNodeStale(nodeWithFreshness);
    case "fresh":
      return !isNodeStale(nodeWithFreshness) && nodeWithFreshness.freshnessStatus === "fresh";
    case "unverified": {
      if (isNodeStale(nodeWithFreshness)) {
        return false;
      }
      if (nodeWithFreshness.freshnessStatus === "unverified") {
        return true;
      }
      if (nodeWithFreshness.freshnessStatus === "fresh") {
        return false;
      }
      return node.type !== "domain";
    }
    case "pending":
      return Boolean(node.hasPendingConfirmations);
    case "low_confidence":
      return node.confidence !== undefined && node.confidence < 0.9;
  }
}

/**
 * Filters graph nodes and edges deterministically according to domain, type, health, search query,
 * and `belongs_to` edge visibility.
 */
export function filterGraphElements(
  data: GraphData,
  criteria: GraphFilterCriteria = {},
): FilteredGraphResult {
  const domainFilter = criteria.domainId?.trim() ?? "all";
  const nodeType = criteria.nodeType ?? "all";
  const health = criteria.health ?? "all";
  const query = criteria.query?.trim() ?? "";
  const showBelongsTo = criteria.showBelongsTo ?? true;

  const matchedNodeIds = new Set<string>();
  const visibleNodeIds = new Set<string>();
  const nodes: GraphNode[] = [];

  for (const node of data.nodes) {
    const queryMatched = query.length > 0 ? matchesSearchQuery(node, query) : false;
    if (queryMatched) {
      matchedNodeIds.add(node.id);
    }

    if (domainFilter && domainFilter !== "all" && node.domainId !== domainFilter) {
      continue;
    }
    if (nodeType !== "all" && node.type !== nodeType) {
      continue;
    }
    if (!matchesHealthFilter(node, health)) {
      continue;
    }
    if (query.length > 0 && !queryMatched) {
      continue;
    }

    visibleNodeIds.add(node.id);
    nodes.push(node);
  }

  const edges = data.edges.filter((edge) => {
    if (!showBelongsTo && edge.type === "belongs_to") {
      return false;
    }
    return visibleNodeIds.has(edge.source) && visibleNodeIds.has(edge.target);
  });

  return {
    nodes,
    edges,
    matchedNodeIds,
    visibleNodeIds,
  };
}

/**
 * Computes the 1-hop neighborhood (`belongs_to` + upstream `dependsOn` + downstream `dependents`)
 * around a focused node for interactive highlighting.
 */
export function computeNeighborhood(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  focusNodeId: string,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const validIds = new Set(nodes.map((n) => n.id));
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();

  if (!validIds.has(focusNodeId)) {
    return { nodeIds, edgeIds };
  }

  nodeIds.add(focusNodeId);
  for (const edge of edges) {
    if (edge.source === focusNodeId && validIds.has(edge.target)) {
      nodeIds.add(edge.target);
      edgeIds.add(edge.id);
    } else if (edge.target === focusNodeId && validIds.has(edge.source)) {
      nodeIds.add(edge.source);
      edgeIds.add(edge.id);
    }
  }

  return { nodeIds, edgeIds };
}
