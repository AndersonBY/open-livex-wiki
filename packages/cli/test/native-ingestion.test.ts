import { crc32, inflateSync } from "node:zlib";
import { encodePng } from "../src/commands/ingest-docs/png.js";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  discoverScenes,
  verifyEvidenceCitations,
  evaluateRouteCoverage,
  loadWiki,
  stringifySafeYaml,
} from "@open-livex-wiki/core";
import { expect, it, onTestFinished } from "vitest";
import {
  ingestDocs,
  parseIngestManifest,
  extractDocumentOutline,
} from "../src/commands/ingest-docs.js";
import { extractDocx } from "../src/commands/ingest-docs/docx-extractor.js";
import { png, docx, pdf } from "./native-fixtures.js";

async function setup() {
  const wiki = await fs.mkdtemp(path.join(os.tmpdir(), "olw-native-"));
  onTestFinished(() => fs.rm(wiki, { recursive: true, force: true }));
  const docs = path.join(wiki, "inputs");
  await fs.mkdir(docs);
  await fs.writeFile(path.join(wiki, "wiki.config.yaml"), "name: library\ndomainsDir: domains\n");
  const manifest = path.join(docs, "manifest.json");
  return {
    docs,
    wiki,
    manifest,
    run: (mode: "directory" | "manifest") =>
      ingestDocs(mode === "directory" ? docs : manifest, {
        wiki,
        domain: "library",
        confidence: "1",
      }),
  };
}

it("retains comparison operators and identifiers without repeating section prose", () => {
  const rule = "Stop when sample_count >= 12.";
  const outline = extractDocumentOutline(`# Procedure\n\n## Stop rule\n${rule}\n${rule}`);
  expect(outline.firstParagraph).toBe(rule);
  expect(outline.summary).toBe(`Stop rule: ${rule}`);
});

it("extracts physical PDF pages and escalates image-only evidence in both modes", async () => {
  const { docs, wiki, manifest, run } = await setup();
  await fs.writeFile(path.join(docs, "readings.pdf"), pdf(["First sample", "Second sample"]));
  await fs.writeFile(path.join(docs, "scan.pdf"), pdf([null]));
  await fs.writeFile(manifest, JSON.stringify([{ file: "scan.pdf" }, { file: "readings.pdf" }]));
  for (const mode of ["manifest", "directory"] as const) {
    const result = await run(mode);
    expect(result.warnings.join(" ")).toContain("0 extractable text characters");
    const loaded = await loadWiki(wiki);
    const readings = loaded.scenes.get("library/readings")!;
    expect(readings.frontmatter.sources?.[0]?.pageCount).toBe(2);
    expect(readings.details[0]?.raw).toContain("<!-- olw-page-lengths: [12,13] -->");
    expect(readings.details[0]?.raw).toContain("## Page 2 (p.2)\n\nSecond sample");
    expect(loaded.scenes.get("library/scan")?.hasPendingConfirmations).toBe(true);
    expect(evaluateRouteCoverage(loaded, { query: "scan" })).toMatchObject({
      requiresLivePixelInspection: true,
      decision: "escalate_to_agent",
    });
  }
});

it("preserves manual edges when refreshing metadata and never adopts an unmanaged scene", async () => {
  const { docs, wiki, manifest, run } = await setup();
  await fs.writeFile(path.join(docs, "manual.txt"), "Operator notes");
  await fs.writeFile(path.join(docs, "entry.txt"), "Inspection");
  await run("directory");
  const loaded = await loadWiki(wiki);
  const manual = loaded.scenes.get("library/manual")!;
  const entry = loaded.scenes.get("library/entry")!;
  delete manual.frontmatter.sources;
  entry.frontmatter.dependsOn = [manual.id];
  for (const scene of [manual, entry])
    await fs.writeFile(
      scene.filePath,
      `---\n${stringifySafeYaml(scene.frontmatter)}---\n${scene.content}`,
    );
  await fs.utimes(manual.filePath, 1, 1);
  const apply = async (summary: string) => {
    await fs.writeFile(
      manifest,
      JSON.stringify([
        { file: "manual.txt" },
        {
          file: "entry.txt",
          title: "Revised entry",
          sections: [{ title: "Maintenance", summary }],
        },
      ]),
    );
    const result = await run("manifest");
    expect(result.scenes.map((scene) => scene.status)).toEqual(["skipped_existing", "overwritten"]);
    expect(result.warnings.join(" ")).toContain("pass --force to overwrite");
    expect((await fs.stat(manual.filePath)).mtimeMs).toBe(1000);
    const refreshed = (await loadWiki(wiki)).scenes.get(entry.id)!;
    expect(refreshed.frontmatter.dependsOn).toEqual([manual.id]);
    expect(refreshed.chains[0]?.markdown).toContain(summary);
  };
  await apply("Check seals");
  await apply("Replace seals");
});

