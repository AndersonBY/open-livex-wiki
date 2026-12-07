import { expect, it } from "vitest";
import {
  sourceHeader,
  verbatimSourceDoc,
  verifyEvidenceCitations,
  evaluateRouteCoverage,
  querySceneTableRows,
  rowsHeader,
  sourcePages,
  sourcePagesWithRawMap,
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
  ["First paragraph.\r\n", "First paragraph.\n", "First paragraph.\r\n", [1, 1]],
  ["x\t\r\n  A🙂B\r\n \ty", " \n A🙂B\n ", "\t\r\n  A🙂B\r\n \t", [1, 3]],
  ["line\nAn ofﬁce  note", "office note", "ofﬁce  note", [2, 2]],
  ["prefix\ncaf´  e listed", "café listed", "caf´  e listed", [2, 2]],
  [
    "First\nThe flow rate was 19 65 units today.",
    "The flow rate was 1965 units today.",
    "The flow rate was 19 65 units today.",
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

it.each([
  [
    "The signed receipt is nowhere in the archives.",
    "The signed receipt is now here in the archives.",
  ],
  ["Please resign the enclosed form today.", "Please re sign the enclosed form today."],
  ["The flow rate was measured today.", "The flow rate was mea sured today."],
])("preserves alphabetic word boundaries in %s", (whole, split) => {
  for (const normalizeWhitespace of [true, false]) {
    expect(findQuoteSpan(whole, split, { normalizeWhitespace })).toBeUndefined();
    expect(findQuoteSpan(split, whole, { normalizeWhitespace })).toBeUndefined();
  }
});

it("accepts split digits in either direction but requires the whole number", () => {
  const rest = " units appeared in the final ledger.";
  expect(findQuoteSpan("1965" + rest, "19 65" + rest)?.length).toBe(4 + rest.length);
  expect(findQuoteSpan("19 65" + rest, "9 65" + rest)).toBeUndefined();
  expect(findQuoteSpan("1 9 65" + rest, "965" + rest)).toBeUndefined();
});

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
    provenanceStatus: "verified_normalized",
    exactMatch: false,
    matchedSourceSha256: "a".repeat(64),
    matchedSourcePath: "manual.txt",
    matchedLocation: {
      kind: "source",
      carrier: "source",
      lineEnding: "preserve",
      charOffset: 8,
      length: 12,
      lineRange: [2, 2],
    },
  });
  expect(check("Meter ﬁtted.")).toMatchObject({
    valid: true,
    provenanceStatus: "verified_verbatim",
    exactMatch: true,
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
    exactMatch: true,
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
    exactMatch: false,
    provenanceStatus: "verified_normalized",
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
    exactMatch: true,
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
    matchedLocation: { kind: "scene_body", carrier: "scene_markdown", lineEnding: "preserve" },
  });
  expect(check("Service procedure")?.matchedSourceSha256).toBeUndefined();
});

