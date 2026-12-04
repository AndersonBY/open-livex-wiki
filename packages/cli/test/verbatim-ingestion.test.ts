import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  loadWiki,
  sourceHeader,
  sourcePagesWithRawMap,
  verbatimSourceDoc,
  verifyEvidenceCitations,
} from "@open-livex-wiki/core";
import { MAX_INLINE_TEXT_BYTES } from "../src/commands/ingest-docs/prepare.js";
import { setup } from "./ingestion-workspace.js";
import { buildPaginatedDetailMarkdown } from "../src/commands/ingest-docs/documents.js";
import { invokeCli } from "./cli-helpers.js";
import { docx, png } from "./native-fixtures.js";
import { extractDocx } from "../src/commands/ingest-docs/docx-extractor.js";

it.each(["directory", "manifest"] as const)(
  "persists exact unpaginated text, title, offsets and hash in %s mode",
  async (mode) => {
    const { docs, wiki, manifest, run } = await setup();
    const file = "entry.markdown",
      summary = "A short retrieval description.",
      text = "# Instrument Notes\r\n\r\nOriginal observation.  \r\n";
    await fs.writeFile(path.join(docs, file), text);
    await fs.writeFile(manifest, JSON.stringify([{ file, summary }]));
    await run(mode);
    const doc = (await loadWiki(wiki)).scenes.get("library/instrument-notes")!;
    expect(doc.frontmatter.title).toBe("Instrument Notes");
    const source = verbatimSourceDoc(doc)!;
    expect(source.text).toBe(text);
    expect(doc.frontmatter.sources?.[0]?.pageCount).toBeUndefined();
    const citations = verifyEvidenceCitations(
      [doc],
      [
        { sceneId: doc.id, quote: "Original observation." },
        { sceneId: doc.id, ref: "library:1", quote: "Original observation." },
        { sceneId: doc.id, quote: summary },
      ],
    ).results;
    expect(citations[0]).toMatchObject({
      valid: true,
      matchedSourcePath: file,
      matchedSourceSha256: createHash("sha256").update(text).digest("hex"),
      matchedLocation: {
        kind: "source",
        charOffset: text.indexOf("Original"),
        length: 21,
        lineRange: [3, 3],
      },
    });
    expect(citations[1]?.issues).toEqual(["unknown_reference"]);
    if (mode === "manifest") {
      expect(doc.frontmatter.summary).toBe(summary);
      expect(doc.content).toContain(
        "Retrieval Summary (Derived — cite Verbatim Source for quotes)",
      );
      expect(citations[2]).toMatchObject({
        valid: false,
        summaryOnlyMatch: true,
        provenanceStatus: "summary_only",
      });
    }
    const detail = path.join(path.dirname(doc.filePath), "source.md");
    await fs.unlink(detail);
    await run(mode);
    expect(await fs.readFile(detail, "utf8")).toBe(sourceHeader + text);
    await fs.writeFile(detail, "# Manual annotations\n");
    expect((await run(mode)).warnings.join(" ")).toContain("Preserved manual source.md");
    expect(await fs.readFile(detail, "utf8")).toBe("# Manual annotations\n");
  },
);

it("emits the original LF framing for clean pages and maps empty or mixed-ending pages", async () => {
  expect(buildPaginatedDetailMarkdown(["one", "two"])).toBe(
    "# Source Pages\n<!-- olw-page-lengths: [3,3] -->\n\n## Page 1 (p.1)\n\none\n\n## Page 2 (p.2)\n\ntwo\n",
  );
  const { docs, wiki, run } = await setup();
  const input = [" \r\n", " 𠮷\r\r\nA\r\nB\nC "];
  await fs.writeFile(path.join(docs, "offsets.txt"), input.join("\f"));
  const { scenes } = await run("directory");
  const doc = (await loadWiki(wiki)).scenes.get(scenes[0]!.id)!;
  expect(sourcePagesWithRawMap(doc)).toEqual({
    pages: ["", "𠮷\r\nA\nB\nC"],
    rawMap: [
      { rawStart: 0, leadTrim: 3, cr: [], lead: " \r\n" },
      { rawStart: 4, leadTrim: 1, cr: [3, 5], lead: " ", trail: " " },
    ],
  });
  const check = (quote: string) =>
    verifyEvidenceCitations([doc], [{ sceneId: doc.id, ref: "library:2", quote }], {
      normalizeWhitespace: false,
    }).results[0];
  expect(check("A\r\nB")).toMatchObject({
    valid: true,
    exactMatch: true,
    matchedLocation: { charOffset: 4, rawPageCharOffset: 6, rawPageLength: 4 },
  });
  expect(check("\nA\r\nB")?.valid).toBe(false);
});

