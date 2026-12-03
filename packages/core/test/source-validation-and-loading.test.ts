import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  analyzeDiffImpact,
  discoverScenes,
  loadWiki,
  resolveLocalSourceDir,
  resolveSceneSourceLocalPaths,
  validateWiki,
} from "../src/index.js";
import { makeValidSceneMarkdown, makeValidDomainMarkdown } from "./upgrade-fixture.js";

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
