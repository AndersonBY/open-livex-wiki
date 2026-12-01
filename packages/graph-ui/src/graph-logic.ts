import {
  GraphDataSchema,
  type GraphData,
  type GraphEdge,
  type GraphNode,
  type GraphNodeType,
} from "@open-livex-wiki/core/browser";

export type LayoutMode = "organic" | "hierarchy";
export type NodeTypeFilter = "all" | GraphNodeType;
export type FreshnessStatus = "fresh" | "stale" | "unverified";
export type HealthFilter = "all" | "stale" | "fresh" | "unverified" | "pending" | "low_confidence";

export type GraphNodeWithFreshness = GraphNode & {
  freshnessStatus?: FreshnessStatus;
};

export interface NodeFreshnessBadgeMeta {
  status: FreshnessStatus;
  label: string;
  description: string;
}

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

export interface HierarchyLayoutOptions {
  domainCardWidth?: number;
  domainCardHeight?: number;
  sceneCardWidth?: number;
  sceneCardHeight?: number;
  infraCardWidth?: number;
  infraCardHeight?: number;
  cellGapX?: number;
  cellGapY?: number;
  columnPaddingX?: number;
  columnGap?: number;
  routingChannelHeight?: number;
  infrastructureDomains?: string[];
}

export interface HierarchyNodeBox {
  id: string;
  type: GraphNodeType;
  domainId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  columnIndex: number;
  tier: "domain" | "scene" | "infrastructure";
  paletteIndex: number;
}

export interface HierarchyColumnBox {
  domainId: string;
  title: string;
  isInfrastructureDomain: boolean;
  columnIndex: number;
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
  paletteIndex: number;
  sceneCount: number;
  infrastructureCount: number;
}

export interface HierarchyTierLabel {
  id: "01" | "02" | "03";
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HierarchyLayoutResult {
  positions: Record<string, { x: number; y: number }>;
  nodeBoxes: Record<string, HierarchyNodeBox>;
  columns: HierarchyColumnBox[];
  tiers: HierarchyTierLabel[];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
}

export interface DomainPalette {
  bg: string;
  border: string;
  text: string;
}

export const DOMAIN_CARD_PALETTES: readonly DomainPalette[] = [
  { bg: "#fff7ed", border: "#fdba74", text: "#7c2d12" }, // warm peach (infra / primary)
  { bg: "#f5f3ff", border: "#c4b5fd", text: "#3b0764" }, // soft lavender
  { bg: "#ecfeff", border: "#67e8f9", text: "#164e63" }, // crisp cyan/sky
  { bg: "#fefce8", border: "#fde047", text: "#713f12" }, // warm butter
  { bg: "#f0fdf4", border: "#86efac", text: "#14532d" }, // sage mint
  { bg: "#eff6ff", border: "#93c5fd", text: "#1e3a8a" }, // soft blue
  { bg: "#fdf2f8", border: "#f9a8d4", text: "#831843" }, // soft rose
  { bg: "#f8fafc", border: "#cbd5e1", text: "#1e293b" }, // cool slate
];

const VALID_FRESHNESS_VALUES = new Set<string>(["fresh", "stale", "unverified"]);

/**
 * Parses and validates a `livex-graph/v1` payload while preserving optional `freshnessStatus`
 * metadata across schema versions.
 */
export function parseGraphDataPayload(
  raw: unknown,
): { success: true; data: GraphData } | { success: false; message: string } {
  const parsed = GraphDataSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      message: parsed.error.issues[0]?.message ?? "schema mismatch",
    };
  }

  const rawNodes =
    typeof raw === "object" && raw !== null && Array.isArray((raw as { nodes?: unknown }).nodes)
      ? ((raw as { nodes: unknown[] }).nodes ?? [])
      : [];

  const nodesWithFreshness: GraphNode[] = [];
  for (let i = 0; i < parsed.data.nodes.length; i += 1) {
    const validNode = parsed.data.nodes[i]!;
    const rawNode = rawNodes[i];
    if (
      typeof rawNode === "object" &&
      rawNode !== null &&
      "freshnessStatus" in rawNode &&
      (rawNode as { freshnessStatus?: unknown }).freshnessStatus !== undefined
    ) {
      const candidate = (rawNode as { freshnessStatus?: unknown }).freshnessStatus;
      if (typeof candidate !== "string" || !VALID_FRESHNESS_VALUES.has(candidate)) {
        return {
          success: false,
          message: `Invalid freshnessStatus "${String(candidate)}" on node "${validNode.id}"`,
        };
      }
      nodesWithFreshness.push({
        ...validNode,
        freshnessStatus: candidate as FreshnessStatus,
      } as GraphNode);
    } else {
      nodesWithFreshness.push(validNode);
    }
  }

  return {
    success: true,
    data: {
      ...parsed.data,
      nodes: nodesWithFreshness,
    },
  };
}

