import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GraphDataSchema, type GraphEdge, type GraphNode } from "@open-livex-wiki/core/browser";
import cytoscape from "cytoscape";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { NodeDetailDrawer } from "../src/components/NodeDetailDrawer.js";
import {
  buildNodeMarkdownEndpoint,
  computeHierarchyLayout,
  computeNeighborhood,
  computeOrganicSeedPositions,
  createDemoGraphData,
  createPersistentCytoscape,
  fetchNodeMarkdownLazy,
  filterGraphElements,
  formatNodeCountIndicator,
  type GraphNodeWithFreshness,
  getGraphUiDistDir,
  type HierarchyNodeBox,
  matchesSearchQuery,
  ORGANIC_COSE_NUM_ITER,
  parseGraphDataPayload,
  resolveNodeFreshness,
  searchGraphNodes,
  syncCytoscapeHighlights,
  syncCytoscapeVisibility,
} from "../src/index.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));

function boxesOverlap(a: HierarchyNodeBox, b: HierarchyNodeBox): boolean {
  const overlapX = a.left < b.right && a.right > b.left;
  const overlapY = a.top < b.bottom && a.bottom > b.top;
  return overlapX && overlapY;
}

function buildSyntheticLargeGraph(targetNodes = 300): {
  nodes: GraphNode[];
  edges: GraphEdge[];
} {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  const domainCount = 10;
  const infraCount = 40;
  const sceneCount = targetNodes - domainCount - infraCount;

  nodes.push({
    id: "business-infrastructure",
    type: "domain",
    domainId: "business-infrastructure",
    title: "基建域",
    aliases: ["infra"],
    summary: "Shared infrastructure domain",
    maintainers: ["@infra"],
    path: "domains/business-infrastructure/index.md",
    dependsOn: [],
    repositories: [],
  });

  for (let d = 1; d < domainCount; d += 1) {
    const domainId = `biz-domain-${d}`;
    nodes.push({
      id: domainId,
      type: "domain",
      domainId,
      title: `业务域 ${d}`,
      aliases: [`domain-${d}`],
      summary: `Business domain ${d}`,
      maintainers: ["@owner"],
      path: `domains/${domainId}/index.md`,
      dependsOn: [],
      repositories: [],
    });
  }

  const infraIds: string[] = [];
  for (let i = 0; i < infraCount; i += 1) {
    const sceneId = `shared-sdk-${i + 1}`;
    const id = `business-infrastructure/${sceneId}`;
    infraIds.push(id);
    nodes.push({
      id,
      type: "infrastructure",
      domainId: "business-infrastructure",
      sceneId,
      title: `共享组件 ${i + 1}`,
      aliases: [`sdk-${i + 1}`],
      summary: `Shared component ${i + 1}`,
      maintainers: ["@infra"],
      path: `domains/business-infrastructure/${sceneId}/index.md`,
      dependsOn: [],
      repositories: [],
    });
    edges.push({
      id: `belongs_to:business-infrastructure->${id}`,
      source: "business-infrastructure",
      target: id,
      type: "belongs_to",
      crossDomain: false,
    });
  }

  const bizDomainCount = domainCount - 1;
  for (let s = 0; s < sceneCount; s += 1) {
    const domainIdx = (s % bizDomainCount) + 1;
    const domainId = `biz-domain-${domainIdx}`;
    const sceneId = `scene-${s + 1}`;
    const id = `${domainId}/${sceneId}`;
    const depA = infraIds[s % infraIds.length]!;
    const depB = infraIds[(s * 7 + 3) % infraIds.length]!;
    const dependsOn = depA === depB ? [depA] : [depA, depB];

    nodes.push({
      id,
      type: "scene",
      domainId,
      sceneId,
      title: `业务场景 ${s + 1}`,
      aliases: [`alias-${s + 1}`],
      summary: `Scene summary ${s + 1}`,
      maintainers: ["@dev"],
      path: `domains/${domainId}/${sceneId}/index.md`,
      confidence: 0.93,
      dependsOn,
      repositories: [],
    });

    edges.push({
      id: `belongs_to:${domainId}->${id}`,
      source: domainId,
      target: id,
      type: "belongs_to",
      crossDomain: false,
    });
    for (const dep of dependsOn) {
      edges.push({
        id: `depends_on:${id}->${dep}`,
        source: id,
        target: dep,
        type: "depends_on",
        crossDomain: true,
      });
    }
  }

  return { nodes, edges };
}

