import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  loadWiki,
  sourceHeader,
  verbatimSourceDoc,
  verifyEvidenceCitations,
} from "@open-livex-wiki/core";
import { MAX_INLINE_TEXT_BYTES } from "../src/commands/ingest-docs/prepare.js";
import { setup } from "./ingestion-workspace.js";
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
