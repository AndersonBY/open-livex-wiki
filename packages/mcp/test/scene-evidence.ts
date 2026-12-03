import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { computeFileSha256 } from "@open-livex-wiki/core";
import { expect, it, vi } from "vitest";
import { computeWikiFingerprint, createWikiMcpServer } from "../src/index.js";
import { extractText } from "./response-text.js";

export function registerSceneEvidenceTests(
  fixture: () => { tmpRoot: string; wikiDir: string; reposDir: string },
) {
  it("supports single-envelope `read_scenes` batching, 0-hit recovery hints, `localPath` resolution, and upgraded server instructions", async () => {
    const { wikiDir, reposDir } = fixture();
    const prevReposEnv = process.env.OLW_REPOS_DIR;
    process.env.OLW_REPOS_DIR = reposDir;

    const server = createWikiMcpServer({ wikiDir });
    const client = new Client({ name: "mcp-v03-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 1. InitializeResult instructions include wiki-first rule, short keyword + claim-decomposed queries, catalog fast-path, and verbatim numeric/unit guardrail
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("Query Wiki BEFORE Grepping Code");
      expect(instructions).toContain("Short Keyword Queries");
      expect(instructions).toContain("Claim Decomposition");
      expect(instructions).toContain("AX-12 throughput");
      expect(instructions).toContain("AX-12 power draw");
      expect(instructions).toContain("BX-24 throughput");
      expect(instructions).toContain("Catalog Overview Fast-Path");
      expect(instructions).toContain("Verbatim Numeric/Unit Guardrail");
      expect(instructions).toContain("$250 million (2.5 亿美元)");
      expect(instructions).toContain("scopeNote");
      expect(instructions).toContain("Wiki Root:");

      // 2. 0-hit domain recovery inlines compact full domain list in 0 extra round-trips
      const zeroDomRes = await client.callTool({
        name: "discover_domains",
        arguments: { query: "nonexistent-quantum-torpedo-xyz" },
      });
      const zeroDomText = extractText(zeroDomRes);
      expect(zeroDomText).toContain('0 matches for "nonexistent-quantum-torpedo-xyz"');
      expect(zeroDomText).toContain("Available domains in this wiki");
      expect(zeroDomText).toContain("demo-growth");
      expect(zeroDomText).toContain("business-infrastructure");

      // 3. 0-hit scene recovery in a known domain inlines that domain's scene list
      const zeroSceneRes = await client.callTool({
        name: "discover_scenes",
        arguments: { domainId: "demo-growth", query: "nonexistent-feature-xyz" },
      });
      const zeroSceneText = extractText(zeroSceneRes);
      expect(zeroSceneText).toContain(
        '0 matches in domain "demo-growth" for "nonexistent-feature-xyz"',
      );
      expect(zeroSceneText).toContain("Scenes in this domain");
      expect(zeroSceneText).toContain("demo-growth/daily-check-in");
      expect(zeroSceneText).toContain("demo-growth/flash-coupon");

      // Context-aware Next step hint on non-empty discover_scenes
      const hitScenesRes = await client.callTool({
        name: "discover_scenes",
        arguments: { domainId: "demo-growth" },
      });
      expect(extractText(hitScenesRes)).toContain(
        "If answering a catalog/overview question, stop here.",
      );

      // 4. read_scene displays resolved POSIX localPath & explicit `Sibling Detail Docs: none`
      const singleReadRes = await client.callTool({
        name: "read_scene",
        arguments: { sceneId: "demo-growth/daily-check-in", detailLevel: "frontmatter" },
      });
      const singleReadText = extractText(singleReadRes);
      expect(singleReadText).toContain("localPath:");
      expect(singleReadText).toContain("demo-growth-service");
      expect(singleReadText).toContain("Sibling Detail Docs: none");

      // 5. read_scenes batches multiple scenes + infra inside a SINGLE <untrusted_wiki_content> envelope!
      const batchRes = await client.callTool({
        name: "read_scenes",
        arguments: {
          sceneIds: [
            "demo-growth/daily-check-in",
            "demo-growth/flash-coupon",
            "business-infrastructure/demo-config-sdk",
            "demo-growth/missing-scene-entry",
          ],
          detailLevel: "chains",
        },
      });
      expect(batchRes.isError).toBeFalsy();
      const batchText = extractText(batchRes);
      expect(batchText).toContain("Batch Scenes Included: 3/4");
      expect(batchText).toContain("Scene Statuses (4):");
      expect(batchText).toContain("- demo-growth/daily-check-in: status: full");
      expect(batchText).toContain("- demo-growth/missing-scene-entry: status: not_found");
      expect(batchText).toContain("Missing Scenes (1): demo-growth/missing-scene-entry");
      expect(batchText).toContain("WARNING [PENDING CONFIRMATIONS]");
      expect(batchText).toContain("# [1/3] Scene: demo-growth/daily-check-in");
      expect(batchText).toContain("# [2/3] Scene: demo-growth/flash-coupon");
      expect(batchText).toContain(
        "# [3/3] Infrastructure: business-infrastructure/demo-config-sdk",
      );
      expect(batchText).toContain("localPath:");
      expect((batchText.match(/<untrusted_wiki_content>/g) ?? []).length).toBe(1);
      expect((batchText.match(/<\/untrusted_wiki_content>/g) ?? []).length).toBe(1);

      // All-missing batch returns isError: true
      const allMissingRes = await client.callTool({
        name: "read_scenes",
        arguments: { sceneIds: ["demo-growth/nope-1", "demo-growth/nope-2"] },
      });
      expect(allMissingRes.isError).toBe(true);

      // 6. MCP resources/list, resources/templates/list, and livex://catalog succeed without -32601
      const resourcesList = await client.listResources();
      expect(resourcesList.resources.some((r) => r.uri === "livex://catalog")).toBe(true);
      const templatesList = await client.listResourceTemplates();
      expect(Array.isArray(templatesList.resourceTemplates)).toBe(true);
      const catalogRes = await client.readResource({ uri: "livex://catalog" });
      const catalogText =
        catalogRes.contents[0] && "text" in catalogRes.contents[0]
          ? catalogRes.contents[0].text
          : "";
      expect(catalogText).toContain("<untrusted_wiki_content>");
      expect(catalogText).toContain("demo-growth");

      // 7. analyze_diff_impact reports inline localPath= and changedFiles=[...]
      const diffImpactRes = await client.callTool({
        name: "analyze_diff_impact",
        arguments: {},
      });
      const diffImpactText = extractText(diffImpactRes);
      expect(diffImpactText).toContain("localPath=");
      expect(diffImpactText).toContain("changedFiles=[");
    } finally {
      if (prevReposEnv === undefined) {
        delete process.env.OLW_REPOS_DIR;
      } else {
        process.env.OLW_REPOS_DIR = prevReposEnv;
      }
      await client.close();
      await server.close();
    }
  });

  it("[Astra-18 & 11] reports honest per-scene statuses (truncated & omitted_by_budget) in `read_scenes` and surfaces `parseErrors` warnings", async () => {
    const { tmpRoot, wikiDir, reposDir } = fixture();
    const budgetWikiDir = path.join(tmpRoot, "wiki-budget-and-parse-test");
    await fs.cp(wikiDir, budgetWikiDir, { recursive: true });

    // Make Scene A (`demo-growth/daily-check-in`) large (~4,500 chars) so a 1,800-char budget truncates Scene A and omits Scene B
    const largeScenePath = path.join(
      budgetWikiDir,
      "domains",
      "demo-growth",
      "daily-check-in",
      "index.md",
    );
    const baseLarge = await fs.readFile(largeScenePath, "utf8");
    const extraChainLines = Array.from(
      { length: 70 },
      (_, idx) => `- Step ${idx + 1}: CheckinOrchestrator#verifyStep${idx + 1}(ctx, quotaWindow)`,
    ).join("\n");
    await fs.writeFile(largeScenePath, `${baseLarge}\n${extraChainLines}\n`, "utf8");

    const server = createWikiMcpServer({ wikiDir: budgetWikiDir, reposDir });
    const client = new Client({ name: "mcp-budget-test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 1. Scene A exceeds 1,800-char budget -> Scene A is `truncated`, Scene B is `omitted_by_budget`, Scene C is `not_found`
      const tightBatchRes = await client.callTool({
        name: "read_scenes",
        arguments: {
          sceneIds: [
            "demo-growth/daily-check-in",
            "demo-growth/flash-coupon",
            "demo-growth/nonexistent-scene",
          ],
          detailLevel: "full",
          maxChars: 1800,
        },
      });
      expect(tightBatchRes.isError).toBeFalsy();
      const tightText = extractText(tightBatchRes);
      expect(tightText.length).toBeLessThanOrEqual(1800);
      expect(tightText).toContain(
        "Batch Scenes Included: 1/3 (full=0, truncated=1, omitted_by_budget=1, not_found=1)",
      );
      expect(tightText).toContain("- demo-growth/daily-check-in: status: truncated");
      expect(tightText).toContain("- demo-growth/flash-coupon: status: omitted_by_budget");
      expect(tightText).toContain("- demo-growth/nonexistent-scene: status: not_found");
      expect(tightText).toContain("Omitted by Budget (1): demo-growth/flash-coupon");
      expect((tightText.match(/<untrusted_wiki_content>/g) ?? []).length).toBe(1);
      expect((tightText.match(/<\/untrusted_wiki_content>/g) ?? []).length).toBe(1);

      // 2. Budget large enough for Scene B (`flash-coupon`) in full, followed by large Scene A (`daily-check-in`) truncated, followed by Infra omitted
      const mixedBatchRes = await client.callTool({
        name: "read_scenes",
        arguments: {
          sceneIds: [
            "demo-growth/flash-coupon",
            "demo-growth/daily-check-in",
            "business-infrastructure/demo-config-sdk",
          ],
          detailLevel: "chains",
          maxChars: 3400,
        },
      });
      const mixedText = extractText(mixedBatchRes);
      expect(mixedText.length).toBeLessThanOrEqual(3400);
      expect(mixedText).toContain("- demo-growth/flash-coupon: status: full");
      expect(mixedText).toContain("- demo-growth/daily-check-in: status: truncated");
      expect(mixedText).toContain(
        "- business-infrastructure/demo-config-sdk: status: omitted_by_budget",
      );
      expect(mixedText).toContain("Batch Scenes Included: 2/3");

      // 3. Introduce a malformed scene Markdown file (`parseErrors.length > 0`) and verify warnings in `analyze_diff_impact` & `validate_wiki`
      const brokenDir = path.join(budgetWikiDir, "domains", "demo-growth", "broken-scene");
      await fs.mkdir(brokenDir, { recursive: true });
      await fs.writeFile(
        path.join(brokenDir, "index.md"),
        "---\nschema: scene-index/v1\nsceneId: [unclosed\n---\n# Broken\n",
        "utf8",
      );

      const brokenImpactRes = await client.callTool({
        name: "analyze_diff_impact",
        arguments: { reposDir },
      });
      const brokenImpactText = extractText(brokenImpactRes);
      expect(brokenImpactText).toContain("WARNING [INCOMPLETE WIKI]:");
      expect(brokenImpactText).toContain("broken-scene/index.md");

      const brokenValRes = await client.callTool({
        name: "validate_wiki",
        arguments: { strict: true },
      });
      const brokenValText = extractText(brokenValRes);
      expect(brokenValText).toContain("Validation Status: INVALID");
      expect(brokenValText).toContain("ParseErrors: 1");
      expect(brokenValText).toContain("WARNING [INCOMPLETE WIKI]:");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("supports v0.2.0 evaluate_route_coverage, multi-query discover_scenes, read_scene detailName, multimodal sources/anchors, and zero-read stat cache hits", async () => {
    const { tmpRoot } = fixture();
    const v02Root = path.join(tmpRoot, "v02-mcp-suite");
    const v02WikiDir = path.join(v02Root, "wiki");
    const corpusDir = path.join(v02Root, "corpus");
    await fs.mkdir(path.join(corpusDir, "naval"), { recursive: true });
    await fs.mkdir(path.join(v02WikiDir, "domains", "defense-programs", "ffg-62-frigate"), {
      recursive: true,
    });
    await fs.mkdir(path.join(v02WikiDir, "domains", "defense-programs", "ssbn-826-submarine"), {
      recursive: true,
    });

    const ffgFile = path.join(corpusDir, "naval", "GAO-25-FFG62.pdf");
    const ssbnFile = path.join(corpusDir, "naval", "GAO-25-SSBN826.pdf");
    await fs.writeFile(ffgFile, "Dummy PDF payload for FFG-62 Constellation frigate.\n", "utf8");
    await fs.writeFile(ssbnFile, "Dummy PDF payload for SSBN-826 Columbia submarine.\n", "utf8");
    const ffgSha = await computeFileSha256(ffgFile);
    const ssbnSha = await computeFileSha256(ssbnFile);

    await fs.writeFile(
      path.join(v02WikiDir, "wiki.config.yaml"),
      [
        "version: 1",
        "name: v02-corpus-wiki",
        "domainsDir: domains",
        "infrastructureDomains:",
        "  - business-infrastructure",
        "sources:",
        "  - source: naval-reports",
        "    localPath: ../corpus",
        "    description: GAO naval acquisition corpus",
      ].join("\n"),
      "utf8",
    );

    await fs.writeFile(
      path.join(v02WikiDir, "domains", "defense-programs", "index.md"),
      [
        "---",
        "schema: domain-index/v1",
        "domainId: defense-programs",
        "title: Defense Acquisition Programs",
        "aliases:",
        "  - naval-acquisition",
        "summary: Ship and submarine acquisition program baselines, schedules, and figures.",
        "maintainers:",
        "  - '@defense-maintainers'",
        "---",
        "",
        "## Domain Identity & Boundaries",
        "",
        "Covers FFG-62 and SSBN-826 acquisition reports.",
      ].join("\n"),
      "utf8",
    );

    await fs.writeFile(
      path.join(v02WikiDir, "domains", "defense-programs", "ffg-62-frigate", "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: ffg-62-frigate",
        "title: FFG-62 Constellation-Class Frigate",
        "aliases:",
        "  - FFG-62",
        "summary: Schedule, design stability, and cost baseline for FFG-62 lead ship.",
        "maintainers:",
        "  - '@defense-maintainers'",
        "confidence: 0.95",
        "dependsOn: []",
        "repositories: []",
        "sources:",
        "  - source: naval-reports",
        "    path: naval/GAO-25-FFG62.pdf",
        `    sha256: "${ffgSha}"`,
        "    pageCount: 24",
        "anchors:",
        "  - source: naval-reports",
        "    file: naval/GAO-25-FFG62.pdf",
        "    kind: section",
        '    sectionTitle: "2.1 Lead Ship Design Stability"',
        "    pageRange: [6, 9]",
        "  - source: naval-reports",
        "    file: naval/GAO-25-FFG62.pdf",
        "    kind: figure",
        "    handle: FIG-FFG-1",
        '    caption: "Schedule Variance"',
        "    assetId: img_ffg62_schedule_bar",
        '    sectionTitle: "2.1 Lead Ship Design Stability"',
        "    pageRange: [8, 8]",
        '    scopeNote: "Lead ship FFG-62 only; excludes follow-on hulls FFG-63..FFG-67"',
        "---",
        "",
        "## 1. Business Background",
        "Tracks FFG-62 structural design completion.",
        "",
        "## 2. Change History",
        "- 2026-02: Initial ingestion.",
        "",
        "## 3. Chain Details",
        "",
        "### Chain 1: Design Stability Assessment (pp.6-9)",
        "- Evaluates 3D functional design completion and `[FIG-FFG-1]` schedule slip.",
        "",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      "utf8",
    );

    // Sibling detail doc on ffg-62-frigate to verify matchedDetails + read_scene(detailName)
    await fs.writeFile(
      path.join(v02WikiDir, "domains", "defense-programs", "ffg-62-frigate", "hull-metrics.md"),
      [
        "# Hull Weight Growth Metrics",
        "",
        "Detailed hull weight margin breakdown for FFG-62 lead frigate:",
        "- Baseline displacement: 7,291 long tons.",
        "- Weight margin reserve: 8.4% under NAVSEA threshold.",
        "- Propulsion shafting & electric drive allowance: 612 long tons.",
        "- Combat system topside radar & VLS margin: 418 long tons.",
        "- Auxiliary piping & habitability growth reserve: 295 long tons.",
      ].join("\n"),
      "utf8",
    );

    await fs.writeFile(
      path.join(v02WikiDir, "domains", "defense-programs", "ssbn-826-submarine", "index.md"),
      [
        "---",
        "schema: scene-index/v1",
        "sceneId: ssbn-826-submarine",
        "title: SSBN-826 Columbia-Class Submarine",
        "aliases:",
        "  - SSBN-826",
        "summary: Propulsion module delivery and bow construction status for SSBN-826.",
        "maintainers:",
        "  - '@defense-maintainers'",
        "confidence: 0.92",
        "dependsOn: []",
        "repositories: []",
        "sources:",
        "  - source: naval-reports",
        "    path: naval/GAO-25-SSBN826.pdf",
        `    sha256: "${ssbnSha}"`,
        "    pageCount: 18",
        "anchors:",
        "  - source: naval-reports",
        "    file: naval/GAO-25-SSBN826.pdf",
        "    kind: section",
        '    sectionTitle: "3.4 Bow Module Schedule"',
        "    pageRange: [11, 14]",
        "---",
        "",
        "## 1. Business Background",
        "Tracks SSBN-826 District of Columbia construction.",
        "",
        "## 2. Change History",
        "- 2026-02: Initial ingestion.",
        "",
        "## 3. Chain Details",
        "",
        "### Chain 1: Bow Module Delivery (pp.11-14)",
        "- Monitors supplier outfitting and turbine generator integration.",
        "",
        "## 4. Pending Confirmations",
        "None",
      ].join("\n"),
      "utf8",
    );

    const server = createWikiMcpServer({ wikiDir: v02WikiDir });
    const client = new Client({ name: "mcp-v02-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 1. Multi-query RRF discover_scenes + matchedChains / matchedDetails / matchedAnchors / sources
      const multiDisc = await client.callTool({
        name: "discover_scenes",
        arguments: {
          queries: ["FFG 62 img_ffg62_schedule_bar weight margin", "SSBN 826 Bow Module"],
          limit: 5,
        },
      });
      const multiDiscText = extractText(multiDisc);
      expect(multiDiscText).toContain("defense-programs/ffg-62-frigate");
      expect(multiDiscText).toContain("defense-programs/ssbn-826-submarine");
      expect(multiDiscText).toContain("sources: naval-reports");
      expect(multiDiscText).toContain("matchedDetails: hull-metrics");
      expect(multiDiscText).toContain("matchedAnchors");
      expect(multiDiscText).toContain("[FIG-FFG-1]");
      expect(multiDiscText).toContain("assetId=img_ffg62_schedule_bar");
      expect(multiDiscText).toContain('caption="Schedule Variance"');
      expect(multiDiscText).toContain("p.8");
      expect(multiDiscText).toContain(
        'scopeNote="Lead ship FFG-62 only; excludes follow-on hulls FFG-63..FFG-67"',
      );

      // 2. read_scene renders Sources (with resolved localPath) + Anchors with deterministic handles
      const fullSceneRes = await client.callTool({
        name: "read_scene",
        arguments: {
          sceneId: "defense-programs/ffg-62-frigate",
          detailLevel: "frontmatter",
        },
      });
      const fullSceneText = extractText(fullSceneRes);
      expect(fullSceneText).toContain("Sources (1):");
      expect(fullSceneText).toContain("naval-reports:naval/GAO-25-FFG62.pdf");
      expect(fullSceneText).toContain("localPath:");
      expect(fullSceneText).toContain(
        "[defense-programs/ffg-62-frigate#SEC-1] naval-reports:naval/GAO-25-FFG62.pdf",
      );
      expect(fullSceneText).toContain("pp.6-9");
      expect(fullSceneText).toContain("[FIG-FFG-1] naval-reports:naval/GAO-25-FFG62.pdf");
      expect(fullSceneText).toContain("assetId=img_ffg62_schedule_bar");
      expect(fullSceneText).toContain('caption="Schedule Variance"');
      expect(fullSceneText).toContain(
        'scopeNote="Lead ship FFG-62 only; excludes follow-on hulls FFG-63..FFG-67"',
      );
      expect(fullSceneText).toContain("retain verbatim source figures and units");
      expect(fullSceneText).toContain("$250 million (2.5 亿美元)");

      // 3. read_scene detailName (with and without `.md`, missing error listing available details, truncation)
      const detailCleanRes = await client.callTool({
        name: "read_scene",
        arguments: {
          sceneId: "defense-programs/ffg-62-frigate",
          detailName: "hull-metrics.md",
        },
      });
      expect(detailCleanRes.isError).toBeFalsy();
      const detailCleanText = extractText(detailCleanRes);
      expect(detailCleanText).toContain(
        "# Detail Doc: defense-programs/ffg-62-frigate > hull-metrics",
      );
      expect(detailCleanText).toContain("<untrusted_wiki_content>");
      expect(detailCleanText).toContain("7,291 long tons");
      expect(detailCleanText).toContain("retain verbatim source figures and units");

      const detailTruncRes = await client.callTool({
        name: "read_scene",
        arguments: {
          sceneId: "defense-programs/ffg-62-frigate",
          detailName: "hull-metrics",
          maxChars: 650,
        },
      });
      const detailTruncText = extractText(detailTruncRes);
      expect(detailTruncText.length).toBeLessThanOrEqual(650);
      expect(detailTruncText).toContain("[TRUNCATED at maxChars=650");
      expect(detailTruncText).toContain("<untrusted_wiki_content>");
      expect(detailTruncText).toContain("</untrusted_wiki_content>");

      const detailMissingRes = await client.callTool({
        name: "read_scene",
        arguments: {
          sceneId: "defense-programs/ffg-62-frigate",
          detailName: "nonexistent-doc",
        },
      });
      expect(detailMissingRes.isError).toBe(true);
      const detailMissingText = extractText(detailMissingRes);
      expect(detailMissingText).toContain('Detail doc "nonexistent-doc" not found');
      expect(detailMissingText).toContain("Available detail docs (1): hull-metrics");

      // 4. evaluate_route_coverage: fast_path vs escalate_to_agent + tool schema guidance
      const listedV02Tools = await client.listTools();
      const coverageTool = listedV02Tools.tools.find((t) => t.name === "evaluate_route_coverage");
      expect(coverageTool?.description).toContain(
        "one focused sub-query per required claim/entity",
      );
      expect(coverageTool?.description).toContain("target-x-section");

      const fastCovRes = await client.callTool({
        name: "evaluate_route_coverage",
        arguments: {
          query: "What schedule figure is reported for FFG 62?",
          requireModality: ["figure", "section"],
        },
      });
      const fastCovText = extractText(fastCovRes);
      expect(fastCovText).toContain("Decision: fast_path");
      expect(fastCovText).toContain("Covered Targets (1): FFG 62");
      expect(fastCovText).toContain("[FIG-FFG-1]");
      expect(fastCovText).toContain("assetId=img_ffg62_schedule_bar");
      expect(fastCovText).toContain('caption="Schedule Variance"');
      expect(fastCovText).toContain("excludes follow-on hulls");
      expect(fastCovText).toContain("Action (fast_path):");
      expect(fastCovText).toContain("$250 million (2.5 亿美元)");

      const escalateMissingTarget = await client.callTool({
        name: "evaluate_route_coverage",
        arguments: {
          query: "Compare FFG-62 and DDG-51 Flight III radar schedule",
          queries: ["FFG-62", "DDG-51"],
          targets: ["FFG-62", "DDG-51"],
        },
      });
      const escalateTargetText = extractText(escalateMissingTarget);
      expect(escalateTargetText).toContain("Decision: escalate_to_agent");
      expect(escalateTargetText).toContain("Covered Targets (1): FFG-62");
      expect(escalateTargetText).toContain("Missing Targets (1): DDG-51");
      expect(escalateTargetText).toContain("Action (escalate_to_agent):");
      expect(escalateTargetText).toContain("verbatim source figures/units");

      const escalateMissingModality = await client.callTool({
        name: "evaluate_route_coverage",
        arguments: {
          query: "Show the propulsion bar chart figure for SSBN-826",
          targets: ["SSBN-826"],
          requireModality: ["figure"],
        },
      });
      const escalateModalityText = extractText(escalateMissingModality);
      expect(escalateModalityText).toContain("Decision: escalate_to_agent");
      expect(escalateModalityText).toContain("missing=[figure]");

      // 5. Stat-fingerprint cache hit performs ZERO fs.readFile calls on .md / wiki.config.yaml,
      //    and invalidates immediately when wiki.config.yaml is edited!
      const statsBeforeSpy = server.getCacheStats();
      const readFileSpy = vi.spyOn(fs, "readFile");
      try {
        await computeWikiFingerprint(v02WikiDir);
        await client.callTool({ name: "discover_domains", arguments: { limit: 5 } });
        expect(readFileSpy).not.toHaveBeenCalled();
        expect(server.getCacheStats().cacheHits).toBe(statsBeforeSpy.cacheHits + 1);
        expect(server.getCacheStats().loadCount).toBe(statsBeforeSpy.loadCount);
      } finally {
        readFileSpy.mockRestore();
      }

      // Edit wiki.config.yaml -> stat fingerprint changes -> reloads wiki
      const cfgPath = path.join(v02WikiDir, "wiki.config.yaml");
      const prevCfg = await fs.readFile(cfgPath, "utf8");
      await fs.writeFile(
        cfgPath,
        prevCfg.replace("name: v02-corpus-wiki", "name: v02-corpus-wiki-renamed"),
        "utf8",
      );
      const afterCfgEdit = await client.callTool({ name: "discover_domains", arguments: {} });
      expect(extractText(afterCfgEdit)).toContain("Wiki: v02-corpus-wiki-renamed");
      expect(server.getCacheStats().loadCount).toBe(statsBeforeSpy.loadCount + 1);
    } finally {
      await client.close();
      await server.close();
    }
  });
}