describe("@open-livex-wiki/graph-ui", () => {
  it("resolves getGraphUiDistDir() to packages/graph-ui/dist", () => {
    const distDir = getGraphUiDistDir();
    expect(path.isAbsolute(distDir)).toBe(true);
    expect(path.basename(distDir)).toBe("dist");
    expect(path.basename(path.dirname(distDir))).toBe("graph-ui");
  });

  it("removes dead layout dependencies (elkjs & cytoscape-dagre) from package.json", () => {
    const pkgJsonPath = path.resolve(testDir, "../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.elkjs).toBeUndefined();
    expect(pkg.dependencies?.["cytoscape-dagre"]).toBeUndefined();
    expect(pkg.devDependencies?.elkjs).toBeUndefined();
    expect(pkg.devDependencies?.["cytoscape-dagre"]).toBeUndefined();
  });

  it("provides a schema-valid synthetic demo GraphData payload", () => {
    const demo = createDemoGraphData();
    const parsed = GraphDataSchema.safeParse(demo);
    expect(parsed.success).toBe(true);
    expect(demo.stats.domainCount).toBe(4);
    expect(demo.stats.infrastructureCount).toBe(4);
    expect(demo.stats.sceneCount).toBe(9);
  });

  describe("computeHierarchyLayout", () => {
    it("places infrastructure domain leftmost, enforces 3-tier Y bands, and guarantees zero overlap", () => {
      const demo = createDemoGraphData();
      const layout = computeHierarchyLayout(demo.nodes);

      // Infrastructure column (`business-infrastructure`) must be leftmost
      expect(layout.columns.length).toBe(4);
      expect(layout.columns[0]?.domainId).toBe("business-infrastructure");
      expect(layout.columns[0]?.isInfrastructureDomain).toBe(true);

      // Business columns sorted by descending scene count: demo-growth (4) -> live-interaction (3) -> creator-incentive (2)
      expect(layout.columns.slice(1).map((c) => c.domainId)).toEqual([
        "demo-growth",
        "live-interaction",
        "creator-incentive",
      ]);

      // Adjacent columns must be strictly disjoint horizontally
      for (let i = 0; i < layout.columns.length - 1; i += 1) {
        const leftCol = layout.columns[i]!;
        const rightCol = layout.columns[i + 1]!;
        expect(leftCol.left + leftCol.width).toBeLessThan(rightCol.left);
      }

      // Swimlane tier badges (`01 领域`, `02 场景`, `03 知识`)
      expect(layout.tiers.map((t) => t.label)).toEqual(["01 领域", "02 场景", "03 知识"]);

      const boxes = Object.values(layout.nodeBoxes);
      expect(boxes.length).toBe(demo.nodes.length);

      const domainBoxes = boxes.filter((b) => b.tier === "domain");
      const sceneBoxes = boxes.filter((b) => b.tier === "scene");
      const infraBoxes = boxes.filter((b) => b.tier === "infrastructure");

      const maxDomainBottom = Math.max(...domainBoxes.map((b) => b.bottom));
      const minSceneTop = Math.min(...sceneBoxes.map((b) => b.top));
      const maxSceneBottom = Math.max(...sceneBoxes.map((b) => b.bottom));
      const minInfraTop = Math.min(...infraBoxes.map((b) => b.top));

      expect(maxDomainBottom).toBeLessThan(minSceneTop);
      expect(maxSceneBottom).toBeLessThan(minInfraTop);

      // Every node box stays inside its owning column bounds and never overlaps any other node box
      for (let i = 0; i < boxes.length; i += 1) {
        const boxA = boxes[i]!;
        const col = layout.columns[boxA.columnIndex]!;
        expect(boxA.left).toBeGreaterThanOrEqual(col.left);
        expect(boxA.right).toBeLessThanOrEqual(col.left + col.width);

        for (let j = i + 1; j < boxes.length; j += 1) {
          const boxB = boxes[j]!;
          expect(boxesOverlap(boxA, boxB)).toBe(false);
        }
      }
    });

    it("handles large 92-node LiveX scale (8 domains, 47 scenes, 37 infra) with zero collisions", () => {
      const nodes: GraphNode[] = [];
      const domainSceneCounts = [0, 18, 11, 8, 5, 2, 2, 1];

      domainSceneCounts.forEach((sceneCount, dIdx) => {
        const domainId = dIdx === 0 ? "business-infrastructure" : `biz-domain-${dIdx}`;
        nodes.push({
          id: domainId,
          type: "domain",
          domainId,
          title: dIdx === 0 ? "基建域" : `业务域 ${dIdx}`,
          aliases: [],
          summary: "Domain summary",
          maintainers: ["@owner"],
          path: `domains/${domainId}/index.md`,
          dependsOn: [],
          repositories: [],
        });

        for (let s = 0; s < sceneCount; s += 1) {
          const sceneId = `scene-${s + 1}`;
          nodes.push({
            id: `${domainId}/${sceneId}`,
            type: "scene",
            domainId,
            sceneId,
            title: `场景 ${dIdx}-${s + 1}`,
            aliases: [],
            summary: "Scene summary",
            maintainers: ["@owner"],
            path: `domains/${domainId}/${sceneId}/index.md`,
            dependsOn: [],
            repositories: [],
          });
        }
      });

      for (let k = 0; k < 37; k += 1) {
        const sceneId = `shared-infra-${k + 1}`;
        nodes.push({
          id: `business-infrastructure/${sceneId}`,
          type: "infrastructure",
          domainId: "business-infrastructure",
          sceneId,
          title: `共享知识 ${k + 1}`,
          aliases: [],
          summary: "Infra summary",
          maintainers: ["@infra"],
          path: `domains/business-infrastructure/${sceneId}/index.md`,
          dependsOn: [],
          repositories: [],
        });
      }

      const layout = computeHierarchyLayout(nodes);
      const boxes = Object.values(layout.nodeBoxes);
      expect(boxes.length).toBe(92);

      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          expect(boxesOverlap(boxes[i]!, boxes[j]!)).toBe(false);
        }
      }
    });

    it("handles empty and scene-only filtered node sets gracefully", () => {
      expect(computeHierarchyLayout([]).columns).toEqual([]);

      const demo = createDemoGraphData();
      const onlyScenes = demo.nodes.filter((n) => n.type === "scene");
      const layout = computeHierarchyLayout(onlyScenes);
      expect(Object.keys(layout.positions).length).toBe(onlyScenes.length);
    });
  });

  describe("filterGraphElements, searchGraphNodes & computeNeighborhood", () => {
    it("filters by domain, nodeType, health status, query, and belongs_to toggle", () => {
      const demo = createDemoGraphData();

      // Domain filter
      const growthOnly = filterGraphElements(demo, { domainId: "demo-growth" });
      expect(growthOnly.nodes.every((n) => n.domainId === "demo-growth")).toBe(true);
      expect(growthOnly.nodes.length).toBe(5); // 1 domain + 4 scenes

      // Type filter
      const infraOnly = filterGraphElements(demo, { nodeType: "infrastructure" });
      expect(infraOnly.nodes.length).toBe(4);
      expect(infraOnly.nodes.every((n) => n.type === "infrastructure")).toBe(true);

      // Stale health filter
      const staleOnly = filterGraphElements(demo, { health: "stale" });
      expect(staleOnly.nodes.map((n) => n.id)).toEqual(["demo-growth/points-mall-exchange"]);

      // Pending confirmations health filter
      const pendingOnly = filterGraphElements(demo, { health: "pending" });
      expect(pendingOnly.nodes.map((n) => n.id)).toEqual(["demo-growth/invite-fission-task"]);

      // Low confidence (<0.9) filter
      const lowConf = filterGraphElements(demo, { health: "low_confidence" });
      expect(lowConf.nodes.map((n) => n.id)).toEqual(["demo-growth/invite-fission-task"]);

      // Query filter by alias
      const byAlias = filterGraphElements(demo, { query: "连签奖励" });
      expect(byAlias.nodes.map((n) => n.id)).toEqual(["demo-growth/daily-check-in"]);
      expect(byAlias.matchedNodeIds.has("demo-growth/daily-check-in")).toBe(true);

      // Toggle belongs_to edges off
      const withoutBelongsTo = filterGraphElements(demo, { showBelongsTo: false });
      expect(withoutBelongsTo.edges.some((e) => e.type === "belongs_to")).toBe(false);
      expect(withoutBelongsTo.edges.length).toBe(demo.stats.dependencyEdgeCount);
    });

    it("ranks typeahead search matches and computes 1-hop neighborhoods", () => {
      const demo = createDemoGraphData();
      const results = searchGraphNodes(demo, "ConfigSDK");
      expect(results[0]?.id).toBe("business-infrastructure/demo-config-sdk");

      const neighborhood = computeNeighborhood(
        demo.nodes,
        demo.edges,
        "demo-growth/daily-check-in",
      );
      expect(neighborhood.nodeIds.has("demo-growth")).toBe(true); // belongs_to domain
      expect(neighborhood.nodeIds.has("business-infrastructure/demo-config-sdk")).toBe(true); // upstream
      expect(neighborhood.nodeIds.has("demo-growth/points-mall-exchange")).toBe(true); // downstream
      expect(neighborhood.nodeIds.has("live-interaction/red-packet-rain")).toBe(true); // cross-domain downstream
      expect(neighborhood.nodeIds.has("creator-incentive/traffic-boost-card")).toBe(false); // unrelated

      const organicSeeds = computeOrganicSeedPositions(demo.nodes);
      expect(Object.keys(organicSeeds).length).toBe(demo.nodes.length);
    });

    it("preserves exact column, tier, and node hierarchy coordinates in Cytoscape preset layout", () => {
      const demo = createDemoGraphData();
      const hierarchy = computeHierarchyLayout(demo.nodes);
      const presetPositions: Record<string, { x: number; y: number }> = {};
      const elements: cytoscape.ElementDefinition[] = [];

      for (const col of hierarchy.columns) {
        const id = `__col__:${col.domainId}`;
        presetPositions[id] = { x: col.x, y: col.y };
        elements.push({ group: "nodes", position: { x: col.x, y: col.y }, data: { id } });
      }
      for (const tier of hierarchy.tiers) {
        const id = `__tier__:${tier.id}`;
        presetPositions[id] = { x: tier.x, y: tier.y };
        elements.push({ group: "nodes", position: { x: tier.x, y: tier.y }, data: { id } });
      }
      for (const node of demo.nodes) {
        const box = hierarchy.nodeBoxes[node.id]!;
        presetPositions[node.id] = { x: box.x, y: box.y };
        elements.push({ group: "nodes", position: { x: box.x, y: box.y }, data: { id: node.id } });
      }

      const cy = cytoscape({
        elements,
        layout: { name: "preset", positions: presetPositions },
      });
      try {
        for (const [id, expected] of Object.entries(presetPositions)) {
          const actual = cy.getElementById(id).position();
          expect(actual.x).toBeCloseTo(expected.x, 3);
          expect(actual.y).toBeCloseTo(expected.y, 3);
        }
      } finally {
        cy.destroy();
      }
    });
  });

  describe("v0.2 Hardening: Persistent Cytoscape, Freshness Semantics, Node Counter & Lazy Markdown", () => {
    it("updates Cytoscape visibility and search classes in-place without clobbering node positions", () => {
      const demo = createDemoGraphData();
      const cy = createPersistentCytoscape({
        nodes: demo.nodes,
        edges: demo.edges,
        layoutMode: "organic",
      });

      try {
        // Snapshot initial layout coordinates for every data node
        const initialPositions = new Map<string, { x: number; y: number }>();
        cy.nodes(".data-node").forEach((ele) => {
          const pos = ele.position();
          initialPositions.set(ele.id(), { x: pos.x, y: pos.y });
        });

        // 1. Apply domain filter (`demo-growth`) + `showBelongsTo: false` in-place
        const growthFiltered = filterGraphElements(demo, {
          domainId: "demo-growth",
          showBelongsTo: false,
        });
        syncCytoscapeVisibility(cy, {
          visibleNodeIds: growthFiltered.visibleNodeIds,
          showBelongsTo: false,
          domainFilter: "demo-growth",
        });

        expect(cy.getElementById("demo-growth/daily-check-in").style("display")).toBe("element");
        expect(cy.getElementById("live-interaction/red-packet-rain").style("display")).toBe("none");

        // All belongs_to edges must be hidden when showBelongsTo is false
        cy.edges(".edge-belongs-to").forEach((edgeEle) => {
          expect(edgeEle.style("display")).toBe("none");
        });
        // Intra-domain depends_on edge inside demo-growth stays visible
        expect(
          cy
            .getElementById(
              "depends_on:demo-growth/points-mall-exchange->demo-growth/daily-check-in",
            )
            .style("display"),
        ).toBe("element");

        // 2. Restore full visibility and apply keystroke search (`search-match` & `search-dimmed`)
        const allVisibleIds = new Set(demo.nodes.map((n) => n.id));
        syncCytoscapeVisibility(cy, {
          visibleNodeIds: allVisibleIds,
          showBelongsTo: true,
          domainFilter: "all",
        });

        const matchedIds = new Set(
          demo.nodes.filter((n) => matchesSearchQuery(n, "签到")).map((n) => n.id),
        );
        expect(matchedIds.has("demo-growth/daily-check-in")).toBe(true);

        syncCytoscapeHighlights(cy, {
          activeFocusId: null,
          matchedNodeIds: matchedIds,
          searchActive: true,
          visibleNodeIds: allVisibleIds,
          showBelongsTo: true,
        });

        expect(cy.getElementById("demo-growth/daily-check-in").hasClass("search-match")).toBe(true);
        expect(cy.getElementById("demo-growth/daily-check-in").hasClass("search-dimmed")).toBe(
          false,
        );
        expect(cy.getElementById("live-interaction/anchor-pk-vote").hasClass("search-dimmed")).toBe(
          true,
        );
        expect(cy.getElementById("live-interaction/anchor-pk-vote").hasClass("search-match")).toBe(
          false,
        );

        // Clear search query -> classes cleanly removed
        syncCytoscapeHighlights(cy, {
          activeFocusId: null,
          matchedNodeIds: new Set(),
          searchActive: false,
          visibleNodeIds: allVisibleIds,
          showBelongsTo: true,
        });
        expect(cy.nodes(".search-match").length).toBe(0);
        expect(cy.elements(".search-dimmed").length).toBe(0);

        // Verify zero layout clobbering: every node retains exact initial (x, y) coordinates!
        cy.nodes(".data-node").forEach((ele) => {
          const before = initialPositions.get(ele.id())!;
          const after = ele.position();
          expect(after.x).toBe(before.x);
          expect(after.y).toBe(before.y);
        });
      } finally {
        cy.destroy();
      }
    });

    it("completes 300-node organic layout (numIter=320) within CI-safe threshold and keystroke search sync rapidly", () => {
      expect(ORGANIC_COSE_NUM_ITER).toBe(320);
      const { nodes, edges } = buildSyntheticLargeGraph(300);
      expect(nodes.length).toBe(300);

      const startLayout = performance.now();
      const cy = createPersistentCytoscape({
        nodes,
        edges,
        layoutMode: "organic",
      });
      const layoutElapsedMs = performance.now() - startLayout;

      try {
        expect(layoutElapsedMs).toBeLessThan(2500);
        expect(cy.nodes(".data-node").length).toBe(300);

        const visibleNodeIds = new Set(nodes.map((n) => n.id));
        const matchedNodeIds = new Set(
          nodes.filter((n) => matchesSearchQuery(n, "alias-1")).map((n) => n.id),
        );

        const startSearch = performance.now();
        syncCytoscapeHighlights(cy, {
          activeFocusId: null,
          matchedNodeIds,
          searchActive: true,
          visibleNodeIds,
          showBelongsTo: true,
        });
        const searchElapsedMs = performance.now() - startSearch;

        expect(searchElapsedMs).toBeLessThan(150);
        expect(cy.nodes(".search-match").length).toBe(matchedNodeIds.size);
      } finally {
        cy.destroy();
      }
    });

    it("enforces honest freshness semantics (`stale` vs `fresh` vs `unverified`) across logic, filters, and drawer UI", () => {
      const demo = createDemoGraphData();
      const baseScene = demo.nodes.find((n) => n.id === "demo-growth/daily-check-in")!;

      // 1. Default scene without freshnessStatus and stale=false -> `unverified` (never falsely claims live verification)
      const defaultMeta = resolveNodeFreshness(baseScene);
      expect(defaultMeta.status).toBe("unverified");
      expect(defaultMeta.label).toBe("静态快照 · 未连仓核验");

      // 2. Explicit `freshnessStatus: "fresh"` -> `fresh`
      const freshScene: GraphNodeWithFreshness = {
        ...baseScene,
        stale: false,
        freshnessStatus: "fresh",
      };
      const freshMeta = resolveNodeFreshness(freshScene);
      expect(freshMeta.status).toBe("fresh");
      expect(freshMeta.label).toBe("已回源核验 · Fresh");

      // 3. `freshnessStatus: "stale"` (even if legacy `stale` boolean was omitted) -> `stale`
      const staleScene: GraphNodeWithFreshness = {
        ...baseScene,
        stale: false,
        freshnessStatus: "stale",
        staleReason: "Upstream commit drifted by 3 commits",
      };
      const staleMeta = resolveNodeFreshness(staleScene);
      expect(staleMeta.status).toBe("stale");
      expect(staleMeta.label).toBe("待更新 · Stale");
      expect(staleMeta.description).toContain("Upstream commit drifted by 3 commits");

      // 4. `parseGraphDataPayload` preserves valid `freshnessStatus` and rejects invalid values
      const customPayload = {
        ...demo,
        nodes: demo.nodes.map((n) =>
          n.id === "demo-growth/daily-check-in" ? { ...n, freshnessStatus: "fresh" } : n,
        ),
      };
      const parsedOk = parseGraphDataPayload(customPayload);
      expect(parsedOk.success).toBe(true);
      if (parsedOk.success) {
        const filteredFresh = filterGraphElements(parsedOk.data, { health: "fresh" });
        expect(filteredFresh.nodes.map((n) => n.id)).toEqual(["demo-growth/daily-check-in"]);

        const filteredUnverified = filterGraphElements(parsedOk.data, { health: "unverified" });
        expect(filteredUnverified.nodes.some((n) => n.id === "demo-growth/daily-check-in")).toBe(
          false,
        );
        expect(
          filteredUnverified.nodes.some((n) => n.id === "demo-growth/points-mall-exchange"),
        ).toBe(false); // stale is excluded from unverified
      }

      const invalidPayload = {
        ...demo,
        nodes: demo.nodes.map((n) =>
          n.id === "demo-growth/daily-check-in" ? { ...n, freshnessStatus: "bogus" } : n,
        ),
      };
      expect(parseGraphDataPayload(invalidPayload).success).toBe(false);

      // 5. Verify NodeDetailDrawer renders exact badges for all 3 freshness states
      const unverifiedHtml = renderToStaticMarkup(
        createElement(NodeDetailDrawer, {
          node: baseScene,
          graphData: demo,
          onClose: () => {},
          onSelectNode: () => {},
        }),
      );
      expect(unverifiedHtml).toContain('data-freshness-status="unverified"');
      expect(unverifiedHtml).toContain("静态快照 · 未连仓核验");

      const freshHtml = renderToStaticMarkup(
        createElement(NodeDetailDrawer, {
          node: freshScene,
          graphData: demo,
          onClose: () => {},
          onSelectNode: () => {},
        }),
      );
      expect(freshHtml).toContain('data-freshness-status="fresh"');
      expect(freshHtml).toContain("已回源核验 · Fresh");

      const staleHtml = renderToStaticMarkup(
        createElement(NodeDetailDrawer, {
          node: staleScene,
          graphData: demo,
          onClose: () => {},
          onSelectNode: () => {},
        }),
      );
      expect(staleHtml).toContain('data-freshness-status="stale"');
      expect(staleHtml).toContain("待更新 · Stale");
      expect(staleHtml).toContain("Upstream commit drifted by 3 commits");
    });

    it("formats filtered vs total node counts and renders footer counter in App", () => {
      expect(formatNodeCountIndicator(17, 17)).toBe("17 节点");
      expect(formatNodeCountIndicator(5, 17)).toBe("显示 5 / 17 节点");

      const demo = createDemoGraphData();
      const appHtml = renderToStaticMarkup(createElement(App, { initialData: demo }));
      expect(appHtml).toContain('data-testid="footer-node-count"');
      expect(appHtml).toContain("17 节点");
    });

    it("lazily fetches and caches on-demand Markdown for `--no-markdown` builds and falls back cleanly on static Pages", async () => {
      const nodeId = "demo-growth/daily-check-in";
      expect(buildNodeMarkdownEndpoint(nodeId)).toBe(
        "./api/nodes/demo-growth%2Fdaily-check-in/markdown",
      );

      const cache = new Map<string, string>();
      const mockFetch = vi.fn(async () => {
        return new Response(
          JSON.stringify({ id: nodeId, markdown: "## 1. 业务背景\n\n按需加载成功" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      });

      const first = await fetchNodeMarkdownLazy(nodeId, {
        cache,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });
      expect(first).toEqual({
        status: "loaded",
        markdown: "## 1. 业务背景\n\n按需加载成功",
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Second lookup hits cache with zero extra network calls
      const second = await fetchNodeMarkdownLazy(nodeId, {
        cache,
        fetchImpl: mockFetch as unknown as typeof fetch,
      });
      expect(second).toEqual(first);
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Static GitHub Pages 404 or HTML fallback returns clean `unavailable` status
      const static404Fetch = vi.fn(async () => new Response("Not Found", { status: 404 }));
      const unavailable404 = await fetchNodeMarkdownLazy("live-interaction/red-packet-rain", {
        fetchImpl: static404Fetch as unknown as typeof fetch,
      });
      expect(unavailable404).toEqual({ status: "unavailable" });

      const spaHtmlFallbackFetch = vi.fn(
        async () =>
          new Response("<!doctype html><html><body>SPA</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
      );
      const unavailableHtml = await fetchNodeMarkdownLazy("live-interaction/quiz-challenge", {
        fetchImpl: spaHtmlFallbackFetch as unknown as typeof fetch,
      });
      expect(unavailableHtml).toEqual({ status: "unavailable" });
    });
  });
});
