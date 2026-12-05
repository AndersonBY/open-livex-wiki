import { expect, it } from "vitest";
import { verifyEvidenceCitations } from "../src/browser.js";
import { corpus, scene } from "./discovery-fixture.js";

function report() {
  const doc = scene(
    "ledger",
    "Ledger",
    "General unpaginated prose.\nOpening totals.\nClosing totals.",
  );
  doc.frontmatter.sources = [{ source: "archive", path: "Ledger.pdf", pageCount: 9 }];
  doc.frontmatter.anchors = [
    { kind: "document", file: "Ledger.pdf", pageRange: [1, 9], handle: "DOC-1" },
    {
      kind: "figure",
      file: "Ledger.pdf",
      pageRange: [2, 2],
      caption: "Opening totals.",
      handle: "FIG-2",
    },
    {
      kind: "figure",
      file: "Ledger.pdf",
      pageRange: [9, 9],
      caption: "Closing totals.",
      handle: "FIG-9",
    },
    {
      kind: "section",
      file: "Ledger.pdf",
      pageRange: [2, 2],
      sectionTitle: "Notes",
      handle: "SEC-2",
    },
  ];
  doc.chains = [
    { id: "notes", title: "Notes (p.2)", markdown: "Local passage.\n- Foreign line (p.9)" },
  ];
  return doc;
}

it("binds quotes to individual pages, assets and explicitly attributed chain prose", () => {
  const w = corpus(report());
  const result = verifyEvidenceCitations(w, [
    { ref: "library:02", quote: "Opening totals." },
    { ref: "library:9", quote: "Closing totals." },
    { ref: "library:2", quote: "Closing totals." },
    { ref: "library:9", quote: "Opening totals." },
    { ref: "[FIG-2]", quote: "Closing totals." },
    { ref: "library:2", quote: "General unpaginated" },
    { ref: "library:2", quote: "Local passage." },
    { handle: "SEC-2", quote: "Local passage." },
    { handle: "SEC-2", quote: "Foreign line" },
    { ref: "library:2", quote: "no such quote" },
    { handle: "DOC-1", quote: "Opening totals." },
  ]);
  expect(result.results.map((r) => [r.issues, r.sceneVerified, r.pageVerified])).toEqual([
    [[], true, true],
    [[], true, true],
    [["unverified_quote"], true, false],
    [["unverified_quote"], true, false],
    [["unverified_quote"], false, false],
    [["page_unverified"], true, false],
    [[], true, true],
    [[], true, true],
    [["unverified_quote"], false, false],
    [["unverified_quote"], false, false],
    [["unverified_quote"], false, false],
  ]);
});

it("checks each field and rejects ambiguous or incompatible references", () => {
  const another = scene("another", "Other");
  another.frontmatter.anchors = [{ file: "Other.pdf" }];
  const w = corpus(report(), another);
  const result = verifyEvidenceCitations(
    w,
    [
      { ref: "library:9", handle: "FIG-2" },
      { ref: "library:2", handle: "FIG-99" },
      { ref: "library:2 / library:9" },
      { ref: "library:9 or library:8" },
      { ref: "FIG-2 and [FIG-9]" },
      { ref: "library:2 [FIG-9]" },
      { ref: "library:2 library/another" },
      { sceneId: "library:2", ref: "library:9" },
      { handle: "FIG-2", ref: "[FIG-9]" },
      { sceneId: "bad", ref: "library:2" },
      { handle: "FIG-2", ref: "Other.pdf" },
      { handle: "FIG-2", ref: "Missing.pdf" },
      { sceneId: another.id, ref: "library:2" },
    ],
    { requireQuote: false },
  );
  expect(result.results.map((r) => r.issues)).toEqual([
    ["conflicting_reference"],
    ["unknown_reference"],
    ["ambiguous_reference"],
    ["ambiguous_reference"],
    ["ambiguous_reference"],
    ["ambiguous_reference"],
    ["ambiguous_reference"],
    ["conflicting_reference"],
    ["conflicting_reference"],
    ["unknown_reference"],
    ["conflicting_reference"],
    ["unknown_reference"],
    ["conflicting_reference"],
  ]);
});