it.each([
  { mediaPath: "../media.png" },
  { mediaPath: "assets\\media.png" },
  { mediaSha256: "no digest" },
])("rejects invalid manifest media metadata %o", (fields) => {
  expect(() =>
    parseIngestManifest([
      {
        file: "document.docx",
        sections: [{ title: "Appendix", figures: [{ assetId: "plate", ...fields }] }],
      },
    ]),
  ).toThrow(/mediaPath|mediaSha256/);
});

it("extracts DOCX images and section evidence, repairs missing files, and rejects stale captions", async () => {
  const { docs, wiki, manifest, run } = await setup();
  const filename = path.join(docs, "sheet.docx");
  await fs.writeFile(filename, docx(png));
  expect(extractDocx(docx(png)).text).toContain("| Setting |\n| --- |\n| Cold |");
  await run("directory");
  const scene = async () => (await loadWiki(wiki)).scenes.get("library/workshop-notes")!;
  const first = await scene();
  const digest = createHash("sha256").update(png).digest("hex");
  const relative = "domains/library/workshop-notes/assets/view.png";
  const target = path.join(wiki, relative);
  expect(first.frontmatter.anchors?.at(-1)).toMatchObject({
    kind: "figure",
    sectionTitle: "Calibration",
    handle: "FIG-WORKSHOP-NOTES-1",
    mediaPath: relative,
    mediaSha256: digest,
  });
  expect(await fs.readFile(target)).toEqual(png);
  expect(first.frontmatter.summary).toContain("Calibration: Keep temperature < 30 & check α.");
  expect(first.chains[0]?.markdown).toContain("**Summary**: Keep temperature < 30 & check α.");
  const coverage = evaluateRouteCoverage(await loadWiki(wiki), { query: "Workshop Notes figure" });
  expect(coverage).toMatchObject({
    decision: "escalate_to_agent",
    requiresLivePixelInspection: true,
  });
  expect(coverage.evidenceHandles).toContainEqual(
    expect.objectContaining({ mediaPath: relative, mediaSha256: digest }),
  );
  await fs.unlink(target);
  expect((await run("directory")).scenes[0]?.status).toBe("overwritten");
  expect(await fs.readFile(target)).toEqual(png);
  const setManifest = (caption: string, mediaSha256?: string) =>
    fs.writeFile(
      manifest,
      JSON.stringify([
        {
          file: "sheet.docx",
          sections: [
            { title: "Calibration", figures: [{ assetId: "view.png", caption, mediaSha256 }] },
          ],
        },
      ]),
    );
  await setManifest("First caption");
  expect((await run("manifest")).scenes[0]?.status).toBe("overwritten");
  await setManifest("Second caption");
  expect((await run("manifest")).scenes[0]?.status).toBe("overwritten");
  expect((await scene()).frontmatter.anchors?.at(-1)?.caption).toBe("Second caption");
  await fs.utimes(first.filePath, 1, 1);
  expect((await run("manifest")).scenes[0]?.status).toBe("skipped_existing");
  expect((await fs.stat(first.filePath)).mtimeMs).toBe(1000);
  await fs.writeFile(filename, docx(Buffer.concat([png, Buffer.from("changed")])));
  expect((await run("manifest")).warnings.join(" ")).toContain("Media SHA-256 mismatch");
  expect((await scene()).frontmatter.anchors?.at(-1)?.caption).toBeUndefined();
  expect((await run("manifest")).scenes[0]?.status).toBe("skipped_existing");
  await setManifest("Unverified caption", digest);
  expect((await run("manifest")).warnings.join(" ")).toContain("Media SHA-256 mismatch");
  expect((await scene()).hasPendingConfirmations).toBe(true);
  await setManifest("Verified caption", (await scene()).frontmatter.anchors?.at(-1)?.mediaSha256);
  await run("manifest");
  expect((await scene()).hasPendingConfirmations).toBe(false);
});

