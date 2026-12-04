import { expect, it } from "vitest";
import { evaluateRouteCoverage } from "../src/coverage.js";
import { corpus, scene } from "./discovery-fixture.js";

it("distinguishes pointing to a figure from reading its pixels", () => {
  const doc = scene("manual", "Kiln manual");
  doc.frontmatter.anchors = [
    {
      kind: "figure",
      source: "library",
      file: "drawing.docx",
      caption: "Kiln layout",
      mediaPath: "domains/library/manual/assets/view.png",
    },
  ];
  const wiki = corpus(doc);
  for (const query of [
    "Kiln manual: inspect the original figure",
    "Kiln manual: read raw pixels",
    "Kiln manual: 核对原图",
  ])
    expect(evaluateRouteCoverage(wiki, { query })).toMatchObject({
      decision: "escalate_to_agent",
      requiresLivePixelInspection: true,
    });
  for (const query of ["Kiln manual: show the original figure", "Kiln manual: 请给出原图"])
    expect(evaluateRouteCoverage(wiki, { query }).decision).toBe("fast_path");
});

it("requires pixels for readings on captioned figures and for lookup of uncaptioned surveys", () => {
  const caption = "Signed reading on the east and west dials";
  const manual = scene("manual", "Dial survey", caption);
  manual.frontmatter.anchors = [{ kind: "figure", file: "manual.pdf", caption }];
  const captioned = corpus(manual);
  for (const query of [
    "Inspect original image for signed reading.",
    "What do the east and west dials show in the original image?",
    "Inspect the original survey image for the dial reading.",
  ]) {
    const result = evaluateRouteCoverage(captioned, { query });
    expect(result.evidenceHandles).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "figure" })]),
    );
    expect(result.requiresLivePixelInspection).toBe(true);
  }

  const venues = ["North", "South"].map((venue) => {
    const doc = scene(venue.toLowerCase(), venue + " station survey", "Drawing of the pier");
    doc.frontmatter.anchors = [
      { kind: "figure", file: venue + ".docx", mediaPath: "assets/pier.png" },
    ];
    return doc;
  });
  const uncaptioned = corpus(...venues);
  for (const query of [
    "Find the original image of the pier.",
    "Find the original survey image of the pier.",
  ]) {
    const result = evaluateRouteCoverage(uncaptioned, { query });
    expect(result.requiredModalities).toContain("figure");
    expect(result.requiresLivePixelInspection).toBe(true);
    expect(result.ambiguousVisualSceneIds?.sort()).toEqual(venues.map((doc) => doc.id));
  }
});