it("preserves delivery and required groups at page and handle granularity", () => {
  const doc = report(),
    w = corpus(doc);
  const result = verifyEvidenceCitations(
    w,
    [
      { handle: "FIG-2", quote: "Opening totals." },
      { ref: "library:9", quote: "Closing totals." },
      { ref: doc.id, quote: "Opening totals." },
      { ref: "library:2", quote: "General unpaginated" },
    ],
    {
      allowedSceneIds: ["library:2"],
      requiredSceneGroups: [["library:2"], ["library:9"], ["[FIG-2]"], ["FIG-9"]],
    },
  );
  expect(result.results.map((r) => r.issues)).toEqual([
    [],
    ["undelivered_scene"],
    ["undelivered_scene"],
    ["page_unverified"],
  ]);
  expect(result.missingRequiredGroups).toEqual([["library:9"], ["FIG-9"]]);
  const scoped = verifyEvidenceCitations(
    w,
    [
      { ref: "library:2", quote: "Opening totals." },
      { handle: "FIG-2", quote: "Closing totals." },
    ],
    { allowedSceneIds: ["[FIG-2]"], requiredSceneGroups: [["FIG-2"]] },
  );
  expect(scoped.results.map((r) => r.issues)).toEqual([
    ["undelivered_scene"],
    ["unverified_quote"],
  ]);
  expect(scoped.missingRequiredGroups).toEqual([["FIG-2"]]);
  const alias = verifyEvidenceCitations(w, [{ handle: "FIG-2", quote: "Closing totals." }], {
    evidenceHandles: [
      {
        handle: "FIG-2",
        sceneId: doc.id,
        file: "Ledger.pdf",
        kind: "figure",
        caption: "Closing totals.",
        pageRange: [9, 9],
      },
    ],
  });
  expect(alias.results[0]).toMatchObject({
    valid: true,
    pageVerified: true,
    normalizedPageRef: "library:9",
  });
});

it("verifies scene prose for a bare handle without borrowing a sibling caption repeated in prose", () => {
  const doc = scene("plots", "Charts", "General observation. Another chart's caption.");
  doc.frontmatter.anchors = [
    { file: "first.png", kind: "figure", handle: "FIG-1" },
    { file: "second.png", kind: "figure", caption: "Another chart's caption." },
  ];
  const result = verifyEvidenceCitations(corpus(doc), [
    { handle: "FIG-1", quote: "General observation." },
    { handle: "FIG-1", quote: "Another chart's caption." },
  ]);
  expect(result.results.map((r) => r.issues)).toEqual([[], ["unverified_quote"]]);
});

it("prefers canonical pages then specific anchors and reports ties within a tier", () => {
  const ledger = report(),
    other = scene("notes", "Notes", "Evidence");
  other.frontmatter.anchors = [{ file: "other.pdf", kind: "section", pageRange: [8, 8] }];
  const exact = scene("p-008", "Page", "Original");
  const check = (...docs: (typeof ledger)[]) =>
    verifyEvidenceCitations(corpus(...docs), [{ ref: "library:8" }], { requireQuote: false })
      .results[0];
  expect(check(ledger)).toMatchObject({ valid: true, resolvedSceneId: ledger.id });
  expect(check(ledger, other)).toMatchObject({ valid: true, resolvedSceneId: other.id });
  expect(check(ledger, other, exact)).toMatchObject({ valid: true, resolvedSceneId: exact.id });
  const twin = scene("twin", "Twin");
  twin.frontmatter.anchors = other.frontmatter.anchors;
  expect(check(ledger, other, twin)?.issues).toEqual(["ambiguous_reference"]);
  expect(
    verifyEvidenceCitations(corpus(other), [{ ref: other.id, quote: "Evidence" }], {
      allowedSceneIds: ["library:8"],
    }).valid,
  ).toBe(true);
});

