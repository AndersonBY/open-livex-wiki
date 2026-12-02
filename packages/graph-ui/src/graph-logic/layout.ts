import type { GraphNode, GraphNodeType } from "@open-livex-wiki/core/browser";

export type LayoutMode = "organic" | "hierarchy";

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
