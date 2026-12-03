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