it("intersects scene and handle identity with page candidates across and within tiers", () => {
  const alpha = report(),
    beta = scene("beta", "Beta", "Independent observation.");
  beta.frontmatter.sources = [{ source: "archive", path: "beta.txt", pageCount: 9 }];
  beta.frontmatter.anchors = [
    {
      kind: "figure",
      file: "beta.txt",
      pageRange: [2, 2],
      caption: "Independent observation.",
      handle: "FIG-301",
    },
  ];
  const inputs = [
    { ref: "library:2", sceneId: alpha.id, quote: "Opening totals." },
    { ref: "library:2", handle: "FIG-301", quote: "Independent observation." },
    { ref: "library:2", quote: "Independent observation." },
    { ref: "library:2", sceneId: beta.id, handle: "FIG-2" },
  ];
  const check = (...extra: (typeof alpha)[]) =>
    verifyEvidenceCitations(corpus(alpha, beta, ...extra), inputs, { requireQuote: false }).results;
  expect(check()).toMatchObject([
    { valid: true, resolvedSceneId: alpha.id, pageVerified: true },
    { valid: true, resolvedSceneId: beta.id, pageVerified: true },
    { issues: ["ambiguous_reference"] },
    { issues: ["conflicting_reference"] },
  ]);
  expect(check(scene("p-002", "Page"))[0]).toMatchObject({
    valid: true,
    resolvedSceneId: alpha.id,
  });
});

it("grounds nested detail prose in the nearest explicitly paged section", () => {
  const doc = report();
  const content = "## Notes (p.4)\n### Balance\nFirst reading.\n### Check (p.7)\nSecond reading.";
  doc.details = [
    {
      name: "notes",
      title: "Notes",
      content,
      raw: content,
      filePath: "",
      relativePath: "",
      frontmatter: {},
    },
  ];
  const results = verifyEvidenceCitations(corpus(doc), [
    { ref: "library:4", quote: "First reading." },
    { ref: "library:4", quote: "Second reading." },
    { ref: "library:7", quote: "Second reading." },
  ]).results;
  expect(results.map((r) => r.issues)).toEqual([[], ["unverified_quote"], []]);
});

it.each([
  ["length-framed", "<!-- olw-page-lengths: [23,8] -->\n"],
  ["legacy", ""],
  ["invalid JSON", "<!-- olw-page-lengths: [23,] -->\n"],
  ["truncated frame", "<!-- olw-page-lengths: [23,80] -->\n"],
])("keeps inline cross-references on their physical page in %s details", (_, manifest) => {
  const doc = report();
  const quote = "See ledger (p.2) below.";
  const content =
    `# Source Pages\n${manifest}\n## Page 1 (p.1)\n\n${quote}\n\n## Page 2 (p.2)\n\nBalance.\n`.replaceAll(
      "\n",
      "\r\n",
    );
  doc.details = [
    {
      name: "pages",
      title: "Source Pages",
      content,
      raw: content,
      filePath: "",
      relativePath: "",
      frontmatter: {},
    },
  ];
  const results = verifyEvidenceCitations(corpus(doc), [
    { ref: "library:1", quote },
    { ref: "library:2", quote },
  ]).results;
  expect(results).toMatchObject([
    { valid: true, pageVerified: true },
    { issues: ["unverified_quote"], sceneVerified: true, pageVerified: false },
  ]);
});

