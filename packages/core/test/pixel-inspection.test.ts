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

it.each([
  "plot",
  "scatter plot",
  "scatter",
  "histogram",
  "diagram",
  "散点图",
  "走势图",
  "柱状图",
  "条形图",
  "折线图",
])("routes %s as a figure and escalates explicit pixel inspection", (noun) => {
  const wiki = corpus(scene("station", "Station survey"));
  const route = (query: string) => evaluateRouteCoverage(wiki, { query });
  expect(route(noun).requiredModalities).toEqual(["figure"]);
  const query = /[a-z]/.test(noun) ? "Inspect the original " + noun : "核对原始" + noun;
  expect(route(query)).toMatchObject({
    requiredModalities: ["figure"],
    requiresLivePixelInspection: true,
    decision: "escalate_to_agent",
  });
});

it("escalates when a figure route omits a continuation beyond topK", () => {
  const start = scene("p-001", "Quartz intake", "Quartz intake specifies");
  const end = scene("p-002", "Quantities", "quantities of quartz.");
  start.frontmatter.anchors = [{ kind: "figure", file: "manual.pdf", caption: "Quartz intake" }];
  const result = evaluateRouteCoverage(corpus(start, end), {
    query: "Quartz intake",
    topK: 1,
    requireModality: ["figure"],
  });
  expect(result.matchedScenes).toMatchObject([
    { id: start.id, missingContinuationSceneIds: [end.id] },
  ]);
  expect(result.decision).toBe("escalate_to_agent");
  expect(result.reasons).toContain(
    `Incomplete multi-page continuation for ${start.id}: missing segment(s) ${end.id}`,
  );
});

it("probes six visual candidates while delivering one scene and its handles", () => {
  const docs = ["North", "South", "East", "West", "Central", "Upper"].map((name, i) => {
    const doc = scene(name.toLowerCase(), name + " station survey", "Drawing of the dock");
    const file = `R${100 + i}.docx`;
    doc.frontmatter.sources = [{ source: "library", path: file }];
    doc.frontmatter.anchors = [{ kind: "figure", file, mediaPath: "assets/view.png" }];
    return doc;
  });
  const wiki = corpus(...docs);
  for (const verb of ["Inspect", "Find"]) {
    for (const targets of [undefined, ["dock"]]) {
      const result = evaluateRouteCoverage(wiki, {
        query: verb + " the original survey image for the dock.",
        topK: 1,
        targets,
      });
      expect(result.decision).toBe("escalate_to_agent");
      expect(result.ambiguousVisualSceneIds?.sort()).toEqual(docs.map((d) => d.id).sort());
      expect(result.matchedScenes).toHaveLength(1);
      expect(result.evidenceHandles.map((h) => h.sceneId)).toEqual([result.matchedScenes[0]!.id]);
    }
  }
  for (const scope of ["for the North station", "in R100.docx"]) {
    const result = evaluateRouteCoverage(wiki, {
      query: "Inspect original survey image " + scope,
      topK: 1,
    });
    expect(result.matchedScenes.map((s) => s.id)).toEqual([docs[0]!.id]);
    expect(result.ambiguousVisualSceneIds).toBeUndefined();
  }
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