it("upgrades legacy pagination once, tracks changed bytes, and preserves manual pages", async () => {
  const { docs, wiki, run } = await setup();
  const source = path.join(docs, "sample.txt");
  await fs.writeFile(source, "First\fSecond");
  await run("directory");
  const page = path.join(wiki, "domains/library/sample/pages.md"),
    index = path.join(path.dirname(page), "index.md");
  const framed = await fs.readFile(page, "utf8");
  const previous = (await loadWiki(wiki)).scenes.get("library/sample")!;
  delete previous.frontmatter.sources![0]!.ingestDigest;
  await fs.writeFile(
    index,
    `---\n${stringifySafeYaml(previous.frontmatter)}---\n${previous.content}`,
  );
  await fs.utimes(index, 1, 1);
  expect((await run("directory")).scenes[0]?.status).toBe("skipped_existing");
  expect((await fs.stat(index)).mtimeMs).toBe(1000);
  await fs.writeFile(page, framed.replace(/^<!-- olw-page-lengths:.*\n/m, ""));
  expect((await run("directory")).scenes[0]?.status).toBe("overwritten");
  expect(await fs.readFile(page, "utf8")).toBe(framed);
  await Promise.all([fs.utimes(page, 1, 1), fs.utimes(index, 1, 1)]);
  expect((await run("directory")).scenes[0]?.status).toBe("skipped_existing");
  expect((await fs.stat(page)).mtimeMs).toBe(1000);
  expect((await fs.stat(index)).mtimeMs).toBe(1000);
  await fs.writeFile(source, "Single page now");
  expect((await run("directory")).scenes[0]?.status).toBe("overwritten");
  await expect(fs.stat(page)).rejects.toMatchObject({ code: "ENOENT" });
  await fs.writeFile(page, "# Manual notes\n");
  await fs.writeFile(source, "Changed again");
  await run("directory");
  expect(await fs.readFile(page, "utf8")).toBe("# Manual notes\n");
});

it.each([
  ["csv", ","],
  ["tsv", "\t"],
])("summarizes %s headers but hashes bytes beyond the sample", async (ext, delimiter) => {
  const { docs, wiki, run } = await setup();
  const source = path.join(docs, `samples.${ext}`);
  const bytes = `"Region, code"${delimiter}Count\n${`A${delimiter}42\n`.repeat(220000)}`;
  await fs.writeFile(source, bytes);
  await run("directory");
  const scene = (await loadWiki(wiki)).scenes.get("library/samples")!;
  expect(scene.frontmatter.summary).toBe("Columns: Region, code, Count");
  expect(scene.frontmatter.sources?.[0]?.sha256).toBe(
    createHash("sha256").update(bytes).digest("hex"),
  );
  await fs.appendFile(source, "B");
  expect((await run("directory")).scenes[0]?.status).toBe("overwritten");
});

function inspectPng(bytes: Buffer) {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  const chunks = new Map<string, Buffer>();
  let end = 8;
  while (end < bytes.length) {
    const length = bytes.readUInt32BE(end);
    const name = bytes.toString("ascii", end + 4, end + 8);
    const payload = bytes.subarray(end + 8, end + 8 + length);
    expect(bytes.readUInt32BE(end + 8 + length)).toBe(
      crc32(bytes.subarray(end + 4, end + 8 + length)),
    );
    chunks.set(name, payload);
    end += length + 12;
  }
  expect(end).toBe(bytes.length);
  expect([...chunks.keys()]).toEqual(["IHDR", "IDAT", "IEND"]);
  expect(chunks.get("IEND")).toHaveLength(0);
  const header = chunks.get("IHDR")!;
  expect([...header.subarray(10)]).toEqual([0, 0, 0]);
  return {
    width: header.readUInt32BE(),
    height: header.readUInt32BE(4),
    depth: header[8],
    color: header[9],
    rows: [...inflateSync(chunks.get("IDAT")!)],
  };
}