it("upgrades legacy page framing on re-ingest and grounds quotes spanning trimmed margins", async () => {
  const { docs, wiki, run } = await setup();
  const first = "A🙂B\nWater rose 7 cm.";
  const second = "\r\nA🙂B\r\nWater rose 7 cm.\r\n";
  const original = first + "\f" + second;
  await fs.writeFile(path.join(docs, "ledger.txt"), original);
  const { scenes } = await run("directory");
  const id = scenes[0]!.id;
  const dir = path.dirname(path.join(wiki, scenes[0]!.relativePath));
  const pagesPath = path.join(dir, "pages.md");
  const framed = await fs.readFile(pagesPath, "utf8");
  const doc = (await loadWiki(wiki)).scenes.get(id)!;
  const rawMap = sourcePagesWithRawMap(doc)!.rawMap!;
  const legacy = rawMap.map(({ rawStart, leadTrim, cr }) => ({
    rawStart,
    leadTrim,
    cr,
  }));
  await fs.writeFile(pagesPath, framed.replace(JSON.stringify(rawMap), JSON.stringify(legacy)));
  expect((await run("directory")).scenes[0]?.status).toBe("overwritten");
  expect(await fs.readFile(pagesPath, "utf8")).toBe(framed);
  expect((await run("directory")).scenes[0]?.status).toBe("skipped_existing");

  const upgraded = (await loadWiki(wiki)).scenes.get(id)!;
  for (const options of [{}, { normalizeWhitespace: false }])
    for (const ref of [undefined, "library:2"])
      for (const quote of ["\r\nA🙂B", "Water rose 7 cm.\r\n", second]) {
        const hit = verifyEvidenceCitations([upgraded], [{ sceneId: id, ref, quote }], options)
          .results[0];
        const projected = quote.trim().replaceAll("\r\n", "\n");
        expect(hit).toMatchObject({
          valid: true,
          exactMatch: true,
          provenanceStatus: "verified_verbatim",
          matchedLocation: {
            page: 2,
            charOffset: first.indexOf(projected),
            length: projected.length,
            rawPageCharOffset: second.indexOf(quote),
            rawPageLength: quote.length,
            rawSourceCharOffset: original.indexOf(quote),
          },
        });
      }
});

it("round-trips UTF-16 offsets from CLI citations into the paginated input file", async () => {
  const { docs, wiki, run } = await setup();
  const raw = "𠮷 introduction\r\n\f  page two\r\nWater rose 7 cm.\r\n\f   ";
  const quote = "page two\r\nWater rose 7 cm.";
  await fs.writeFile(path.join(docs, "observations.txt"), raw);
  await run("directory");
  const res = await invokeCli([
    "verify-citations",
    "--wiki",
    wiki,
    "-c",
    JSON.stringify([{ ref: "library:2", quote }]),
    "--no-normalize-whitespace",
    "--json",
  ]);
  expect(res.exitCode).toBe(0);
  const [item] = JSON.parse(res.stdout).results;
  expect(item).toMatchObject({
    valid: true,
    exactMatch: true,
    provenanceStatus: "verified_verbatim",
    matchedLocation: {
      kind: "page",
      carrier: "pages_detail",
      lineEnding: "lf",
      page: 2,
      charOffset: 0,
      length: 25,
      rawPageCharOffset: 2,
      rawPageLength: 26,
      rawSourceCharOffset: raw.indexOf(quote),
    },
  });
  const { rawSourceCharOffset, rawPageLength } = item.matchedLocation;
  expect(raw.slice(rawSourceCharOffset, rawSourceCharOffset + rawPageLength)).toBe(quote);
});