it("maps strict and normalized single-page quotes to both LF and original CRLF offsets", () => {
  const doc = scene("manual", "Manual");
  const originalPages = ["🙂 title\nFirst observation.", "", "  page two\r\nWater rose 7 cm."];
  const original = originalPages.join("\f");
  const pages = originalPages.map((p) => p.trim().replaceAll("\r\n", "\n"));
  const rawMap = [
    { rawStart: 0, leadTrim: 0, cr: [] },
    { rawStart: original.indexOf("\f") + 1, leadTrim: 0, cr: [] },
    { rawStart: original.lastIndexOf("\f") + 1, leadTrim: 2, cr: [8] },
  ];
  const framed = (map: string) =>
    [
      "# Source Pages",
      `<!-- olw-page-lengths: ${JSON.stringify(pages.map((p) => p.length))} -->`,
      `<!-- olw-page-raw-map: ${map} -->`,
      "",
      ...pages.map((p, i) => `## Page ${i + 1} (p.${i + 1})\n\n${p}\n`),
    ]
      .join("\n")
      .replaceAll("\n", "\r\n");
  doc.frontmatter.anchors = [{ kind: "document", file: "manual.txt", pageRange: [1, 3] }];
  doc.details = [detail("pages", framed(JSON.stringify(rawMap)))];
  expect(sourcePagesWithRawMap(doc)).toEqual({ pages, rawMap });
  for (const normalizeWhitespace of [true, false]) {
    for (const [page, quote, originalText, charOffset] of [
      [1, pages[0]!, pages[0]!, 0],
      [1, "🙂 title\r\nFirst observation.", pages[0]!, 0],
      [3, "Water rose 7 cm.", "Water rose 7 cm.", 9],
      [3, "page two\r\nWater rose 7 cm.", "page two\r\nWater rose 7 cm.", 0],
      [3, pages[2]!, "page two\r\nWater rose 7 cm.", 0],
    ] as const) {
      const item = verifyEvidenceCitations([doc], [{ ref: doc.domainId + ":" + page, quote }], {
        normalizeWhitespace,
      }).results[0]!;
      const exactMatch = quote === originalText;
      if (!normalizeWhitespace && !exactMatch) {
        expect(item).toMatchObject({ valid: false, issues: ["unverified_quote"] });
        continue;
      }
      expect(item).toMatchObject({
        valid: true,
        exactMatch,
        provenanceStatus: exactMatch ? "verified_verbatim" : "verified_normalized",
        matchedLocation: {
          kind: "page",
          page,
          carrier: "pages_detail",
          lineEnding: "lf",
          charOffset,
          length: originalText.replaceAll("\r\n", "\n").length,
          rawPageCharOffset: originalPages[page - 1]!.indexOf(originalText),
          rawPageLength: originalText.length,
          rawSourceCharOffset: original.indexOf(originalText),
        },
      });
      const { rawSourceCharOffset, rawPageLength } = item.matchedLocation!;
      expect(original.slice(rawSourceCharOffset!, rawSourceCharOffset! + rawPageLength!)).toBe(
        originalText,
      );
    }
    for (const quote of ["page two\r", "\nWater rose"]) {
      const partial = verifyEvidenceCitations([doc], [{ sceneId: doc.id, quote }], {
        normalizeWhitespace,
      });
      if (normalizeWhitespace) {
        const expanded = quote.replace(/\r|\n/, "\r\n");
        expect(partial.results[0]).toMatchObject({
          valid: true,
          exactMatch: false,
          provenanceStatus: "verified_normalized",
          matchedLocation: {
            rawSourceCharOffset: original.indexOf(expanded),
            rawPageLength: expanded.length,
          },
        });
      } else {
        expect(partial.results[0]).toMatchObject({ valid: false, issues: ["unverified_quote"] });
      }
    }
    const crossPage = verifyEvidenceCitations(
      [doc],
      [{ sceneId: doc.id, quote: "observation.\n\npage two" }],
      { normalizeWhitespace },
    ).results[0];
    expect(crossPage).toMatchObject(
      normalizeWhitespace
        ? { valid: true, exactMatch: false, provenanceStatus: "verified_normalized" }
        : { valid: false, issues: ["unverified_quote"] },
    );
  }
  for (const map of [
    "[invalid]",
    "[]",
    JSON.stringify([rawMap[0], rawMap[1], { ...rawMap[2], cr: [0] }]),
    JSON.stringify([rawMap[0], rawMap[1], { ...rawMap[2], lead: " " }]),
    JSON.stringify([rawMap[0], rawMap[1], { ...rawMap[2], lead: " x" }]),
    JSON.stringify([rawMap[0], rawMap[1], { ...rawMap[2], trail: "x" }]),
    JSON.stringify([{ ...rawMap[0], trail: "  " }, rawMap[1], rawMap[2]]),
  ]) {
    doc.details = [detail("pages", framed(map))];
    expect(sourcePagesWithRawMap(doc)).toEqual({ pages });
    expect(sourcePages(doc)).toEqual(pages);
  }
});

it("prefers each verbatim occurrence to an earlier whitespace-equivalent passage", () => {
  const doc = scene("report", "Report");
  const quotes = ["The first team filed a report.", "The first  team filed a report."];
  const original = quotes.join("\r\n");
  doc.details = [detail("source", sourceHeader + original)];
  for (const quote of quotes)
    expect(verifyEvidenceCitations([doc], [{ sceneId: doc.id, quote }]).results[0]).toMatchObject({
      valid: true,
      exactMatch: true,
      provenanceStatus: "verified_verbatim",
      matchedLocation: { charOffset: original.indexOf(quote), length: quote.length },
    });
});