it.each([
  {
    kind: 2,
    width: 1,
    color: 2,
    data: [12, 13, 14, 15, 16, 17],
    rows: [0, 12, 13, 14, 0, 15, 16, 17],
  },
  {
    kind: 3,
    width: 1,
    color: 6,
    data: [22, 23, 24, 25, 26, 27, 28, 29],
    rows: [0, 22, 23, 24, 25, 0, 26, 27, 28, 29],
  },
  { kind: undefined, width: 2, color: 0, data: [36, 37, 38, 39], rows: [0, 36, 37, 0, 38, 39] },
  { kind: 1, width: 3, color: 0, data: [160, 64], rows: [0, 255, 0, 255, 0, 0, 255, 0] },
  { kind: 1, width: 1, color: 0, data: [128, 0], rows: [0, 255, 0, 0] },
])(
  "encodes filtered PNG rows for kind $kind, width $width",
  ({ kind, width, color, data, rows }) => {
    expect(
      inspectPng(encodePng({ kind, width, height: 2, data: Uint8ClampedArray.from(data) })),
    ).toEqual({ width, height: 2, depth: 8, color, rows });
  },
);

it.each([
  { pages: ["Opening", null] },
  { pages: [null, "Closing"] },
  { pages: ["Opening", null, "Closing"] },
  { pages: ["Opening", "", "Closing"] },
  { pages: [null] },
  { pages: ["Opening", null, null] },
])("routes text, blank and raster pages independently in $pages", async ({ pages }) => {
  const { docs, wiki, run } = await setup();
  await fs.writeFile(path.join(docs, "register.pdf"), pdf(pages));
  const { warnings } = await run("directory");
  const loaded = await loadWiki(wiki);
  const scene = loaded.scenes.get("library/register")!;
  const figures = scene.frontmatter.anchors!.filter((a) => a.kind === "figure");
  expect(figures).toHaveLength(pages.filter((p) => p === null).length);
  expect(warnings.length > 0).toBe(pages.includes(null));
  expect(scene.hasPendingConfirmations).toBe(pages.every((p) => p === null));
  if (!scene.hasPendingConfirmations)
    expect(evaluateRouteCoverage(loaded, { query: "register" }).decision).toBe("fast_path");
  for (const [idx, text] of pages.entries()) {
    const p = idx + 1;
    const route = evaluateRouteCoverage(loaded, { query: `register page ${p}` });
    if (text !== null) {
      expect(route.decision, route.reasons.join(" ")).toBe("fast_path");
      expect(route.requiresLivePixelInspection).toBeFalsy();
      expect(route.evidenceHandles.filter((h) => h.mediaPath)).toEqual([]);
      continue;
    }
    const asset = `domains/library/register/assets/page-${p}.png`;
    const bytes = await fs.readFile(path.join(wiki, asset));
    expect(inspectPng(bytes)).toMatchObject({ width: 1, height: 1, depth: 8 });
    expect(route).toMatchObject({
      decision: "escalate_to_agent",
      requiresLivePixelInspection: true,
    });
    expect(route.evidenceHandles[0]).toMatchObject({
      mediaPath: asset,
      pageRange: [p, p],
      mediaSha256: createHash("sha256").update(bytes).digest("hex"),
      scopeNote: "scanned_page_without_text_layer",
    });
    expect(route.evidenceHandles.filter((h) => h.mediaPath)).toHaveLength(1);
  }
});

it("selects the largest decoded PDF XObject among inline and stored images", async () => {
  const { docs, wiki, run } = await setup();
  await fs.writeFile(path.join(docs, "plates.pdf"), pdf([null], [6, 3]));
  await run("directory");
  const bytes = await fs.readFile(path.join(wiki, "domains/library/plates/assets/page-1.png"));
  expect(inspectPng(bytes)).toMatchObject({ width: 6, height: 1 });
});

it("separates source prose from synthesized section prefixes on new and legacy outlines", async () => {
  const { docs, wiki, run } = await setup();
  const intro = "Field service circular. Issued copy for the municipal records office.";
  const quote =
    "Stormwater temporarily collects in planted depressions. Inspect the infiltration bed after 37 hours. The 18-hour pilot was withdrawn.";
  const extra = "Retain the signed inspection report for the next maintenance visit.";
  const body = [
    quote,
    ...Array.from({ length: 10 }, (_, n) => `Record ${n + 1}. ${extra}`),
    "End of recorded observations.",
  ].join("\n\n");
  await fs.writeFile(path.join(docs, "field.md"), `# Field\n\n${intro}\n\n## Decision\n\n${body}`);
  await run("directory");
  const scene = (await loadWiki(wiki)).scenes.get("library/field")!;
  expect(scene.frontmatter.summary).toContain(`${intro} Decision: ${quote}`);
  expect(scene.content).toContain(body);
  for (const legacy of [false, true]) {
    if (legacy) scene.content = scene.content.replace(intro, scene.frontmatter.summary);
    const check = (text: string) =>
      verifyEvidenceCitations([scene], [{ sceneId: scene.id, quote: text }]).results[0]!;
    for (const text of [intro, quote, "End of recorded observations."])
      expect(check(text).valid).toBe(true);
    for (const prefix of ["Decision: ", "Summary: ", "- **Summary**: "])
      expect(check(prefix + quote).issues).toContain("unverified_quote");
    expect(check("Generated by `olw ingest-docs`").issues).toContain("unverified_quote");
  }
});

