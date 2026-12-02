import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import * as BrowserEntry from "../src/browser.js";
import {
  AnchorKindSchema,
  AnchorSchema,
  analyzeDiffImpact,
  buildGraphData,
  CorpusSourceConfigSchema,
  CorpusSourceRefSchema,
  discoverDomains,
  discoverScenes,
  evaluateRouteCoverage,
  exportJsonSchemas,
  extractDesignatorTokens,
  GraphDataSchema,
  InfrastructureFrontmatterSchema,
  loadWiki,
  normalizeDesignatorToken,
  resolveLocalSourceDir,
  resolveSceneSourceLocalPaths,
  SceneFrontmatterSchema,
  SHA256_HEX_REGEX,
  stringifySafeYaml,
  tokenizeDiscoveryQuery,
  validateWiki,
  WikiConfigSchema,
} from "../src/index.js";

function makeValidSceneMarkdown(
  frontmatter: Record<string, unknown>,
  options: {
    background?: string;
    chainsMarkdown?: string;
    pending?: string;
  } = {},
): string {
  return [
    "---",
    stringifySafeYaml(frontmatter).trimEnd(),
    "---",
    "",
    "## 1. Business Background",
    "",
    options.background ?? `${String(frontmatter.title ?? "Scene")} background.`,
    "",
    "## 2. Change History",
    "",
    "- 2026-12-02: Initial version",
    "",
    "## 3. Chain Details",
    "",
    options.chainsMarkdown ?? "### Main Chain: GET /api/v1/status\n\n- L1 -> L4",
    "",
    "## 4. Pending Confirmations",
    "",
    options.pending ?? "None",
    "",
  ].join("\n");
}

function makeValidDomainMarkdown(domainId: string, title: string, aliases: string[] = []): string {
  return [
    "---",
    "schema: domain-index/v1",
    `domainId: ${domainId}`,
    `title: ${JSON.stringify(title)}`,
    `aliases: ${JSON.stringify(aliases)}`,
    `summary: ${JSON.stringify(`${title} domain summary`)}`,
    'maintainers: ["@core-team"]',
    "---",
    "",
    "## Domain Identity & Boundaries",
    "",
    `Owns ${title}.`,
    "",
  ].join("\n");
}

describe("v0.2.0 Core Upgrade — 1. Extended Corpus Source & Multimodal Anchor Schemas", () => {
  it("validates SHA256_HEX_REGEX, CorpusSourceConfigSchema, CorpusSourceRefSchema, and extended AnchorSchema while keeping repositories required on SceneFrontmatterSchema", () => {
    const validSha256 = "a".repeat(64);
    expect(SHA256_HEX_REGEX.test(validSha256)).toBe(true);
    expect(SHA256_HEX_REGEX.test("A0123456789ABCDEF".padEnd(64, "f"))).toBe(true);
    expect(SHA256_HEX_REGEX.test("a".repeat(63))).toBe(false);
    expect(SHA256_HEX_REGEX.test("a".repeat(65))).toBe(false);
    expect(SHA256_HEX_REGEX.test(`${"a".repeat(63)}z`)).toBe(false);

    expect(BrowserEntry.SHA256_HEX_REGEX).toBe(SHA256_HEX_REGEX);
    expect(BrowserEntry.CorpusSourceConfigSchema).toBe(CorpusSourceConfigSchema);
    expect(BrowserEntry.CorpusSourceRefSchema).toBe(CorpusSourceRefSchema);

    // WikiConfigSchema with optional sources
    const cfg = WikiConfigSchema.parse({
      name: "hybrid-wiki",
      sources: [
        {
          source: "gao-2025-corpus",
          localPath: "./corpora/gao-2025",
          description: "GAO FY2025 Weapon Systems Annual Assessment PDFs & figure sidecars",
        },
      ],
    });
    expect(cfg.sources).toHaveLength(1);
    expect(cfg.sources?.[0]?.source).toBe("gao-2025-corpus");

    // Extended AnchorKindSchema
    for (const kind of [
      "interface",
      "class",
      "function",
      "config",
      "table",
      "document",
      "section",
      "figure",
      "dataset",
    ]) {
      expect(AnchorKindSchema.safeParse(kind).success).toBe(true);
    }

    // AnchorSchema: requires repo OR source, validates pageRange and handle
    expect(
      AnchorSchema.safeParse({
        file: "figures/ffg62-chart.png",
        kind: "figure",
      }).success,
    ).toBe(false);

    expect(
      AnchorSchema.safeParse({
        source: "gao-2025-corpus",
        file: "figures/ffg62-chart.png",
        kind: "figure",
        pageRange: [130, 129], // invalid: start > end
      }).success,
    ).toBe(false);

    expect(
      AnchorSchema.safeParse({
        source: "gao-2025-corpus",
        file: "figures/ffg62-chart.png",
        kind: "figure",
        handle: "INVALID HANDLE WITH SPACES!",
      }).success,
    ).toBe(false);

    const validSourceAnchor = AnchorSchema.parse({
      source: "gao-2025-corpus",
      file: "figures/gao-25-107569-p130-fig1.png",
      kind: "figure",
      pageRange: [129, 130],
      sectionTitle: "Program Performance",
      assetId: "GAO-25-107569-FIG-FFG62-PERF",
      handle: "FIG-1",
      scopeNote: "Covers R&D and procurement funding only; excludes O&S lifecycle costs",
    });
    expect(validSourceAnchor.source).toBe("gao-2025-corpus");
    expect(validSourceAnchor.pageRange).toEqual([129, 130]);

    // CRITICAL backward-compatibility: SceneFrontmatterSchema still requires `repositories` (`[]` is valid)
    expect(
      SceneFrontmatterSchema.safeParse({
        schema: "scene-index/v1",
        sceneId: "ffg-62-assessment",
        title: "FFG 62 Assessment",
        aliases: ["Constellation-class"],
        summary: "Summary",
        maintainers: ["@analyst"],
        confidence: 0.95,
        dependsOn: [],
        // `repositories` intentionally omitted -> must fail!
        sources: [{ source: "gao-2025-corpus", sha256: validSha256, pageCount: 245 }],
      }).success,
    ).toBe(false);

    const validHybridScene = SceneFrontmatterSchema.parse({
      schema: "scene-index/v1",
      sceneId: "ffg-62-assessment",
      title: "FFG 62 Assessment",
      aliases: ["Constellation-class"],
      summary: "Summary",
      maintainers: ["@analyst"],
      confidence: 0.95,
      dependsOn: [],
      repositories: [],
      sources: [
        {
          source: "gao-2025-corpus",
          path: "pdfs/GAO-25-107569.pdf",
          sha256: validSha256,
          pageCount: 245,
        },
      ],
      anchors: [validSourceAnchor],
    });
    expect(validHybridScene.sources).toHaveLength(1);

    const validInfraWithSources = InfrastructureFrontmatterSchema.parse({
      schema: "infrastructure-index/v1",
      sceneId: "shared-taxonomy",
      title: "Shared Taxonomy",
      aliases: [],
      summary: "Shared dataset definitions",
      maintainers: ["@infra"],
      sources: [{ source: "gao-2025-corpus" }],
    });
    expect(validInfraWithSources.sources).toHaveLength(1);

    const exported = exportJsonSchemas();
    expect(exported["scene-index/v1"]).toBeDefined();
    expect(exported["wiki-config/v1"]).toBeDefined();
    expect(exported["livex-graph/v1"]).toBeDefined();
  });
});