it.each([
  ["\r\nUnit.\nUnit.", "\nUnit.", 7, true],
  ["Intro.\r\nUnit.\nUnit.", "\nUnit.", 13, true],
  ["Intro.\nUnit.\r\nUnit.", "\nUnit.", 6, true],
  ["Intro.\r\nUnit.\r\nUnit.", "\nUnit.", 6, false],
  ["Unit.\r\nUnit.\rNext.", "Unit.\r", 7, true],
  ["Unit.\rNext. Unit.\r\nNext.", "Unit.\r", 0, true],
  ["Unit.\r\nNext.", "Unit.\r", 0, false],
] as const)("chooses complete line endings in %j for %j", (original, quote, start, exact) => {
  const doc = scene("sample", "Sample");
  const lead = original.slice(0, original.length - original.trimStart().length);
  const core = original.slice(lead.length);
  const page = core.replaceAll("\r\n", "\n");
  const cr = Array.from(core.matchAll(/\r\n/g), (match, index) => match.index - index);
  const map = [{ rawStart: 0, leadTrim: lead.length, lead, cr }];
  doc.frontmatter.anchors = [{ kind: "document", file: "sample.txt", pageRange: [1, 1] }];
  doc.details = [
    detail(
      "pages",
      `# Source Pages\n<!-- olw-page-lengths: [${page.length}] -->\n<!-- olw-page-raw-map: ${JSON.stringify(map)} -->\n\n## Page 1 (p.1)\n\n${page}\n`,
    ),
  ];
  for (const options of [{}, { normalizeWhitespace: false }]) {
    const result = verifyEvidenceCitations([doc], [{ ref: doc.domainId + ":1", quote }], options)
      .results[0];
    if (!exact && options.normalizeWhitespace === false) {
      expect(result).toMatchObject({ valid: false, issues: ["unverified_quote"] });
    } else {
      expect(result).toMatchObject({
        valid: true,
        exactMatch: exact,
        provenanceStatus: exact ? "verified_verbatim" : "verified_normalized",
        matchedLocation: {
          kind: "page",
          rawPageCharOffset: start,
          rawSourceCharOffset: start,
          rawPageLength: quote.length + Number(!exact),
        },
      });
    }
  }
});