it("requires exact page prose for spanning figures and rejects sibling-only captions", () => {
  const doc = report();
  doc.frontmatter.anchors!.push({
    kind: "figure",
    file: "Ledger.pdf",
    handle: "FIG-303",
    pageRange: [2, 7],
    caption: "Span caption.",
  });
  doc.chains[0]!.markdown += "\n- **Figure**: [FIG-2] `alpha` (p.2) — Opening totals.";
  const verify = (input: { handle?: string; ref?: string; page?: number; quote: string }) =>
    verifyEvidenceCitations(corpus(doc), [input]).results[0];
  expect(verify({ handle: "FIG-303", quote: "Span caption." })).toMatchObject({
    valid: true,
    sceneVerified: true,
    pageVerified: false,
  });
  for (const handle of ["FIG-303", undefined])
    expect(verify({ handle, ref: "library:4", quote: "Span caption." })).toMatchObject({
      issues: ["page_unverified"],
      sceneVerified: true,
      pageVerified: false,
    });
  expect(verify({ handle: "FIG-303", ref: "library:2", quote: "Opening totals." })).toMatchObject({
    issues: ["unverified_quote"],
    sceneVerified: false,
  });
  expect(verify({ handle: "FIG-303", ref: "library:2", quote: "Local passage." })).toMatchObject({
    issues: ["unverified_quote"],
    sceneVerified: false,
    pageVerified: false,
  });
  doc.chains[0]!.markdown += "\nSpan caption.";
  expect(verify({ handle: "FIG-303", page: 2, quote: "Opening totals." })).toMatchObject({
    valid: false,
    pageVerified: false,
  });
  expect(verify({ handle: "FIG-303", page: 2, quote: "Span caption." })).toMatchObject({
    valid: true,
    pageVerified: true,
  });
  expect(verify({ handle: "FIG-303", page: 3, quote: "Span caption." })).toMatchObject({
    valid: false,
    pageVerified: false,
  });
  expect(verify({ handle: "FIG-303", page: 1, quote: "Span caption." })?.issues).toContain(
    "conflicting_reference",
  );
  expect(verify({ handle: "FIG-303", ref: "library:2", quote: "Span caption." })).toMatchObject({
    valid: true,
    pageVerified: true,
  });
  expect(verify({ handle: "FIG-303", ref: "library:3", quote: "Span caption." })).toMatchObject({
    issues: ["unverified_quote"],
    sceneVerified: true,
    pageVerified: false,
  });
  expect(verify({ handle: "DOC-1", ref: "library:2", quote: "Opening totals." })).toMatchObject({
    valid: true,
    pageVerified: true,
  });
});

it.each([false, true])("requires a unique legacy page chain (ambiguous=%s)", (ambiguous) => {
  const doc = report();
  const embedded = ambiguous ? "\n\n## Page 2 (p.2)\n\n" : "\n## Page 2 (p.2)\n";
  const text = `# Source Pages\n\n## Page 1 (p.1)\n\nReprinted archive:${embedded}Physical first page.\n\n## Page 2 (p.2)\n\nSecond page.\n\n## Page 3 (p.3)\n\n\n\n## Page 4 (p.4)\n\nFourth page.\n`;
  doc.frontmatter.sources![0]!.pageCount = 4;
  doc.details = [
    {
      name: "pages",
      title: "Source Pages",
      raw: text,
      content: text,
      frontmatter: {},
      relativePath: "pages.md",
      filePath: "pages.md",
    },
  ];
  const results = verifyEvidenceCitations(corpus(doc), [
    { ref: "library:1", quote: "Physical first page." },
    { ref: "library:2", quote: "Physical first page." },
    { ref: "library:4", quote: "Fourth page." },
  ]).results;
  expect(results.map((item) => item.pageVerified)).toEqual(
    ambiguous ? [false, false, false] : [true, false, true],
  );
  expect(results[1]).toMatchObject({
    sceneVerified: true,
    issues: [ambiguous ? "page_unverified" : "unverified_quote"],
  });
});

it("normalizes PDF accents and ligatures and bounds compact matches to full tokens", () => {
  const doc = scene("log", "Workshop", "Ther´ ese and ¨Oberg ﬁled the 19 65 sample at 09:591.");
  const verify = (quote: string, normalizeWhitespace = true) =>
    verifyEvidenceCitations(corpus(doc), [{ sceneId: doc.id, quote }], { normalizeWhitespace })
      .results[0]?.valid;
  expect(verify("Therése and Öberg filed the 1965 sample at 09:591")).toBe(true);
  expect(verify("Therése and Öberg filed the 1965 sample at 09:59")).toBe(false);
  expect(verify("herése and Öberg filed the 1965 sample at 09:591")).toBe(false);
  expect(verify("Öberg filed", false)).toBe(false);
  expect(verify("1965 sample")).toBe(false);
});
