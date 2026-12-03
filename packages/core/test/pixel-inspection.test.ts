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
