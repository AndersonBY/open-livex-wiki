import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { evaluateRouteCoverage, loadWiki, stringifySafeYaml } from "@open-livex-wiki/core";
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
  await fs.writeFile(path.join(docs, "scan.pdf"), pdf([""]));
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
    handle: "FIG-1",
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
