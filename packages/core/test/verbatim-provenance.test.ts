import { expect, it } from "vitest";
import {
  sourceHeader,
  verbatimSourceDoc,
  verifyEvidenceCitations,
  evaluateRouteCoverage,
  querySceneTableRows,
  rowsHeader,
} from "../src/index.js";
import { findQuoteSpan } from "../src/citation-provenance.js";
import { corpus, scene } from "./discovery-fixture.js";

function detail(name: string, raw: string) {
  return {
    name,
    raw,
    content: raw,
    title: name,
    filePath: "",
    relativePath: name + ".md",
    frontmatter: {},
  };
}

it.each([
  ["  first\r\n  second\r\n", "first second", "first\r\n  second", [1, 2]],
  ["line\nAn ofﬁce  note", "office note", "ofﬁce  note", [2, 2]],
  ["prefix\ncaf´  e listed", "café listed", "caf´  e listed", [2, 2]],
  [
    "First\nThe flow rate was mea sured today.",
    "The flow rate was measured today.",
    "The flow rate was mea sured today.",
    [2, 2],
  ],
] as const)(
  "maps normalized text back to the precise raw span in %s",
  (raw, quote, original, lines) => {
    expect(findQuoteSpan(raw, quote)).toEqual({
      charOffset: raw.indexOf(original),
      length: original.length,
      lineRange: lines,
    });
    expect(findQuoteSpan(raw, quote, { normalizeWhitespace: false })).toBeUndefined();
  },
);

it("keeps source, page, anchor and derived evidence distinct", () => {
  const doc = scene(
    "manual",
    "Manual",
    "## 1. Business Background\n\nDerived text only.\n\n## 3. Chain Details",
  );
  doc.frontmatter.sources = [{ source: "archive", path: "manual.txt", sha256: "a".repeat(64) }];
  doc.frontmatter.summary = "Derived text only.";
  const framing = sourceHeader.replaceAll("\n", "\r\n");
  const text = "Header\r\nMeter ﬁtted.\r\n";
  doc.details = [detail("source", framing + text)];
  const check = (quote: string, handle?: string) =>
    verifyEvidenceCitations([doc], [{ sceneId: doc.id, quote, handle }]).results[0];
  expect(verbatimSourceDoc(doc)).toEqual({
    text,
    framing,
    file: "manual.txt",
    sha256: "a".repeat(64),
  });
  expect(check("Meter fitted.")).toMatchObject({
    valid: true,
    provenanceStatus: "verified_verbatim",
    matchedSourceSha256: "a".repeat(64),
    matchedSourcePath: "manual.txt",
    matchedLocation: { kind: "source", charOffset: 8, length: 12, lineRange: [2, 2] },
  });
  expect(check("Derived text only.")).toMatchObject({
    valid: false,
    sceneVerified: false,
    summaryOnlyMatch: true,
    provenanceStatus: "summary_only",
    issues: ["unverified_quote"],
  });
  doc.details = [detail("source", framing + text + "## Decision\n")];
  doc.frontmatter.anchors = [
    { kind: "figure", file: "manual.txt", handle: "FIG-1", sectionTitle: "Decision" },
  ];
  expect(check("Decision", "FIG-1")).toMatchObject({
    valid: true,
    provenanceStatus: "verified_verbatim",
    matchedSourceSha256: "a".repeat(64),
    matchedLocation: { kind: "source" },
  });
  doc.details = [
    detail(
      "pages",
      "# Source Pages\n<!-- olw-page-lengths: [9,24] -->\n\n## Page 1 (p.1)\n\nTop\nfirst\n\n## Page 2 (p.2)\n\nPlate interior\nlast\nmore\n",
    ),
  ];
  expect(check("first Plate")).toMatchObject({
    valid: true,
    matchedLocation: { kind: "page", page: 1, charOffset: 4, length: 11, lineRange: [2, 3] },
  });
  doc.frontmatter.anchors = [
    {
      kind: "figure",
      file: "plate.pdf",
      handle: "PANEL",
      sectionTitle: "Plate interior",
      caption: "External annotation 93",
      scopeNote: "At installation",
      pageRange: [2, 2],
    },
  ];
  expect(check("interior", "PANEL")).toMatchObject({
    valid: true,
    provenanceStatus: "verified_verbatim",
    matchedSourceSha256: "a".repeat(64),
    matchedLocation: { kind: "page", page: 2, charOffset: 6, length: 8, lineRange: [1, 1] },
  });
  doc.frontmatter.summary = "External annotation 93";
  for (const handle of ["PANEL", undefined]) {
    const item = check("External annotation 93", handle);
    expect(item).toMatchObject({
      valid: false,
      sceneVerified: false,
      anchorOnlyMatch: true,
      provenanceStatus: "anchor_metadata_only",
      matchedLocation: { kind: "anchor", page: 2, charOffset: 0, length: 22, lineRange: [1, 1] },
      issues: ["unverified_quote"],
    });
    expect(item?.matchedSourceSha256).toBeUndefined();
    expect(item?.summaryOnlyMatch).toBeUndefined();
  }
  expect(
    verifyEvidenceCitations([doc], [{ ref: "manual.txt", quote: "External annotation 93" }])
      .results[0],
  ).toMatchObject({ issues: ["filename_only_citation"], candidateSceneIds: [] });
  doc.frontmatter.anchors[0]!.scopeNote = "hybrid_page_with_unindexed_raster";
  doc.details.push(detail("source", sourceHeader + "Top\nfirst\nPlate interior\nlast\nmore"));
  expect(check("Top", "PANEL")?.valid).toBe(false);
  expect(check("last", "PANEL")?.matchedLocation).toMatchObject({ kind: "page", page: 2 });
  doc.details.push(detail("appendix", "Service procedure"));
  expect(check("Service procedure")).toMatchObject({
    valid: true,
    provenanceStatus: "verified_scene_body",
    matchedLocation: { kind: "scene_body" },
  });
  expect(check("Service procedure")?.matchedSourceSha256).toBeUndefined();
});