it("links source-only references and preserves DOCX text alongside a supplied outline", async () => {
  const { docs, wiki, manifest, run } = await setup();
  const bytes = docx(png);
  await fs.writeFile(path.join(docs, "procedure.docx"), bytes);
  for (const file of ["entry.txt", "companion.txt"])
    await fs.writeFile(path.join(docs, file), "Related entry QA-352.");
  await fs.writeFile(
    manifest,
    JSON.stringify(
      ["procedure.docx", "entry.txt", "companion.txt"].map((file) => ({
        file,
        summary: "Retrieval note",
        sections: [{ title: "Measurement", summary: "Outline note" }],
      })),
    ),
  );
  await run("manifest");
  const w = await loadWiki(wiki);
  const procedure = w.scenes.get("library/workshop-notes")!;
  expect(verbatimSourceDoc(procedure)?.text).toBe(extractDocx(bytes).text);
  expect(procedure.frontmatter.sources?.[0]?.pageCount).toBeUndefined();
  expect(w.scenes.get("library/companion")?.frontmatter.dependsOn).toContain("library/entry");
});

it.each(["directory", "manifest"] as const)(
  "hashes and flags oversized text in %s mode",
  async (mode) => {
    const { docs, wiki, manifest, run } = await setup();
    const file = "large.txt",
      source = path.join(docs, file);
    await fs.writeFile(source, "# Field Notes\n\nSample only.\n");
    await fs.truncate(source, MAX_INLINE_TEXT_BYTES + 1);
    await fs.writeFile(manifest, JSON.stringify([{ file, summary: "Discovery only." }]));
    const result = await run(mode);
    expect(result.warnings).toContainEqual(expect.stringContaining("verbatim source.md omitted"));
    const doc = (await loadWiki(wiki)).scenes.get("library/field-notes")!;
    expect(doc.frontmatter.title).toBe("Field Notes");
    expect(doc.pendingItems.join(" ")).toContain("before certifying quotes");
    expect(doc.frontmatter.sources?.[0]?.sha256).toBe(
      createHash("sha256")
        .update(await fs.readFile(source))
        .digest("hex"),
    );
    expect(verbatimSourceDoc(doc)).toBeUndefined();
    expect(verifyEvidenceCitations([doc], [{ sceneId: doc.id, quote: "Sample only." }]).valid).toBe(
      false,
    );
  },
);

it("exposes catalog projections and named-column filtering through the CLI", async () => {
  const { docs, wiki, run } = await setup();
  await fs.writeFile(path.join(docs, "records.csv"), "Place,Status\nWest,Open\nOpen,Closed\n");
  await run("directory");
  const cli = (...args: string[]) => invokeCli([...args, "--wiki", wiki]);
  const line = await cli("discover", "--catalog");
  expect(line.stdout).toMatch(
    /- library\/records \| .+ \| file=records.csv \| aliases=.* \| figures=0 \| rows=yes/,
  );
  const catalog = JSON.parse((await cli("discover", "--catalog", "--json")).stdout);
  expect(catalog).not.toHaveProperty("scenes");
  expect(catalog).toMatchObject({
    view: "catalog",
    limit: 500,
    catalog: [{ id: "library/records", file: "records.csv", rows: true }],
  });
  expect((await cli("discover", "--catalog", "--limit", "501")).exitCode).toBe(1);
  const read = await cli(
    "rows",
    "library/records",
    "--column",
    "status",
    "--query",
    "open",
    "--json",
  );
  expect(JSON.parse(read.stdout)).toMatchObject({ matchedCount: 1, matches: [{ rowNumber: 1 }] });
  expect((await cli("rows", "library/records", "--column", "missing")).stdout).toContain(
    'Unknown column "missing". Available columns: Place, Status',
  );
});