/**
 * Returns true if the node is marked stale either via `stale: true` or `freshnessStatus: "stale"`.
 */
export function isNodeStale(node: GraphNodeWithFreshness): boolean {
  return node.stale === true || node.freshnessStatus === "stale";
}

/**
 * Resolves explicit, honest freshness badge semantics (`stale` vs `fresh` vs `unverified`) so
 * static snapshots built without `--repos-dir` never falsely claim live source verification.
 */
export function resolveNodeFreshness(node: GraphNodeWithFreshness): NodeFreshnessBadgeMeta {
  if (isNodeStale(node)) {
    return {
      status: "stale",
      label: "待更新 · Stale",
      description: node.staleReason ?? "关联代码仓 HEAD 已领先当前锚定 Commit，建议执行增量更新。",
    };
  }
  if (node.freshnessStatus === "fresh") {
    return {
      status: "fresh",
      label: "已回源核验 · Fresh",
      description: "已与本地代码仓当前 HEAD 比对，锚定路径与符号未发生滞后变更。",
    };
  }
  return {
    status: "unverified",
    label: "静态快照 · 未连仓核验",
    description: "当前图谱未提供 --repos-dir 实时比对源码仓，仅展示知识库静态锚定快照。",
  };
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
 * Builds the relative API endpoint URL used by `olw graph serve --no-markdown` to lazily fetch a
 * node's full Markdown body on demand.
 */
export function buildNodeMarkdownEndpoint(nodeId: string): string {
  return `./api/nodes/${encodeURIComponent(nodeId)}/markdown`;
}

export type LazyMarkdownResult =
  | { status: "loaded"; markdown: string }
  | { status: "unavailable" }
  | { status: "aborted" };

/**
 * Lazily fetches a node's Markdown body from `./api/nodes/<encodedId>/markdown` with in-memory
 * caching and graceful static-hosting fallback when built with `--no-markdown`.
 */
export async function fetchNodeMarkdownLazy(
  nodeId: string,
  options: {
    cache?: Map<string, string>;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<LazyMarkdownResult> {
  const cached = options.cache?.get(nodeId);
  if (cached !== undefined) {
    return { status: "loaded", markdown: cached };
  }

  const fetchFn = options.fetchImpl ?? (typeof fetch !== "undefined" ? fetch : undefined);
  if (!fetchFn) {
    return { status: "unavailable" };
  }

  try {
    const res = await fetchFn(buildNodeMarkdownEndpoint(nodeId), {
      cache: "no-store",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (options.signal?.aborted) {
      return { status: "aborted" };
    }
    if (!res.ok) {
      return { status: "unavailable" };
    }
    const payload: unknown = await res.json();
    if (
      typeof payload === "object" &&
      payload !== null &&
      typeof (payload as { markdown?: unknown }).markdown === "string"
    ) {
      const markdown = (payload as { markdown: string }).markdown;
      options.cache?.set(nodeId, markdown);
      return { status: "loaded", markdown };
    }
    return { status: "unavailable" };
  } catch {
    if (options.signal?.aborted) {
      return { status: "aborted" };
    }
    return { status: "unavailable" };
  }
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

function getSceneSubCols(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 4) return 2;
  if (count <= 18) return 3;
  return 4;
}

function getInfraSubCols(count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 4) return 2;
  if (count <= 12) return 3;
  if (count <= 24) return 4;
  return 5;
}

function computeCenteredGridPositions(
  count: number,
  subCols: number,
  columnCenterX: number,
  startTopY: number,
  cardWidth: number,
  cardHeight: number,
  gapX: number,
  gapY: number,
): Array<{ x: number; y: number }> {
  if (count === 0 || subCols === 0) {
    return [];
  }
  const coords: Array<{ x: number; y: number }> = [];
  const totalRows = Math.ceil(count / subCols);

  for (let row = 0; row < totalRows; row += 1) {
    const rowStartIdx = row * subCols;
    const itemsInRow = Math.min(subCols, count - rowStartIdx);
    const rowWidth = itemsInRow * cardWidth + (itemsInRow - 1) * gapX;
    const rowLeftX = columnCenterX - rowWidth / 2;
    const centerY = startTopY + cardHeight / 2 + row * (cardHeight + gapY);

    for (let col = 0; col < itemsInRow; col += 1) {
      const centerX = rowLeftX + cardWidth / 2 + col * (cardWidth + gapX);
      coords.push({ x: centerX, y: centerY });
    }
  }

  return coords;
}

/**
 * Computes deterministic, collision-free coordinates for Mode B (`依赖层次` / Dependency Hierarchy):
 * - Vertical Domain Columns (infrastructure domain columns placed leftmost like `基建域`, followed
 *   by business domain columns sorted by size).
 * - 3 Horizontal Swimlane Tiers:
 *   - `01 领域` (top band): Domain header rectangular cards centered atop each column.
 *   - `02 场景` (middle band): Multi-column sub-grids of scene cards inside owning domain columns.
 *   - `03 知识` (bottom band): Multi-column sub-grids of shared knowledge cards at the bottom.
 */
export function computeHierarchyLayout(
  nodes: readonly GraphNode[],
  options: HierarchyLayoutOptions = {},
): HierarchyLayoutResult {
  const domainCardWidth = options.domainCardWidth ?? 128;
  const domainCardHeight = options.domainCardHeight ?? 36;
  const sceneCardWidth = options.sceneCardWidth ?? 124;
  const sceneCardHeight = options.sceneCardHeight ?? 32;
  const infraCardWidth = options.infraCardWidth ?? 120;
  const infraCardHeight = options.infraCardHeight ?? 30;
  const cellGapX = options.cellGapX ?? 12;
  const cellGapY = options.cellGapY ?? 12;
  const columnPaddingX = options.columnPaddingX ?? 22;
  const columnGap = options.columnGap ?? 26;
  const routingChannelHeight = options.routingChannelHeight ?? 76;
  const infraDomainHints = new Set(options.infrastructureDomains ?? ["business-infrastructure"]);

  if (nodes.length === 0) {
    return {
      positions: {},
      nodeBoxes: {},
      columns: [],
      tiers: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
    };
  }

  interface DomainBucket {
    domainId: string;
    domainNode?: GraphNode;
    scenes: GraphNode[];
    infras: GraphNode[];
  }

  const buckets = new Map<string, DomainBucket>();
  const ensureBucket = (domainId: string): DomainBucket => {
    let bucket = buckets.get(domainId);
    if (!bucket) {
      bucket = { domainId, scenes: [], infras: [] };
      buckets.set(domainId, bucket);
    }
    return bucket;
  };

  for (const node of nodes) {
    const bucket = ensureBucket(node.domainId);
    if (node.type === "domain") {
      bucket.domainNode = node;
    } else if (node.type === "scene") {
      bucket.scenes.push(node);
    } else {
      bucket.infras.push(node);
    }
  }

  for (const bucket of buckets.values()) {
    bucket.scenes.sort((a, b) => a.id.localeCompare(b.id));
    bucket.infras.sort((a, b) => a.id.localeCompare(b.id));
  }

  const isInfraBucket = (bucket: DomainBucket): boolean => {
    if (infraDomainHints.has(bucket.domainId)) {
      return true;
    }
    if (bucket.infras.length > 0 && bucket.scenes.length === 0) {
      return true;
    }
    return bucket.infras.length > bucket.scenes.length;
  };

  const orderedBuckets = Array.from(buckets.values()).sort((a, b) => {
    const aInfra = isInfraBucket(a);
    const bInfra = isInfraBucket(b);
    if (aInfra !== bInfra) {
      return aInfra ? -1 : 1;
    }
    if (aInfra) {
      const diff = b.infras.length - a.infras.length;
      return diff !== 0 ? diff : a.domainId.localeCompare(b.domainId);
    }
    const aTotal = a.scenes.length + a.infras.length;
    const bTotal = b.scenes.length + b.infras.length;
    if (bTotal !== aTotal) {
      return bTotal - aTotal;
    }
    return a.domainId.localeCompare(b.domainId);
  });

  const colMetrics = orderedBuckets.map((bucket) => {
    const sceneCols = getSceneSubCols(bucket.scenes.length);
    const infraCols = getInfraSubCols(bucket.infras.length);
    const sceneRows = sceneCols > 0 ? Math.ceil(bucket.scenes.length / sceneCols) : 0;
    const infraRows = infraCols > 0 ? Math.ceil(bucket.infras.length / infraCols) : 0;

    const sceneGridW = sceneCols > 0 ? sceneCols * sceneCardWidth + (sceneCols - 1) * cellGapX : 0;
    const infraGridW = infraCols > 0 ? infraCols * infraCardWidth + (infraCols - 1) * cellGapX : 0;
    const innerWidth = Math.max(domainCardWidth, sceneGridW, infraGridW);
    const columnWidth = innerWidth + columnPaddingX * 2;

    return {
      bucket,
      isInfra: isInfraBucket(bucket),
      sceneCols,
      infraCols,
      sceneRows,
      infraRows,
      columnWidth,
    };
  });

  const maxSceneRows = Math.max(0, ...colMetrics.map((m) => m.sceneRows));
  const maxInfraRows = Math.max(0, ...colMetrics.map((m) => m.infraRows));
  const effectiveSceneRows = Math.max(2, maxSceneRows);

  const columnTopY = 0;
  const topInnerPadding = 24;
  const domainCenterY = columnTopY + topInnerPadding + domainCardHeight / 2;
  const sceneStartTopY = columnTopY + topInnerPadding + domainCardHeight + 26;
  const sceneBandBottomY =
    sceneStartTopY + effectiveSceneRows * sceneCardHeight + (effectiveSceneRows - 1) * cellGapY;
  const infraStartTopY = sceneBandBottomY + routingChannelHeight;
  const infraBandBottomY =
    maxInfraRows > 0
      ? infraStartTopY + maxInfraRows * infraCardHeight + (maxInfraRows - 1) * cellGapY
      : infraStartTopY + infraCardHeight;
  const columnBottomY = (maxInfraRows > 0 ? infraBandBottomY : sceneBandBottomY) + 28;
  const columnHeight = columnBottomY - columnTopY;

  const firstColumnLeftX = 116;
  const positions: Record<string, { x: number; y: number }> = {};
  const nodeBoxes: Record<string, HierarchyNodeBox> = {};
  const columns: HierarchyColumnBox[] = [];

  let cursorLeftX = firstColumnLeftX;

  colMetrics.forEach((metric, columnIndex) => {
    const { bucket, isInfra, sceneCols, infraCols, columnWidth } = metric;
    const paletteIndex = isInfra
      ? 0
      : ((columnIndex - 1 + DOMAIN_CARD_PALETTES.length) % (DOMAIN_CARD_PALETTES.length - 1)) + 1;
    const columnCenterX = cursorLeftX + columnWidth / 2;

    columns.push({
      domainId: bucket.domainId,
      title: bucket.domainNode?.title ?? bucket.domainId,
      isInfrastructureDomain: isInfra,
      columnIndex,
      x: columnCenterX,
      y: columnTopY + columnHeight / 2,
      left: cursorLeftX,
      top: columnTopY,
      width: columnWidth,
      height: columnHeight,
      paletteIndex,
      sceneCount: bucket.scenes.length,
      infrastructureCount: bucket.infras.length,
    });

    if (bucket.domainNode) {
      const dNode = bucket.domainNode;
      positions[dNode.id] = { x: columnCenterX, y: domainCenterY };
      nodeBoxes[dNode.id] = {
        id: dNode.id,
        type: dNode.type,
        domainId: dNode.domainId,
        x: columnCenterX,
        y: domainCenterY,
        width: domainCardWidth,
        height: domainCardHeight,
        left: columnCenterX - domainCardWidth / 2,
        top: domainCenterY - domainCardHeight / 2,
        right: columnCenterX + domainCardWidth / 2,
        bottom: domainCenterY + domainCardHeight / 2,
        columnIndex,
        tier: "domain",
        paletteIndex,
      };
    }

    const sceneCoords = computeCenteredGridPositions(
      bucket.scenes.length,
      sceneCols,
      columnCenterX,
      sceneStartTopY,
      sceneCardWidth,
      sceneCardHeight,
      cellGapX,
      cellGapY,
    );

    bucket.scenes.forEach((sNode, idx) => {
      const pt = sceneCoords[idx]!;
      positions[sNode.id] = pt;
      nodeBoxes[sNode.id] = {
        id: sNode.id,
        type: sNode.type,
        domainId: sNode.domainId,
        x: pt.x,
        y: pt.y,
        width: sceneCardWidth,
        height: sceneCardHeight,
        left: pt.x - sceneCardWidth / 2,
        top: pt.y - sceneCardHeight / 2,
        right: pt.x + sceneCardWidth / 2,
        bottom: pt.y + sceneCardHeight / 2,
        columnIndex,
        tier: "scene",
        paletteIndex,
      };
    });

    const infraCoords = computeCenteredGridPositions(
      bucket.infras.length,
      infraCols,
      columnCenterX,
      infraStartTopY,
      infraCardWidth,
      infraCardHeight,
      cellGapX,
      cellGapY,
    );

    bucket.infras.forEach((kNode, idx) => {
      const pt = infraCoords[idx]!;
      positions[kNode.id] = pt;
      nodeBoxes[kNode.id] = {
        id: kNode.id,
        type: kNode.type,
        domainId: kNode.domainId,
        x: pt.x,
        y: pt.y,
        width: infraCardWidth,
        height: infraCardHeight,
        left: pt.x - infraCardWidth / 2,
        top: pt.y - infraCardHeight / 2,
        right: pt.x + infraCardWidth / 2,
        bottom: pt.y + infraCardHeight / 2,
        columnIndex,
        tier: "infrastructure",
        paletteIndex,
      };
    });

    cursorLeftX += columnWidth + columnGap;
  });

  const tierWidth = 76;
  const tierHeight = 28;
  const tierCenterX = 46;
  const sceneLabelY = sceneStartTopY + Math.min(sceneBandBottomY - sceneStartTopY, 180) / 2;
  const infraLabelY = infraStartTopY + Math.min(infraBandBottomY - infraStartTopY, 180) / 2;

  const tiers: HierarchyTierLabel[] = [
    {
      id: "01",
      label: "01 领域",
      x: tierCenterX,
      y: domainCenterY,
      width: tierWidth,
      height: tierHeight,
    },
    {
      id: "02",
      label: "02 场景",
      x: tierCenterX,
      y: sceneLabelY,
      width: tierWidth,
      height: tierHeight,
    },
    ...(maxInfraRows > 0
      ? [
          {
            id: "03" as const,
            label: "03 知识",
            x: tierCenterX,
            y: infraLabelY,
            width: tierWidth,
            height: tierHeight,
          },
        ]
      : []),
  ];

  const minX = 0;
  const minY = columnTopY;
  const maxX = Math.max(firstColumnLeftX, cursorLeftX - columnGap);
  const maxY = columnBottomY;

  return {
    positions,
    nodeBoxes,
    columns,
    tiers,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    },
  };
}

/**
 * Computes deterministic radial initial coordinates for Mode A (`有机布局` / Organic Layout) so
 * Cytoscape's force-directed solver converges cleanly with shared knowledge near the core and
 * business domains + scenes radiating around it without tangled overlap.
 */
export function computeOrganicSeedPositions(
  nodes: readonly GraphNode[],
): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  if (nodes.length === 0) {
    return positions;
  }

  const infras = nodes
    .filter((n) => n.type === "infrastructure")
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));

  const domainIds = Array.from(new Set(nodes.map((n) => n.domainId))).sort((a, b) =>
    a.localeCompare(b),
  );

  // Place shared infrastructure nodes in a gentle inner spiral near (0, 0)
  infras.forEach((node, idx) => {
    const angle = idx * 2.399963; // golden angle
    const radius = 55 + Math.sqrt(idx + 1) * 48;
    positions[node.id] = {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
    };
  });

  // Place domains around an outer ring and fan each domain's scenes around its hub
  const domainRingRadius = Math.max(260, 140 + Math.sqrt(nodes.length) * 45);
  domainIds.forEach((domainId, dIdx) => {
    const baseAngle = (2 * Math.PI * dIdx) / Math.max(1, domainIds.length) - Math.PI / 2;
    const hubX = Math.cos(baseAngle) * domainRingRadius;
    const hubY = Math.sin(baseAngle) * domainRingRadius;

    const domainNode = nodes.find((n) => n.type === "domain" && n.domainId === domainId);
    if (domainNode) {
      positions[domainNode.id] = { x: hubX, y: hubY };
    }

    const domainScenes = nodes
      .filter((n) => n.type === "scene" && n.domainId === domainId)
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));

    domainScenes.forEach((scene, sIdx) => {
      const localAngle =
        baseAngle + (sIdx - (domainScenes.length - 1) / 2) * 0.42 + (sIdx % 2 === 0 ? -0.08 : 0.08);
      const localRadius = 110 + Math.floor(sIdx / 4) * 72;
      positions[scene.id] = {
        x: hubX + Math.cos(localAngle) * localRadius,
        y: hubY + Math.sin(localAngle) * localRadius,
      };
    });
  });

  return positions;
}