it("isolates manifest summaries without backing and preserves frozen directory citations", () => {
  const doc = scene("entry", "Entry");
  doc.frontmatter.summary = "Discovery wording.";
  const check = (quote: string) =>
    verifyEvidenceCitations([doc], [{ sceneId: doc.id, quote }]).results[0];
  for (const mode of ["JSON bookmark-outline manifest", "Document directory"]) {
    doc.content = [
      "## 1. Business Background",
      doc.frontmatter.summary,
      "- **Ingestion**: Generated by `olw ingest-docs` from a " + mode,
      "## 3. Chain Details",
      "### Section 1: Procedure",
      "- **Summary**: Discovery wording.",
      "",
      "Original paragraph.",
    ].join("\n");
    expect(check(doc.frontmatter.summary)).toMatchObject(
      mode === "Document directory"
        ? { valid: true, provenanceStatus: "verified_scene_body" }
        : { valid: false, provenanceStatus: "summary_only", issues: ["unverified_quote"] },
    );
    expect(check("Original paragraph.")).toMatchObject({
      valid: true,
      matchedLocation: {
        kind: "scene_body",
        charOffset: doc.content.indexOf("Original paragraph."),
      },
    });
  }
});

it("indexes multiline records, resolves columns and invalidates a changed detail", () => {
  const doc = scene("records", "Records");
  doc.details = [
    detail(
      "rows",
      rowsHeader +
        'Item,Value,2\r\nİtem,125,"two\nlines"\r\nOther,"İtem ""quoted""",\fThird,125,last',
    ),
  ];
  const read = (column?: string | number, query?: string) =>
    querySceneTableRows(doc, { column, query });
  expect(read("  vALue ", "İtem")?.matches.map((r) => r.rowNumber)).toEqual([2]);
  expect(read(2, '"quoted"')?.matches[0]?.rowNumber).toBe(2);
  expect(read("2")?.matches.map((r) => r.rowNumber)).toEqual([1, 3]);
  expect(read("03", "two lines")?.matches[0]?.cells[2]).toBe("two\nlines");
  expect(querySceneTableRows(doc, { query: "Third", rowRange: [1, 2] })?.matches).toEqual([]);
  expect(querySceneTableRows(doc, { query: "last", rowRange: [3, 3] })?.matchedCount).toBe(1);
  expect(read("four")).toMatchObject({
    unknownColumn: "four",
    matchedCount: 0,
    truncated: false,
    matches: [],
  });
  const check = (quote: string) =>
    verifyEvidenceCitations([doc], [{ sceneId: doc.id, quote }]).results[0];
  expect(check("Third,12")?.valid).toBe(false);
  expect(check("Third,125,last")).toMatchObject({
    matchedLocation: { kind: "row", rowNumber: 3, charOffset: 0, lineRange: [1, 1] },
  });
  expect(check("Item,Value,2")).toMatchObject({ matchedLocation: { kind: "row", rowNumber: 0 } });
  doc.details[0]!.raw = rowsHeader + 'Item,Value\nOther,"broken';
  expect(() => read()).toThrow(/Unclosed/);
  doc.details[0]!.raw = rowsHeader + 'Item,Value\nOther,a"b';
  expect(() => read()).toThrow(/Unexpected/);
  doc.details[0]!.raw = rowsHeader + "Item,Value\nOnly,1";
  expect(read()?.totalRows).toBe(1);
});

