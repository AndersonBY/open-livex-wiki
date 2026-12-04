import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { invokeCli } from "./cli-helpers.js";

export function registerIngestionTests(fixture: () => { tmpRoot: string }) {
  it("keeps reproduced page headings on their physical page and removes obsolete page details", async () => {
    const { tmpRoot } = fixture();
    const wiki = path.join(tmpRoot, "ledger-wiki");
    const inputs = path.join(tmpRoot, "ledger-inputs");
    const source = path.join(inputs, "ledger.txt");
    const pages = path.join(wiki, "domains", "warehouse", "ledger", "pages.md");
    expect((await invokeCli(["init", wiki, "--bare"])).exitCode).toBe(0);
    await fs.mkdir(inputs);
    const first = "# Ledger\n\n## Page 2 (p.2)\nArchived count.";
    const second = "Current count.";
    await fs.writeFile(source, `  ${first.replaceAll("\n", "\r\n")}  \f ${second} `);
    const ingest = () =>
      invokeCli(["ingest-docs", inputs, "--wiki", wiki, "--domain", "warehouse", "--force"]);
    expect((await ingest()).exitCode).toBe(0);
    const cr = Array.from(first.matchAll(/\n/g), (m) => m.index);
    const rawMap = [
      { rawStart: 0, leadTrim: 2, cr, lead: "  ", trail: "  " },
      { rawStart: first.length + cr.length + 5, leadTrim: 1, cr: [], lead: " ", trail: " " },
    ];
    const manifest = `<!-- olw-page-lengths: [${first.length},${second.length}] -->\n<!-- olw-page-raw-map: ${JSON.stringify(rawMap)} -->\n`;
    const detail = await fs.readFile(pages, "utf8");
    expect(detail).toBe(
      `# Source Pages\n${manifest}\n## Page 1 (p.1)\n\n${first}\n\n## Page 2 (p.2)\n\n${second}\n`,
    );
    const citations = [1, 2].map((page) => ({
      ref: `warehouse:${page}`,
      quote: "Archived count.",
    }));
    const result = await invokeCli([
      "verify-citations",
      "--wiki",
      wiki,
      "-c",
      JSON.stringify(citations),
      "--json",
    ]);
    expect(JSON.parse(result.stdout).results).toMatchObject([
      { valid: true, pageVerified: true },
      { issues: ["unverified_quote"], sceneVerified: true, pageVerified: false },
    ]);
    await fs.writeFile(source, second);
    expect((await ingest()).exitCode).toBe(0);
    await expect(fs.stat(pages)).rejects.toMatchObject({ code: "ENOENT" });

    await fs.writeFile(pages, detail.replace(manifest, ""));
    expect((await ingest()).exitCode).toBe(0);
    await expect(fs.stat(pages)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ingests JSON manifests (object & top-level array) and .md/.txt directories via `olw ingest-docs` and passes `olw validate --strict --check-anchors`", async () => {
    const { tmpRoot } = fixture();
    const ingestRoot = path.join(tmpRoot, "v02-ingest");
    const ingestWikiDir = path.join(ingestRoot, "wiki");
    const pdfCorpusDir = path.join(ingestRoot, "pdf-corpus");
    const textCorpusDir = path.join(ingestRoot, "text-corpus");
    await fs.mkdir(path.join(pdfCorpusDir, "reports"), { recursive: true });
    await fs.mkdir(path.join(textCorpusDir, "guides"), { recursive: true });

    // Bare init
    const initRes = await invokeCli(["init", ingestWikiDir, "--bare", "--name", "ingest-wiki"]);
    expect(initRes.exitCode).toBe(0);

    // Create corpus files on disk so real 64-char sha256 digests are computed & verified
    await fs.writeFile(
      path.join(pdfCorpusDir, "reports", "GAO-25-107569_FFG-62.pdf"),
      "Mock PDF bytes for GAO-25-107569 FFG-62 Constellation Frigate report.\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(pdfCorpusDir, "reports", "CRS-R44972_SSBN-826.pdf"),
      "Mock PDF bytes for CRS-R44972 SSBN-826 Columbia Submarine report.\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(pdfCorpusDir, "reports", "B52-RMP-Summary.pdf"),
      "Mock PDF bytes for B-52 Radar Modernization Program.\n",
      "utf8",
    );

    const manifestPath = path.join(ingestRoot, "naval-manifest.json");
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          source: "naval-pdf-corpus",
          localPath: "./pdf-corpus",
          documents: [
            {
              file: "reports/GAO-25-107569_FFG-62.pdf",
              sceneId: "ffg-62-report",
              title: "GAO-25-107569: FFG-62 Frigate Design Stability",
              summary: "Evaluates FFG-62 Constellation-class lead ship schedule and design margin.",
              aliases: ["Constellation Frigate"],
              pageCount: 32,
              sections: [
                {
                  title: "Lead Ship Functional Design",
                  pageRange: [5, 11],
                  summary: "Reviews 3D model completion across structural zones.",
                  tables: [
                    { assetId: "table-1", caption: "Annual Distribution", pageRange: [7, 7] },
                  ],
                  figures: [
                    {
                      handle: "FIG-FFG-SCHED",
                      caption: "  Schedule Variance  ",
                      assetId: "fig_ffg62_delivery_slip",
                      sectionTitle: "Lead Ship Functional Design",
                      pageRange: [8, 8],
                      scopeNote: "Lead ship FFG-62 only; excludes FFG-63 through FFG-67",
                    },
                  ],
                },
              ],
            },
            {
              file: "reports/CRS-R44972_SSBN-826.pdf",
              sceneId: "ssbn-826-report",
              title: "CRS-R44972: SSBN-826 Columbia Submarine Program",
              pageCount: 28,
              sections: [
                {
                  title: "Propulsion & Bow Construction",
                  pageRange: [10, 16],
                  summary: "Tracks bow module delivery and electric-drive motor testing.",
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    // Mode 1A: Object manifest
    const ingestManifestRes = await invokeCli([
      "ingest-docs",
      manifestPath,
      "--wiki",
      ingestWikiDir,
      "--domain",
      "defense-reports",
      "--maintainers",
      "@defense-owners",
      "--json",
    ]);
    expect(ingestManifestRes.exitCode).toBe(0);
    const ingestManifestJson = JSON.parse(ingestManifestRes.stdout) as {
      ok: boolean;
      mode: string;
      source: string;
      sourceRegistered: boolean;
      domainCreated: boolean;
      scenes: Array<{
        id: string;
        sha256?: string;
        aliases: string[];
        sectionCount: number;
        figureCount: number;
      }>;
    };
    expect(ingestManifestJson.ok).toBe(true);
    expect(ingestManifestJson.mode).toBe("manifest");
    expect(ingestManifestJson.source).toBe("naval-pdf-corpus");
    expect(ingestManifestJson.sourceRegistered).toBe(true);
    expect(ingestManifestJson.domainCreated).toBe(true);
    expect(ingestManifestJson.scenes).toHaveLength(2);
    expect(ingestManifestJson.scenes[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ingestManifestJson.scenes[0]?.aliases).toEqual(
      expect.arrayContaining(["Constellation Frigate", "GAO-25-107569", "FFG-62"]),
    );
    expect(ingestManifestJson.scenes[0]?.figureCount).toBe(1);

    // Mode 1B: Top-level array manifest located inside pdfCorpusDir
    const arrayManifestPath = path.join(pdfCorpusDir, "air-array-manifest.json");
    await fs.writeFile(
      arrayManifestPath,
      JSON.stringify([
        {
          file: "reports/B52-RMP-Summary.pdf",
          title: "B-52 Radar Modernization Program",
          pageCount: 14,
          sections: [{ title: "Flight Test Schedule", pageRange: [3, 7] }],
        },
      ]),
      "utf8",
    );
    const ingestArrayRes = await invokeCli([
      "ingest-docs",
      arrayManifestPath,
      "--wiki",
      ingestWikiDir,
      "--domain",
      "defense-reports",
      "--source",
      "naval-pdf-corpus",
      "--json",
    ]);
    expect(ingestArrayRes.exitCode).toBe(0);

    // Mode 2: Directory of .md and .txt documents
    await fs.writeFile(
      path.join(textCorpusDir, "guides", "ATP-7-100-Field-Guide.md"),
      [
        "# ATP 7-100.1 Operational Environment Guide",
        "",
        "Baseline doctrinal reference for brigade operational planning.",
        "",
        "## Electronic Warfare Architecture",
        "Details spectrum coordination.",
        "",
        "## Sustainment Logistics",
        "Details forward resupply.",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(
      path.join(textCorpusDir, "M-SHORAD-Overview.txt"),
      [
        "# M-SHORAD Air Defense Increment 1",
        "",
        "Stryker-mounted short-range air defense overview.",
        "",
        "## Sensor & Interceptor Suite",
        "Covers radar and Stinger/Hellfire integration.",
      ].join("\n"),
      "utf8",
    );

    const ingestDirRes = await invokeCli([
      "ingest-docs",
      textCorpusDir,
      "--wiki",
      ingestWikiDir,
      "--domain",
      "field-manuals",
      "--json",
    ]);
    expect(ingestDirRes.exitCode).toBe(0);
    const ingestDirJson = JSON.parse(ingestDirRes.stdout) as {
      ok: boolean;
      mode: string;
      source: string;
      scenes: Array<{ id: string; sha256?: string; sectionCount: number }>;
    };
    expect(ingestDirJson.ok).toBe(true);
    expect(ingestDirJson.mode).toBe("directory");
    expect(ingestDirJson.source).toBe("field-manuals-corpus");
    expect(ingestDirJson.scenes).toHaveLength(2);
    expect(ingestDirJson.scenes.every((s) => Boolean(s.sha256 && s.sha256.length === 64))).toBe(
      true,
    );

    // Validate strict + check-anchors across BOTH ingested domains and sources!
    const valRes = await invokeCli([
      "validate",
      "--wiki",
      ingestWikiDir,
      "--strict",
      "--check-anchors",
      "--json",
    ]);
    expect(valRes.exitCode).toBe(0);
    const valJson = JSON.parse(valRes.stdout) as {
      valid: boolean;
      errorCount: number;
      warningCount: number;
      sceneCount: number;
    };
    expect(valJson.valid).toBe(true);
    expect(valJson.errorCount).toBe(0);
    expect(valJson.warningCount).toBe(0);
    expect(valJson.sceneCount).toBe(5);

    // Add a sibling detail doc so `olw discover` also exercises matchedDetails alongside matchedAnchors/matchedChains
    await fs.writeFile(
      path.join(ingestWikiDir, "domains", "defense-reports", "ffg-62-report", "weight-table.md"),
      "# FFG-62 Weight Margin\n\nTracks hull displacement reserve for FFG-62.\n",
      "utf8",
    );

    // Test `olw discover --queries ... --limit ... --json` and human output
    const discJsonRes = await invokeCli([
      "discover",
      "--wiki",
      ingestWikiDir,
      "--domain",
      "defense-reports",
      "--queries",
      "FFG 62 fig_ffg62_delivery_slip displacement",
      "SSBN 826 Propulsion",
      "--limit",
      "2",
      "--json",
    ]);
    expect(discJsonRes.exitCode).toBe(0);
    const discJson = JSON.parse(discJsonRes.stdout) as {
      mode: string;
      limit: number;
      queries: string[];
      scenes: Array<{
        id: string;
        sources?: string[];
        matchedChains?: string[];
        matchedDetails?: string[];
        matchedAnchors?: Array<{
          handle?: string;
          assetId?: string;
          pageRange?: [number, number];
          scopeNote?: string;
        }>;
      }>;
    };
    expect(discJson.mode).toBe("scenes");
    expect(discJson.limit).toBe(2);
    expect(discJson.scenes.map((s) => s.id)).toEqual(
      expect.arrayContaining(["defense-reports/ffg-62-report", "defense-reports/ssbn-826-report"]),
    );
    const ffgHit = discJson.scenes.find((s) => s.id === "defense-reports/ffg-62-report");
    expect(ffgHit?.sources).toContain("naval-pdf-corpus");
    expect(ffgHit?.matchedDetails).toContain("weight-table");
    expect(ffgHit?.matchedAnchors?.some((a) => a.handle === "FIG-FFG-SCHED")).toBe(true);

    const discHumanRes = await invokeCli([
      "discover",
      "--wiki",
      ingestWikiDir,
      "--queries",
      "FFG 62 fig_ffg62_delivery_slip displacement",
      "--limit",
      "3",
    ]);
    expect(discHumanRes.exitCode).toBe(0);
    expect(discHumanRes.stdout).toContain("matchedDetails:");
    expect(discHumanRes.stdout).toContain("[FIG-FFG-SCHED]");
    expect(discHumanRes.stdout).toContain("assetId=fig_ffg62_delivery_slip");
    expect(discHumanRes.stdout).toContain('caption="Schedule Variance"');
    for (const [query, kind] of [
      ["Schedule Variance", "figure"],
      ["Annual Distribution", "table"],
    ] as const) {
      const lookup = await invokeCli([
        "discover",
        "--domain",
        "defense-reports",
        "--wiki",
        ingestWikiDir,
        "--query",
        query,
        "--json",
      ]);
      expect(JSON.parse(lookup.stdout).scenes[0].matchedAnchors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind, caption: query, label: expect.stringContaining(query) }),
        ]),
      );
    }

    // Test `olw coverage <query> --json` (fast_path vs escalate_to_agent) and human output
    const covFastRes = await invokeCli([
      "coverage",
      "What does the delivery slip figure show for FFG 62?",
      "--wiki",
      ingestWikiDir,
      "-m",
      "figure",
      "section",
      "--json",
    ]);
    expect(covFastRes.exitCode).toBe(0);
    const covFastJson = JSON.parse(covFastRes.stdout) as {
      ok: boolean;
      decision: string;
      coveredTargets: string[];
      missingTargets: string[];
      satisfiedModalities: string[];
      evidenceHandles: Array<{ handle: string; assetId?: string; scopeNote?: string }>;
    };
    expect(covFastJson.evidenceHandles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ handle: "FIG-FFG-SCHED", caption: "Schedule Variance" }),
        expect.objectContaining({ kind: "table", caption: "Annual Distribution" }),
      ]),
    );
    expect(covFastJson.ok).toBe(true);
    expect(covFastJson.decision).toBe("fast_path");
    expect(covFastJson.coveredTargets).toEqual(["FFG 62"]);
    expect(covFastJson.missingTargets).toEqual([]);
    expect(covFastJson.satisfiedModalities).toEqual(expect.arrayContaining(["figure", "section"]));
    expect(
      covFastJson.evidenceHandles.some(
        (h) =>
          h.handle === "FIG-FFG-SCHED" &&
          h.assetId === "fig_ffg62_delivery_slip" &&
          h.scopeNote?.includes("excludes FFG-63"),
      ),
    ).toBe(true);

    const covEscalateRes = await invokeCli([
      "coverage",
      "Compare FFG-62, SSBN-826, and CVN-80 schedules",
      "--wiki",
      ingestWikiDir,
      "--queries",
      "FFG-62",
      "SSBN-826",
      "CVN-80",
      "-t",
      "FFG-62",
      "SSBN-826",
      "CVN-80",
      "--json",
    ]);
    expect(covEscalateRes.exitCode).toBe(0);
    const covEscalateJson = JSON.parse(covEscalateRes.stdout) as {
      decision: string;
      coveredTargets: string[];
      missingTargets: string[];
    };
    expect(covEscalateJson.decision).toBe("escalate_to_agent");
    expect(covEscalateJson.coveredTargets).toEqual(["FFG-62", "SSBN-826"]);
    expect(covEscalateJson.missingTargets).toEqual(["CVN-80"]);

    const covHumanRes = await invokeCli([
      "coverage",
      "FFG 62 delivery figure",
      "--wiki",
      ingestWikiDir,
      "-m",
      "figure",
    ]);
    expect(covHumanRes.exitCode).toBe(0);
    expect(covHumanRes.stdout).toContain("FAST_PATH");
    expect(covHumanRes.stdout).toContain("[FIG-FFG-SCHED]");
    expect(covHumanRes.stdout).toContain('caption="Schedule Variance"');

    // Test updated `olw schema` examples for sources + multimodal figure/section anchors
    const schemaSceneRes = await invokeCli(["schema", "scene-index/v1"]);
    expect(schemaSceneRes.exitCode).toBe(0);
    expect(schemaSceneRes.stdout).toContain("sha256:");
    expect(schemaSceneRes.stdout).toContain("assetId:");
    expect(schemaSceneRes.stdout).toContain("pageRange:");
    expect(schemaSceneRes.stdout).toContain("scopeNote:");
  });
}