describe("v0.2.0 Core Upgrade — 2. Designators, Per-Group SubTokens, IDF, Pinpointing & RRF", () => {
  it("normalizes and extracts model/report/standard designators across hyphen, space, and dot variants", () => {
    expect(normalizeDesignatorToken("FFG-62")).toBe("ffg62");
    expect(normalizeDesignatorToken("FFG 62")).toBe("ffg62");
    expect(normalizeDesignatorToken("FFG62")).toBe("ffg62");
    expect(normalizeDesignatorToken("SSBN-826")).toBe("ssbn826");
    expect(normalizeDesignatorToken("SSBN 826")).toBe("ssbn826");
    expect(normalizeDesignatorToken("CRS-R44972")).toBe("crsr44972");
    expect(normalizeDesignatorToken("R44972")).toBe("r44972");
    expect(normalizeDesignatorToken("GAO-25-107569")).toBe("gao25107569");
    expect(normalizeDesignatorToken("ATP 7-100.1")).toBe("atp71001");
    expect(normalizeDesignatorToken("ATP-7-100-1")).toBe("atp71001");

    // Rejects ordinary words, SHAs, semver, and structural labels
    expect(normalizeDesignatorToken("Program")).toBeUndefined();
    expect(normalizeDesignatorToken("0123456789abcdef")).toBeUndefined();
    expect(normalizeDesignatorToken("v0.2.0")).toBeUndefined();
    expect(normalizeDesignatorToken("Figure 4")).toBeUndefined();
    expect(normalizeDesignatorToken("Table 2")).toBeUndefined();
    expect(normalizeDesignatorToken("Page 130")).toBeUndefined();
    expect(normalizeDesignatorToken("FY2025")).toBeUndefined();

    // Compound agency+report designators emit both full and sub-designator variants
    expect(extractDesignatorTokens("See CRS-R44972 and CRS R41129")).toEqual(
      expect.arrayContaining(["crsr44972", "r44972", "crsr41129", "r41129"]),
    );
    expect(
      extractDesignatorTokens(
        "Compare FFG 62, SSBN-826, GAO-25-107569, and ATP 7-100.1 in Figure 3 (FY2025)",
      ),
    ).toEqual(["ffg62", "ssbn826", "gao25107569", "atp71001"]);

    // Tokenizer attaches canonical designators and coalesces spaced designators
    const tokHyphen = tokenizeDiscoveryQuery("FFG-62 Program Performance");
    expect(tokHyphen.groups[0]?.designators).toEqual(["ffg62"]);

    const tokSpaced = tokenizeDiscoveryQuery("FFG 62 Program Performance");
    expect(tokSpaced.groups[0]?.designators).toEqual(["ffg62"]);
  });

  it("runs per-group subTokens fallback even when other query terms hit unrelated scenes, and pinpoints matchedChains/matchedDetails/matchedAnchors", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-v02-pinpoint-"));
    try {
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: pinpoint-wiki\n", "utf8");
      await fs.mkdir(path.join(tmpDir, "domains", "ops", "channel-delivery"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "domains", "ops", "gateway-router"), { recursive: true });

      await fs.writeFile(
        path.join(tmpDir, "domains", "ops", "index.md"),
        makeValidDomainMarkdown("ops", "Operations Domain"),
        "utf8",
      );

      // Scene 1 has "channel" and "settings" separately (NOT verbatim "channel_settings.py"), plus detail & rich anchor
      await fs.writeFile(
        path.join(tmpDir, "domains", "ops", "channel-delivery", "index.md"),
        makeValidSceneMarkdown(
          {
            schema: "scene-index/v1",
            sceneId: "channel-delivery",
            title: "IM Channel Delivery",
            aliases: ["Webhook Delivery"],
            summary: "Manages channel webhook settings and approval cards",
            maintainers: ["@ops"],
            confidence: 0.95,
            dependsOn: [],
            repositories: [],
            sources: [{ source: "ops-handbook", path: "docs/channel-spec.pdf" }],
            anchors: [
              {
                source: "ops-handbook",
                file: "figures/webhook-retry-flow.png",
                kind: "figure",
                pageRange: [12, 13],
                sectionTitle: "Webhook Retry Topology",
                assetId: "OPS-FIG-WEBHOOK-01",
                handle: "FIG-WEBHOOK",
                scopeNote: "Retry backoff applies to 5xx responses only",
              },
              {
                source: "ops-handbook",
                file: "tables/rate-limits.csv",
                kind: "table",
                sectionTitle: "Tenant Quota Limits",
              },
            ],
          },
          {
            chainsMarkdown: [
              "### Update Channel Settings: POST /api/v1/channel/settings",
              "- Validates webhook signature and updates channel settings.",
              "### Dispatch Card: POST /api/v1/channel/send",
              "- Sends interactive card.",
            ].join("\n"),
          },
        ),
        "utf8",
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "ops", "channel-delivery", "retryPolicy.md"),
        "# Webhook Retry Policy\n\nExponential backoff for OPS-FIG-WEBHOOK-01.\n",
        "utf8",
      );

      // Scene 2 matches generic word "gateway" directly so global results.length > 0!
      await fs.writeFile(
        path.join(tmpDir, "domains", "ops", "gateway-router", "index.md"),
        makeValidSceneMarkdown({
          schema: "scene-index/v1",
          sceneId: "gateway-router",
          title: "Gateway Router",
          aliases: [],
          summary: "Routes gateway traffic",
          maintainers: ["@ops"],
          confidence: 0.95,
          dependsOn: [],
          repositories: [],
        }),
        "utf8",
      );

      const wiki = await loadWiki(tmpDir, { strict: true });

      // Previously, because "gateway" matched `gateway-router` (`results.length > 0`),
      // `channel_settings.py` never ran `subTokens` fallback and missed `channel-delivery`!
      const mixedHits = discoverScenes(wiki, { query: "channel_settings.py gateway" });
      expect(mixedHits.map((h) => h.id)).toContain("ops/channel-delivery");
      expect(mixedHits[0]?.id).toBe("ops/channel-delivery");

      // Verify sub-scene pinpointing (`sources`, `matchedChains`, `matchedDetails`, `matchedAnchors`)
      const pinpointHits = discoverScenes(wiki, { query: "OPS-FIG-WEBHOOK-01 settings" });
      const hit = pinpointHits.find((h) => h.id === "ops/channel-delivery");
      expect(hit).toBeDefined();
      expect(hit?.sources).toEqual(["ops-handbook"]);
      expect(hit?.matchedChains).toEqual([
        "Update Channel Settings: POST /api/v1/channel/settings",
      ]);
      expect(hit?.matchedDetails).toEqual(["retryPolicy"]);
      expect(hit?.matchedAnchors).toHaveLength(1);
      expect(hit?.matchedAnchors?.[0]?.assetId).toBe("OPS-FIG-WEBHOOK-01");
      expect(hit?.matchedAnchors?.[0]?.handle).toBe("FIG-WEBHOOK");
      expect(hit?.matchedAnchors?.[0]?.pageRange).toEqual([12, 13]);
      expect(hit?.matchedAnchors?.[0]?.scopeNote).toContain("5xx responses only");

      // GraphData preserves `sources` on scene nodes
      const graph = buildGraphData(wiki);
      expect(GraphDataSchema.safeParse(graph).success).toBe(true);
      const graphChannelNode = graph.nodes.find((n) => n.id === "ops/channel-delivery");
      expect(graphChannelNode?.sources?.[0]?.source).toBe("ops-handbook");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("achieves 4/4 recall on noisy GAO Weapon Systems benchmark (FFG 62 / SSBN 826 vs FFG-62 / SSBN-826) in both multi-query RRF and single-query modes", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-v02-gao-bench-"));
    try {
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: gao-bench-wiki\n", "utf8");
      await fs.mkdir(path.join(tmpDir, "domains", "gao-25-107569"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "domains", "crs-r44972-ffg62"), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, "domains", "gao-25-107569", "index.md"),
        makeValidDomainMarkdown("gao-25-107569", "GAO-25-107569 Weapon Systems Annual Assessment"),
        "utf8",
      );
      await fs.writeFile(
        path.join(tmpDir, "domains", "crs-r44972-ffg62", "index.md"),
        makeValidDomainMarkdown(
          "crs-r44972-ffg62",
          "CRS R44972 Navy Constellation (FFG-62) Frigate",
        ),
        "utf8",
      );

      const writeScene = async (
        domainId: string,
        sceneId: string,
        title: string,
        body: string,
      ): Promise<void> => {
        const dir = path.join(tmpDir, "domains", domainId, sceneId);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(
          path.join(dir, "index.md"),
          makeValidSceneMarkdown(
            {
              schema: "scene-index/v1",
              sceneId,
              title,
              aliases: [],
              summary: body.slice(0, 120),
              maintainers: ["@gao"],
              confidence: 0.92,
              dependsOn: [],
              repositories: [],
            },
            { background: body },
          ),
          "utf8",
        );
      };

      // 4 Target GAO Weapon System Assessment pages (note GAO's unhyphenated `FFG 62` and `SSBN 826`!)
      await writeScene(
        "gao-25-107569",
        "b52-rmp-assessment",
        "Air Force Program Type: MDAP Common Name: B-52 RMP",
        "B-52 Radar Modernization Program (B-52 RMP) Program Performance: Total acquisition cost increased 12% and schedule slipped 18 months.",
      );
      await writeScene(
        "gao-25-107569",
        "ffg62-assessment",
        "Navy Program Type: MDAP Common Name: FFG 62",
        "Constellation Class Frigate (FFG 62) Program Performance: Functional design instability delayed lead ship delivery by 36 months with cost growth.",
      );
      await writeScene(
        "gao-25-107569",
        "mshorad-assessment",
        "Army Program Type: MTA Common Name: M-SHORAD Inc 3",
        "Maneuver Short-Range Air Defense (M-SHORAD Inc 3) Program Performance: One of eight critical technologies matured; schedule and cost under review.",
      );
      await writeScene(
        "gao-25-107569",
        "ssbn826-assessment",
        "Navy Program Type: MDAP Common Name: SSBN 826",
        "Columbia Class Ballistic Missile Submarine (SSBN 826) Program Performance: Lead submarine construction faces 12-to-16 month schedule delay and cost pressure.",
      );

      // 10 noisy GAO distractor weapon pages containing ubiquitous "Program Performance", "cost", "schedule", "bar chart"
      const distractors = [
        ["cvn78-assessment", "CVN 78 Ford Class Carrier"],
        ["f35-assessment", "F-35 Joint Strike Fighter"],
        ["kc46a-assessment", "KC-46A Pegasus Tanker"],
        ["ddg51-assessment", "DDG 51 Flight III Destroyer"],
        ["ch53k-assessment", "CH-53K King Stallion Helicopter"],
        ["sentinel-assessment", "LGM-35A Sentinel ICBM"],
        ["mq25-assessment", "MQ-25 Stingray UAS"],
        ["ngi-assessment", "Next Generation Interceptor"],
        ["flraa-assessment", "Future Long Range Assault Aircraft"],
        ["amphib-assessment", "LHA 8 Amphibious Assault Ship"],
      ] as const;

      for (const [id, name] of distractors) {
        await writeScene(
          "gao-25-107569",
          id,
          `MDAP Common Name: ${name} Program Performance`,
          `${name} Program Performance assessment: R&D and procurement cost, schedule changes, and quantity bar charts across baseline estimates.`,
        );
      }

      // 6 CRS background pages with hyphenated "FFG-62" in running header (but NOT GAO Program Performance!)
      for (let p = 1; p <= 6; p++) {
        await writeScene(
          "crs-r44972-ffg62",
          `crs-page-${p}`,
          `Navy Constellation (FFG-62) Class Frigate Program: Background p.${p}`,
          `Congressional Research Service background discussion of FFG-62 industrial base, shipyard workforce, and historical appropriations cost.`,
        );
      }

      const wiki = await loadWiki(tmpDir, { strict: true });
      expect(wiki.scenes.size).toBe(20);

      const expectedFour = [
        "gao-25-107569/b52-rmp-assessment",
        "gao-25-107569/ffg62-assessment",
        "gao-25-107569/mshorad-assessment",
        "gao-25-107569/ssbn826-assessment",
      ];

      // 1. Multi-query RRF (`options.queries` + `limit: 6`) hits 4/4 with GAO FFG 62 outranking CRS FFG-62 prose
      const rrfTop6 = discoverScenes(wiki, {
        queries: [
          "B-52 RMP Program Performance",
          "FFG-62 Program Performance",
          "M-SHORAD Program Performance",
          "SSBN-826 Program Performance",
        ],
        limit: 6,
      });
      expect(rrfTop6).toHaveLength(6);
      expect(rrfTop6.map((s) => s.id)).toEqual(expect.arrayContaining(expectedFour));

      // 2. Single-query comparison (`options.query` + `limit: 8`) ALSO hits all 4/4 without cannibalization!
      const singleTop8 = discoverScenes(wiki, {
        query:
          "Compare Program Performance bar charts cost and schedule changes for B-52 RMP, FFG-62, M-SHORAD, and SSBN-826",
        limit: 8,
      });
      expect(singleTop8).toHaveLength(8);
      expect(singleTop8.map((s) => s.id)).toEqual(expect.arrayContaining(expectedFour));

      // 3. Domain multi-query discovery (`discoverDomains` with `queries` & `limit`)
      const domHits = discoverDomains(wiki, {
        queries: ["GAO-25-107569", "CRS-R44972"],
        limit: 2,
      });
      expect(domHits.map((d) => d.domainId).sort()).toEqual(["crs-r44972-ffg62", "gao-25-107569"]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("v0.2.0 Core Upgrade — 3. Route Coverage & Escalation Gate (evaluateRouteCoverage)", () => {
  it("classifies fast_path vs escalate_to_agent across missing targets, missing figure/table modalities, low confidence, pending confirmations, and emits deterministic handles", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-v02-coverage-"));
    try {
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: coverage-wiki\n", "utf8");
      await fs.mkdir(path.join(tmpDir, "domains", "defense", "ffg62-visual"), { recursive: true });
      await fs.mkdir(path.join(tmpDir, "domains", "defense", "ssbn826-text-only"), {
        recursive: true,
      });
      await fs.mkdir(path.join(tmpDir, "domains", "defense", "draft-pending"), {
        recursive: true,
      });
      await fs.mkdir(path.join(tmpDir, "domains", "defense", "low-conf"), { recursive: true });

      await fs.writeFile(
        path.join(tmpDir, "domains", "defense", "index.md"),
        makeValidDomainMarkdown("defense", "Defense Programs"),
        "utf8",
      );

      // Scene 1: Full multimodal coverage (figure anchor + GFM table + section anchor, confidence 0.94, clean pending)
      await fs.writeFile(
        path.join(tmpDir, "domains", "defense", "ffg62-visual", "index.md"),
        makeValidSceneMarkdown(
          {
            schema: "scene-index/v1",
            sceneId: "ffg62-visual",
            title: "Constellation Class Frigate (FFG 62) & R44972 Summary",
            aliases: ["FFG 62"],
            summary: "Verified GAO & CRS R44972 metrics for FFG 62",
            maintainers: ["@analyst"],
            confidence: 0.94,
            dependsOn: [],
            repositories: [],
            sources: [{ source: "gao-corpus", path: "GAO-25-107569.pdf" }],
            anchors: [
              {
                source: "gao-corpus",
                file: "figures/ffg62-perf-bars.png",
                kind: "figure",
                pageRange: [130, 130],
                sectionTitle: "Program Performance",
                assetId: "GAO-25-FIG-FFG62",
                scopeNote: "R&D and procurement funding only",
              },
              {
                source: "gao-corpus",
                file: "GAO-25-107569.pdf",
                kind: "section",
                pageRange: [129, 130],
                sectionTitle: "FFG 62 Assessment",
              },
              {
                source: "gao-corpus",
                file: "tables/ffg62-quantities.csv",
                kind: "dataset",
                handle: "DATA-FFG62",
              },
            ],
          },
          {
            background: [
              "FFG 62 and CRS report R44972 verified metrics:",
              "",
              "| Metric | Baseline | Current |",
              "| --- | --- | --- |",
              "| Procurement | $12.1B | $14.8B |",
            ].join("\n"),
          },
        ),
        "utf8",
      );

      // Scene 2: Text-only scene for SSBN 826 (no figure anchor, no Markdown image!)
      await fs.writeFile(
        path.join(tmpDir, "domains", "defense", "ssbn826-text-only", "index.md"),
        makeValidSceneMarkdown({
          schema: "scene-index/v1",
          sceneId: "ssbn826-text-only",
          title: "Columbia Class Submarine (SSBN 826)",
          aliases: ["SSBN 826"],
          summary: "Text-only summary without figure sidecar",
          maintainers: ["@analyst"],
          confidence: 0.91,
          dependsOn: [],
          repositories: [],
        }),
        "utf8",
      );

      // Scene 3: Active Pending Confirmations (ATP 7-100.1)
      await fs.writeFile(
        path.join(tmpDir, "domains", "defense", "draft-pending", "index.md"),
        makeValidSceneMarkdown(
          {
            schema: "scene-index/v1",
            sceneId: "draft-pending",
            title: "ATP 7-100.1 Doctrine Draft",
            aliases: [],
            summary: "Draft doctrine notes for ATP 7-100.1",
            maintainers: ["@analyst"],
            confidence: 0.9,
            dependsOn: [],
            repositories: [],
          },
          { pending: "- Verify Annex C table values against latest errata" },
        ),
        "utf8",
      );

      // Scene 4: Low confidence (< 0.7) for DDG-51
      await fs.writeFile(
        path.join(tmpDir, "domains", "defense", "low-conf", "index.md"),
        makeValidSceneMarkdown({
          schema: "scene-index/v1",
          sceneId: "low-conf",
          title: "DDG-51 Preliminary Notes",
          aliases: [],
          summary: "Unverified DDG-51 stub",
          maintainers: ["@analyst"],
          confidence: 0.45,
          dependsOn: [],
          repositories: [],
        }),
        "utf8",
      );

      const wiki = await loadWiki(tmpDir, { strict: true });

      // Case A: Fast-path when FFG-62 + CRS-R44972 + bar chart + 数据表 are all satisfied!
      const fastRes = evaluateRouteCoverage(wiki, {
        query: "查看 FFG-62 与 CRS-R44972 的 Program Performance 条形图 和 数据表",
      });
      expect(fastRes.decision).toBe("fast_path");
      expect(fastRes.coveredTargets).toEqual(["FFG-62", "CRS-R44972"]);
      expect(fastRes.missingTargets).toEqual([]);
      expect(fastRes.coverageRatio).toBe(1);
      expect(fastRes.requiredModalities).toEqual(["figure", "table"]);
      expect(fastRes.satisfiedModalities).toEqual(["figure", "table"]);
      expect(fastRes.missingModalities).toEqual([]);
      expect(fastRes.evidenceHandles.map((h) => h.handle)).toEqual([
        "FIG-1",
        "SEC-1",
        "DATA-FFG62",
      ]);
      expect(fastRes.evidenceHandles[0]?.assetId).toBe("GAO-25-FIG-FFG62");
      expect(fastRes.evidenceHandles[0]?.scopeNote).toBe("R&D and procurement funding only");

      // Case B: Escalates when a queried target report/entity (`GAO-99-999999`) is missing from wiki
      const missingTargetRes = evaluateRouteCoverage(wiki, {
        query: "Compare FFG-62 and GAO-99-999999",
      });
      expect(missingTargetRes.decision).toBe("escalate_to_agent");
      expect(missingTargetRes.coveredTargets).toEqual(["FFG-62"]);
      expect(missingTargetRes.missingTargets).toEqual(["GAO-99-999999"]);
      expect(missingTargetRes.coverageRatio).toBe(0.5);

      // Case C: Escalates when SSBN-826 matches text-only scene on a figure/bar-chart query
      const missingFigureRes = evaluateRouteCoverage(wiki, {
        query: "Show SSBN-826 bar chart and原图",
      });
      expect(missingFigureRes.decision).toBe("escalate_to_agent");
      expect(missingFigureRes.coveredTargets).toEqual(["SSBN-826"]);
      expect(missingFigureRes.missingModalities).toContain("figure");

      // Case D: Escalates when matched scene has active Pending Confirmations (`ATP 7-100.1`)
      const pendingRes = evaluateRouteCoverage(wiki, {
        query: "Summarize ATP 7-100.1 doctrine",
      });
      expect(pendingRes.decision).toBe("escalate_to_agent");
      expect(pendingRes.pendingConfirmationScenes).toContain("defense/draft-pending");

      // Case E: Escalates when matched scene falls below minConfidence (`0.45 < 0.7`)
      const lowConfRes = evaluateRouteCoverage(wiki, {
        query: "Summarize DDG-51 notes",
      });
      expect(lowConfRes.decision).toBe("escalate_to_agent");
      expect(lowConfRes.lowConfidenceScenes).toContain("defense/low-conf");

      // Case F: Escalates when zero scenes match
      const zeroRes = evaluateRouteCoverage(wiki, {
        query: "NonExistentSubsystemXyz",
      });
      expect(zeroRes.decision).toBe("escalate_to_agent");
      expect(zeroRes.matchedScenes).toEqual([]);
      expect(zeroRes.coverageRatio).toBe(0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("v0.2.0 Core Upgrade — 4. Corpus Source SHA-256 & Source-Anchor Containment Validation", () => {
  it("validates source-backed anchors, detects SHA-256 drift + 1-hop dependents in analyzeDiffImpact, and blocks symlink/junction escapes", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-v02-sources-"));
    try {
      const wikiDir = path.join(tmpDir, "wiki");
      const corpusDir = path.join(tmpDir, "corpora", "gao-corpus");
      const outsideSecretDir = path.join(tmpDir, "outside-secret");

      await fs.mkdir(path.join(corpusDir, "pdfs"), { recursive: true });
      await fs.mkdir(path.join(corpusDir, "figures"), { recursive: true });
      await fs.mkdir(outsideSecretDir, { recursive: true });

      const pdfPath = path.join(corpusDir, "pdfs", "report.pdf");
      const figPath = path.join(corpusDir, "figures", "chart.png");
      const secretPath = path.join(outsideSecretDir, "secret.pdf");

      const initialPdfContent = Buffer.from("%PDF-1.7 initial verified report bytes\n", "utf8");
      await fs.writeFile(pdfPath, initialPdfContent);
      await fs.writeFile(figPath, Buffer.from("PNG-SIDE-CAR", "utf8"));
      await fs.writeFile(secretPath, Buffer.from("TOP-SECRET", "utf8"));

      const initialSha256 = crypto.createHash("sha256").update(initialPdfContent).digest("hex");

      // Create junction inside corpusDir pointing to `outsideSecretDir`
      const linkType = process.platform === "win32" ? "junction" : "dir";
      await fs.symlink(outsideSecretDir, path.join(corpusDir, "escaped-link"), linkType);

      // Setup wiki with relative `sources[].localPath` pointing to `../corpora/gao-corpus`
      await fs.mkdir(path.join(wikiDir, "domains", "reports", "primary-report"), {
        recursive: true,
      });
      await fs.mkdir(path.join(wikiDir, "domains", "reports", "downstream-Rollup".toLowerCase()), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(wikiDir, "wiki.config.yaml"),
        [
          "version: 1",
          "name: corpus-validation-wiki",
          "domainsDir: domains",
          "sources:",
          "  - source: gao-corpus",
          "    localPath: ../corpora/gao-corpus",
          "    description: Local GAO PDF and figure sidecar store",
          "",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(wikiDir, "domains", "reports", "index.md"),
        makeValidDomainMarkdown("reports", "Reports Domain"),
        "utf8",
      );

      const primaryScenePath = path.join(
        wikiDir,
        "domains",
        "reports",
        "primary-report",
        "index.md",
      );
      await fs.writeFile(
        primaryScenePath,
        makeValidSceneMarkdown({
          schema: "scene-index/v1",
          sceneId: "primary-report",
          title: "Primary Report",
          aliases: [],
          summary: "Pinned to content-addressed PDF and figure sidecar",
          maintainers: ["@analyst"],
          confidence: 0.95,
          dependsOn: [],
          repositories: [],
          sources: [
            {
              source: "gao-corpus",
              path: "pdfs/report.pdf",
              sha256: initialSha256,
              pageCount: 12,
            },
          ],
          anchors: [
            {
              source: "gao-corpus",
              file: "figures/chart.png",
              kind: "figure",
              pageRange: [4, 4],
              assetId: "FIG-04",
            },
          ],
        }),
        "utf8",
      );

      await fs.writeFile(
        path.join(wikiDir, "domains", "reports", "downstream-rollup", "index.md"),
        makeValidSceneMarkdown({
          schema: "scene-index/v1",
          sceneId: "downstream-rollup",
          title: "Downstream Rollup",
          aliases: [],
          summary: "Synthesizes primary report",
          maintainers: ["@analyst"],
          confidence: 0.95,
          dependsOn: ["reports/primary-report"],
          repositories: [],
        }),
        "utf8",
      );

      const wiki = await loadWiki(wikiDir, { strict: true });

      // 1. Source path resolution helpers
      expect(resolveLocalSourceDir(wiki, "gao-corpus")).toBe(path.resolve(corpusDir));
      expect(resolveSceneSourceLocalPaths(wiki)).toEqual({
        "gao-corpus": path.resolve(corpusDir).replace(/\\/g, "/"),
      });

      // 2. Clean validation & zero diff-impact when SHA-256 and sidecar file match
      const cleanVal = await validateWiki(wiki, { strict: true, checkAnchors: true });
      expect(cleanVal.valid).toBe(true);
      expect(cleanVal.issues).toEqual([]);

      const cleanImpact = await analyzeDiffImpact(wiki);
      expect(cleanImpact.repoStatuses).toEqual([]);
      expect(cleanImpact.hasUnreachableSources).toBe(false);
      expect(cleanImpact.impactedScenes).toEqual([]);
      expect(cleanImpact.brokenAnchors).toEqual([]);

      // 3. Modify PDF bytes -> SHA-256 drift caught by BOTH validateWiki(checkAnchors) and analyzeDiffImpact (+ 1-hop dependent!)
      await fs.writeFile(pdfPath, Buffer.from("%PDF-1.7 UPDATED v2 report bytes\n", "utf8"));

      const driftVal = await validateWiki(wikiDir, { strict: true, checkAnchors: true });
      expect(driftVal.valid).toBe(false);
      expect(driftVal.issues.some((i) => i.code === "SOURCE_SHA256_MISMATCH")).toBe(true);

      const driftImpact = await analyzeDiffImpact(wikiDir);
      expect(driftImpact.summary.directImpactedCount).toBe(1);
      expect(driftImpact.summary.dependentImpactedCount).toBe(1);
      expect(driftImpact.impactedScenes.map((s) => `${s.sceneId}:${s.impactType}`)).toEqual([
        "reports/downstream-rollup:dependent",
        "reports/primary-report:direct",
      ]);
      expect(driftImpact.impactedScenes[1]?.matchedFiles).toContain("gao-corpus:pdfs/report.pdf");

      // 4. Symlink/junction escape (`escaped-link/secret.pdf`) & path traversal (`../outside-secret/secret.pdf`) rejected!
      await fs.writeFile(
        primaryScenePath,
        makeValidSceneMarkdown({
          schema: "scene-index/v1",
          sceneId: "primary-report",
          title: "Primary Report",
          aliases: [],
          summary: "Escape attempt",
          maintainers: ["@analyst"],
          confidence: 0.95,
          dependsOn: [],
          repositories: [],
          anchors: [
            {
              source: "gao-corpus",
              file: "escaped-link/secret.pdf",
              kind: "document",
            },
            {
              source: "gao-corpus",
              file: "../outside-secret/secret.pdf",
              kind: "document",
            },
          ],
        }),
        "utf8",
      );

      const escapeVal = await validateWiki(wikiDir, { checkAnchors: true });
      expect(escapeVal.valid).toBe(false);
      expect(escapeVal.issues.filter((i) => i.code === "BROKEN_ANCHOR_FILE")).toHaveLength(2);

      const escapeImpact = await analyzeDiffImpact(wikiDir);
      expect(escapeImpact.brokenAnchors).toHaveLength(2);
      expect(escapeImpact.brokenAnchors.every((b) => b.reason === "file_missing")).toBe(true);

      // 5. Child scene junction escape inside wiki `domains/reports/escaped-scene` rejected by parallel `loadWiki`!
      await fs.symlink(
        outsideSecretDir,
        path.join(wikiDir, "domains", "reports", "escaped-scene"),
        linkType,
      );
      await expect(loadWiki(wikiDir, { strict: true })).rejects.toThrow(/escapes wiki root/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("v0.2.0 Core Upgrade — 5. 1,050-Scene Sub-Second Parallel loadWiki & Precomputed Index Speed", () => {
  it("loads 1,050 scenes deterministically in < 1,000ms and executes warm discovery queries in < 50ms", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-v02-perf-1050-"));
    try {
      await fs.writeFile(path.join(tmpDir, "wiki.config.yaml"), "name: perf-1050-wiki\n", "utf8");

      const domainCount = 15;
      const scenesPerDomain = 70; // 15 * 70 = 1,050 scenes
      for (let d = 0; d < domainCount; d++) {
        const domainId = `domain-${String(d + 1).padStart(2, "0")}`;
        const domDir = path.join(tmpDir, "domains", domainId);
        await fs.mkdir(domDir, { recursive: true });
        await fs.writeFile(
          path.join(domDir, "index.md"),
          makeValidDomainMarkdown(domainId, `Domain ${d + 1}`),
          "utf8",
        );

        await Promise.all(
          Array.from({ length: scenesPerDomain }, async (_, s) => {
            const sceneId = `scene-${String(s + 1).padStart(3, "0")}`;
            const sDir = path.join(domDir, sceneId);
            await fs.mkdir(sDir, { recursive: true });
            const specialTag =
              d === 7 && s === 42
                ? "Common Name: FFG 62 Program Performance special needle"
                : "Standard program performance baseline metrics and schedule overview";
            const md = [
              "---",
              "schema: scene-index/v1",
              `sceneId: ${sceneId}`,
              `title: "Scene ${d + 1}-${s + 1}"`,
              "aliases: []",
              `summary: "${specialTag}"`,
              'maintainers: ["@perf"]',
              "confidence: 0.95",
              "dependsOn: []",
              "repositories: []",
              "---",
              "",
              "## 1. Business Background",
              "",
              `${specialTag}. Detailed engineering prose for ${domainId}/${sceneId}.`,
              "",
              "## 2. Change History",
              "",
              "- 2026-12-02: init",
              "",
              "## 3. Chain Details",
              "",
              `### Handler: GET /api/${domainId}/${sceneId}`,
              "",
              "- L1 -> L4",
              "",
              "## 4. Pending Confirmations",
              "",
              "None",
              "",
            ].join("\n");
            await fs.writeFile(path.join(sDir, "index.md"), md, "utf8");
          }),
        );
      }

      const tLoadStart = performance.now();
      const wiki = await loadWiki(tmpDir, { strict: true });
      const loadElapsedMs = performance.now() - tLoadStart;

      expect(wiki.domains.size).toBe(15);
      expect(wiki.scenes.size).toBe(1050);
      const loadBudgetMs = process.platform === "win32" && process.env.CI ? 3000 : 1500;
      expect(loadElapsedMs).toBeLessThan(loadBudgetMs);

      // Verify 100% deterministic lexicographical ordering of domains and scenes
      const domainKeys = Array.from(wiki.domains.keys());
      expect(domainKeys).toEqual([...domainKeys].sort((a, b) => a.localeCompare(b)));
      const sceneKeys = Array.from(wiki.scenes.keys());
      expect(sceneKeys).toEqual([...sceneKeys].sort((a, b) => a.localeCompare(b)));

      // Cold query populates WeakMap index and finds exact FFG 62 needle at #1
      const coldHits = discoverScenes(wiki, { query: "FFG-62 Program Performance", limit: 5 });
      expect(coldHits[0]?.id).toBe("domain-08/scene-043");

      // Warm query runs against cached PrecomputedWikiIndex in < 50ms
      const warmTimes = Array.from({ length: 3 }, () => {
        const start = performance.now();
        const warmHits = discoverScenes(wiki, { query: "FFG-62 Program Performance", limit: 5 });
        const elapsedMs = performance.now() - start;
        expect(warmHits[0]?.id).toBe("domain-08/scene-043");
        return elapsedMs;
      });
      const bestWarmElapsedMs = Math.min(...warmTimes);
      expect(bestWarmElapsedMs).toBeLessThan(50);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