it("escalates tied visual candidates while retaining a uniquely named target", () => {
  const editions = ["alpha", "beta"].map((id) => {
    const doc = scene(id, id.toUpperCase(), "Instrument calibration diagram");
    doc.frontmatter.anchors = [
      { kind: "figure", file: id + ".pdf", caption: "Instrument calibration diagram" },
    ];
    return doc;
  });
  const wiki = corpus(...editions);
  const tied = evaluateRouteCoverage(wiki, {
    query: "instrument calibration diagram",
    requireModality: ["figure"],
  });
  expect(tied.ambiguousVisualSceneIds).toEqual(tied.matchedScenes.map((s) => s.id));
  expect(tied).toMatchObject({
    decision: "escalate_to_agent",
    reasons: expect.arrayContaining([expect.stringContaining("Ambiguous visual candidates")]),
  });
  expect(
    evaluateRouteCoverage(wiki, {
      query: "Alpha instrument calibration diagram",
      targets: ["ALPHA"],
    }).ambiguousVisualSceneIds,
  ).toBeUndefined();
});

it("preserves visual scene ties across sub-queries until a scene title matches", () => {
  const docs = ["Copper", "Silver"].map((title, i) => {
    const doc = scene(`plate-${i}`, title, "Instrument calibration diagram");
    doc.frontmatter.anchors = [{ kind: "figure", file: "plate.pdf", caption: doc.content }];
    return doc;
  });
  const wiki = corpus(...docs);
  const cover = (queries: string[]) =>
    evaluateRouteCoverage(wiki, { query: "show the figure", queries, topK: 2 });
  const tied = cover(["instrument", "calibration"]);
  expect(tied.ambiguousVisualSceneIds).toEqual(docs.map((doc) => doc.id));
  expect(tied.matchedScenes[0]!.score).toBe(tied.matchedScenes[1]!.score);
  const named = cover(["Copper", "calibration"]);
  expect(named.matchedScenes[0]?.matchedFields).toContain("title");
  expect(named.ambiguousVisualSceneIds).toBeUndefined();
});

it("requires original pixels and distinguishes a shared title word from a unique scene name", () => {
  const docs = ["North", "South", "West"].map((direction) => {
    const doc = scene(
      direction.toLowerCase(),
      direction + " station survey",
      "Diagram of the pier",
    );
    doc.frontmatter.anchors = [{ kind: "figure", file: "drawing.pdf", caption: doc.content }];
    return doc;
  });
  const wiki = corpus(...docs);
  const route = (query: string) => evaluateRouteCoverage(wiki, { query });
  const shared = route("Inspect the original survey image for the pier.");
  expect(shared.ambiguousVisualSceneIds?.sort()).toEqual(docs.map((d) => d.id).sort());
  expect(shared.decision).toBe("escalate_to_agent");
  const named = route("Inspect the original survey image for the north station.");
  expect(named.matchedScenes[0]?.id).toBe(docs[0]!.id);
  expect(named.ambiguousVisualSceneIds).toBeUndefined();
  for (const query of [
    "Inspect original image for signed reading.",
    "What do the east and west dials show in the original image?",
    "请核对原始图像",
  ]) {
    expect(route(query)).toMatchObject({
      requiresLivePixelInspection: true,
      requiredModalities: expect.arrayContaining(["figure"]),
    });
  }
  for (const query of ["Find the original image.", "Find the original survey image."]) {
    const result = route(query);
    expect(result.requiredModalities).toContain("figure");
    expect(result.requiresLivePixelInspection).toBeUndefined();
  }
  expect(route("Check raw pixels.").requiredModalities).not.toContain("figure");
  expect(route("Check raw pixels.").requiresLivePixelInspection).toBe(true);
  expect(route("What values appear on page 6?").requiresLivePixelInspection).toBeUndefined();
});