it.each([
  ["First paragraph.", "", "\r\n", "First paragraph.\n", 18],
  ["A🙂B", "\r\n", "", "\nA🙂B", 6],
] as const)(
  "maps normalized page-edge whitespace around %s to the complete raw slice",
  (page, lead, trail, quote, length) => {
    const doc = scene("manual", "Manual");
    const map = [{ rawStart: 0, leadTrim: lead.length, lead, trail, cr: [] }];
    doc.frontmatter.anchors = [{ kind: "document", file: "manual.txt", pageRange: [1, 1] }];
    doc.details = [
      detail(
        "pages",
        [
          "# Source Pages",
          `<!-- olw-page-lengths: [${page.length}] -->`,
          `<!-- olw-page-raw-map: ${JSON.stringify(map)} -->`,
          "",
          "## Page 1 (p.1)",
          "",
          page,
          "",
        ].join("\n"),
      ),
    ];
    const check = (normalizeWhitespace: boolean) =>
      verifyEvidenceCitations([doc], [{ ref: doc.domainId + ":1", quote }], { normalizeWhitespace })
        .results[0]!;
    const normalized = check(true);
    expect(normalized).toMatchObject({
      valid: true,
      exactMatch: false,
      provenanceStatus: "verified_normalized",
      matchedLocation: {
        kind: "page",
        charOffset: 0,
        length: page.length,
        rawPageCharOffset: 0,
        rawPageLength: length,
      },
    });
    const raw = lead + page + trail;
    const { rawPageCharOffset, rawPageLength } = normalized.matchedLocation!;
    expect(raw.slice(rawPageCharOffset!, rawPageCharOffset! + rawPageLength!)).toBe(raw);
    expect(check(false)).toMatchObject({ valid: false, issues: ["unverified_quote"] });
  },
);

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
  expect(check("two lines")).toMatchObject({
    valid: true,
    exactMatch: false,
    provenanceStatus: "verified_normalized",
    matchedLocation: { kind: "row", lineEnding: "preserve", carrier: "rows_detail", rowNumber: 1 },
  });
  expect(check("Third,125,last")).toMatchObject({
    provenanceStatus: "verified_verbatim",
    exactMatch: true,
    matchedLocation: {
      kind: "row",
      carrier: "rows_detail",
      lineEnding: "preserve",
      rowNumber: 3,
      charOffset: 0,
      lineRange: [1, 1],
    },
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

it("verifies pinned visual raster anchors via mediaSha256 and fails closed on mismatch or tampering", () => {
  const mediaDigest = "a".repeat(64);
  const scannedDigest = "b".repeat(64);
  const doc = scene("audit", "Audit");
  doc.frontmatter.sources = [
    { source: "reports", path: "audit.pdf", sha256: "c".repeat(64), pageCount: 3 },
  ];
  doc.frontmatter.anchors = [
    { kind: "document", file: "audit.pdf", pageRange: [1, 3] },
    {
      kind: "figure",
      file: "audit.pdf",
      handle: "FIG-AUDIT-1",
      assetId: "page-2",
      pageRange: [2, 2],
      mediaPath: "domains/reports/audit/assets/page-2.png",
      mediaSha256: mediaDigest,
      scopeNote: "hybrid_page_with_unindexed_raster",
    },
    {
      kind: "figure",
      file: "audit.pdf",
      handle: "FIG-AUDIT-2",
      assetId: "page-3",
      pageRange: [3, 3],
      mediaPath: "domains/reports/audit/assets/page-3.png",
      mediaSha256: scannedDigest,
      scopeNote: "scanned_page_without_text_layer",
    },
  ];
  const p1 = "Cover narrative text.";
  const p2 = "Figure 1: Regional Subsidy Chart";
  const p3 = "";
  doc.details = [
    detail(
      "pages",
      [
        "# Source Pages",
        `<!-- olw-page-lengths: [${p1.length},${p2.length},${p3.length}] -->`,
        "",
        "## Page 1 (p.1)",
        "",
        p1,
        "",
        "## Page 2 (p.2)",
        "",
        p2,
        "",
        "## Page 3 (p.3)",
        "",
        p3,
        "",
      ].join("\n"),
    ),
  ];

  // Without mediaSha256, pixel-only text fails closed as page_unverified
  expect(
    verifyEvidenceCitations([doc], [{ ref: `${doc.id}#p2`, quote: "Scope: excludes $4.4M." }])
      .results[0],
  ).toMatchObject({
    valid: false,
    pageVerified: false,
    issues: ["page_unverified"],
  });

  // With matching mediaSha256 on a hybrid raster page, pixel-only quote verifies as verified_visual_anchor
  expect(
    verifyEvidenceCitations(
      [doc],
      [{ ref: `${doc.id}#p2`, quote: "Scope: excludes $4.4M.", mediaSha256: mediaDigest }],
    ).results[0],
  ).toMatchObject({
    valid: true,
    sceneVerified: true,
    pageVerified: true,
    provenanceStatus: "verified_visual_anchor",
    matchedSourcePath: "domains/reports/audit/assets/page-2.png",
    matchedSourceSha256: mediaDigest,
    matchedLocation: {
      kind: "visual_anchor",
      page: 2,
      mediaPath: "domains/reports/audit/assets/page-2.png",
      assetId: "page-2",
    },
  });

  // Verbatim text on the same hybrid page still yields verified_verbatim even when mediaSha256 is supplied
  expect(
    verifyEvidenceCitations([doc], [{ ref: `${doc.id}#p2`, quote: p2, mediaSha256: mediaDigest }])
      .results[0],
  ).toMatchObject({
    valid: true,
    exactMatch: true,
    provenanceStatus: "verified_verbatim",
    matchedLocation: { kind: "page", page: 2 },
  });

  // Scanned page without text layer verifies via handle + pinned mediaSha256
  expect(
    verifyEvidenceCitations(
      [doc],
      [{ handle: "FIG-AUDIT-2", quote: "Total Debt: $42M", mediaSha256: scannedDigest }],
    ).results[0],
  ).toMatchObject({
    valid: true,
    sceneVerified: true,
    pageVerified: true,
    provenanceStatus: "verified_visual_anchor",
    matchedSourceSha256: scannedDigest,
    matchedLocation: { kind: "visual_anchor", page: 3, assetId: "page-3" },
  });

  // Wrong digest, malformed digest, or non-raster text page fail closed
  for (const citation of [
    { ref: `${doc.id}#p2`, quote: "Scope: excludes $4.4M.", mediaSha256: "f".repeat(64) },
    { ref: `${doc.id}#p2`, quote: "Scope: excludes $4.4M.", mediaSha256: "not-a-sha256" },
    { ref: `${doc.id}#p1`, quote: "Fabricated pixel claim", mediaSha256: mediaDigest },
  ]) {
    expect(verifyEvidenceCitations([doc], [citation]).results[0]).toMatchObject({
      valid: false,
      issues: expect.arrayContaining(["conflicting_reference"]),
    });
  }

  // Tampered cached media anchor index must fail closed
  doc.tamperedMediaAnchorIndices = [1];
  expect(
    verifyEvidenceCitations(
      [doc],
      [{ ref: `${doc.id}#p2`, quote: "Scope: excludes $4.4M.", mediaSha256: mediaDigest }],
    ).results[0],
  ).toMatchObject({
    valid: false,
    pageVerified: false,
    issues: ["conflicting_reference"],
  });
});