it.each(["directory", "manifest"] as const)(
  "indexes delimited dimensions and preserves verbatim records in %s mode",
  async (mode) => {
    const { docs, wiki, manifest, run } = await setup();
    const files = ["season.csv", "inventory.tsv"];
    const headers = ["year", "district", "metric", "edition", "value", "note"];
    const firstRows: string[] = [];
    for (const name of files) {
      const d = name.endsWith("csv") ? "," : "\t";
      const row = [
        "2025",
        "Westfield",
        "deliveries",
        "actual",
        "149",
        '"pipe| and ""label"""',
      ].join(d);
      firstRows.push(row);
      await fs.writeFile(
        path.join(docs, name),
        [
          headers.join(d),
          row,
          ["2024", "Westfield", "deliveries", "draft", "235", '"first,\r\nsecond"'].join(d),
        ].join("\r\n") + "\r\n\r\n",
      );
    }
    await fs.writeFile(path.join(docs, "unrelated.txt"), "Bird migrations");
    await fs.writeFile(
      manifest,
      JSON.stringify([...files, "unrelated.txt"].map((file) => ({ file }))),
    );
    await run(mode);
    const loaded = await loadWiki(wiki);
    expect(
      discoverScenes(loaded, {
        query: "比较两份清单中 Westfield 区 2025 年 actual deliveries",
        limit: 2,
      })
        .map((s) => s.sceneId)
        .sort(),
    ).toEqual(["inventory", "season"]);
    for (const [index, name] of files.entries()) {
      const scene = loaded.scenes.get(`library/${path.parse(name).name}`)!;
      expect(scene.frontmatter.summary).toContain("year: 2025, 2024");
      expect(scene.frontmatter.summary).toContain("edition: actual, draft");
      expect(scene.frontmatter.summary).not.toContain("149");
      expect(scene.content).toContain(
        '| 2025 | Westfield | deliveries | actual | 149 | pipe\\| and "label" |',
      );
      expect(scene.content).toContain("first,<br>second");
      const row = firstRows[index]!;
      const rows = scene.details.find((d) => d.name === "rows")!;
      expect(rows.raw).toContain(row);
      const check = (quote: string) =>
        verifyEvidenceCitations(loaded, [{ sceneId: scene.id, quote }]).valid;
      expect(check(row)).toBe(true);
      expect(check(row.replace("149", "147"))).toBe(false);
      const table = evaluateRouteCoverage(loaded, { query: name }).evidenceHandles.find(
        (h) => h.sceneId === scene.id && h.kind === "table",
      )!;
      expect(verifyEvidenceCitations(loaded, [{ handle: table.handle, quote: row }]).valid).toBe(
        true,
      );
    }
    const detail = path.join(wiki, "domains/library/season/rows.md");
    await fs.writeFile(detail, "corrupt");
    expect((await run(mode)).scenes.find((s) => s.file === files[0])?.status).toBe("overwritten");
    expect(await fs.readFile(detail, "utf8")).toContain(firstRows[0]);
    await fs.writeFile(path.join(docs, files[0]!), "code,value\nA,12\fB,13");
    await run(mode);
    await expect(fs.stat(detail)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile(path.join(path.dirname(detail), "pages.md"), "utf8")).toContain(
      "## Page 2",
    );
  },
);

it.each([
  ["csv", ","],
  ["tsv", "\t"],
])("rejects truncated numeric cells in a short %s source row", async (ext, sep) => {
  const { docs, wiki, run } = await setup();
  await fs.writeFile(path.join(docs, `samples.${ext}`), `code${sep}value\nA${sep}125\n`);
  await run("directory");
  const loaded = await loadWiki(wiki);
  const check = (value: string) =>
    verifyEvidenceCitations(loaded, [{ sceneId: "library/samples", quote: `A${sep}${value}` }])
      .valid;
  expect(check("125")).toBe(true);
  expect(check("12")).toBe(false);
});
