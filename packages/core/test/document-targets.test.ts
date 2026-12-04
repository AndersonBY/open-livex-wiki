import { expect, it } from "vitest";
import { evaluateRouteCoverage } from "../src/browser.js";
import { extractResolvedTargets } from "../src/coverage/targets.js";
import { corpus, scene } from "./discovery-fixture.js";

const files = [
  "left/Spec [Rev 3].pdf",
  "right/Spec [Rev 3].pdf",
  "North Alpha.pdf",
  "Old North Alpha.pdf",
  "Read Me.pdf",
  "Alpha.pdf",
  "Beta.pdf",
  "报告.pdf",
];
const wiki = corpus(
  ...files.map((file, index) => {
    const doc = scene(`sample-${index}`, file);
    doc.frontmatter.anchors = [
      { kind: "figure", file, caption: "Figure 1", pageRange: [1, 1], mediaPath: "sample.png" },
    ];
    return doc;
  }),
);

it.each([
  "left/Old Spec [Rev 3].pdf",
  "left/Draft (Rev 3), Final.pdf",
  "outer/left/Spec [Rev 3].pdf",
  "Old Spec [Rev 3].pdf",
  "Draft (Rev 3), Final.pdf",
  "./left/lower case [Rev 3].PDF",
  "outer/north hall/Spec (R2), Final.pdf",
  "outer/May, North [Rev 4]/Spec (R2), Final.pdf",
  "north hall/Spec (R2), Final.pdf",
  "./May, North [Rev 4]/lower hall/Spec (R2), Final.pdf",
  "folder/north hall/File (R2), Final.pdf",
  "folder/May, North [Rev 4]/File (R2), Final.pdf",
])("consumes the entire unresolved identity %s", (file) => {
  const query = `Inspect the original plot in ${file} on page 1.`;
  expect(extractResolvedTargets(wiki, [query])).toMatchObject([
    { label: file, sourceFile: true, designatorVariants: [] },
  ]);
  expect(evaluateRouteCoverage(wiki, { query })).toMatchObject({
    coveredTargets: [],
    missingTargets: [file],
    evidenceHandles: [],
    missingModalities: ["figure"],
  });
});

it.each([
  ["Read the ratio a/b in Report.pdf", ["Report.pdf"]],
  ["In Section 2, Report.pdf", ["Report.pdf"]],
  ["Inspect Alpha.pdf on page 4 and Beta.pdf on page 1.", ["Alpha.pdf", "Beta.pdf"]],
  ["Alpha.pdf Beta.pdf", ["Alpha.pdf", "Beta.pdf"]],
  ["left/x.pdf Beta.pdf", ["left/x.pdf", "Beta.pdf"]],
  ["left/x.pdf and right/y.pdf", ["left/x.pdf", "right/y.pdf"]],
  ["Read Old North Alpha.pdf and North Alpha.pdf", ["Old North Alpha.pdf", "North Alpha.pdf"]],
  ["Inspect Spec [Rev 3].pdf", ["Spec [Rev 3].pdf"]],
  ["Verify Read Me.pdf", ["Read Me.pdf"]],
  ["Open Blue Sample.PdF", ["Blue Sample.PdF"]],
  ["Solo.pdf page 1. Show the figure.", ["Solo.pdf"]],
  ["Inspect the plot/chart in Report.pdf", ["Report.pdf"]],
  ["Verify left/Spec [Rev 3].pdf", ["left/Spec [Rev 3].pdf"]],
  ["In Section 2, left/Spec [Rev 3].pdf", ["left/Spec [Rev 3].pdf"]],
  ["Inspect dir/sub dir/File.pdf", ["dir/sub dir/File.pdf"]],
  [
    "Inspect the original plot on every page of both Alpha.pdf and Beta.pdf.",
    ["Alpha.pdf", "Beta.pdf"],
  ],
  ["Inspect the figure in section 2 of Alpha.pdf", ["Alpha.pdf"]],
  ["Inspect the figure in file Alpha.pdf", ["Alpha.pdf"]],
  ["Check Alpha.pdf and inspect Beta.pdf.", ["Alpha.pdf", "Beta.pdf"]],
  ["Check Alpha.pdf, Open Beta.pdf.", ["Alpha.pdf", "Beta.pdf"]],
  ["Please Consult Alpha.pdf; Fetch Beta.pdf.", ["Alpha.pdf", "Beta.pdf"]],
  [
    "Use Alpha.pdf and Beta.pdf. Inspect the original plot on every page of both documents.",
    ["Alpha.pdf", "Beta.pdf"],
  ],
  [
    "Peruse Alpha.pdf and Beta.pdf. Inspect the original plot on every page of both documents.",
    ["Alpha.pdf", "Beta.pdf"],
  ],
  ["Peruse Alpha.pdf, Beta.pdf, or Spec.pdf!", ["Alpha.pdf", "Beta.pdf", "Spec.pdf"]],
  ["Peruse Alpha.pdf & Beta.pdf", ["Alpha.pdf", "Beta.pdf"]],
  ["Consult Alpha.pdf.", ["Alpha.pdf"]],
  ["in Review Summary.pdf", ["Review Summary.pdf"]],
  ["in Open Data.pdf", ["Open Data.pdf"]],
  ["Verify Read Sample.pdf", ["Read Sample.pdf"]],
  ["Revised Beta.pdf.", ["Revised Beta.pdf"]],
  ["Revised Beta.pdf or Alpha.pdf.", ["Revised Beta.pdf", "Alpha.pdf"]],
  ["Old Monthly Alpha.pdf on page 1.", ["Old Monthly Alpha.pdf"]],
  ["North Alpha.pdf and Beta.pdf.", ["North Alpha.pdf", "Beta.pdf"]],
  ["North Beta.pdf and Alpha.pdf on page 1.", ["North Beta.pdf", "Alpha.pdf"]],
  ["North Beta.pdf.", ["North Beta.pdf"]],
  ["Compare Alpha.pdf and old monthly Beta.pdf.", ["Alpha.pdf", "old monthly Beta.pdf"]],
  ["Read Alpha.pdf. Show figures and old monthly Beta.pdf.", ["Alpha.pdf", "Beta.pdf"]],
  ["请读Sample.pdf第1页的原图。", ["Sample.pdf"]],
  ["请读folder/north hall/Spec.pdf第1页。", ["folder/north hall/Spec.pdf"]],
  ["请读north hall/Spec.pdf第1页。", ["north hall/Spec.pdf"]],
  [
    "Compare ‘left/Old Spec [Rev 3].pdf’ and Spec [Rev 3].pdf",
    ["left/Old Spec [Rev 3].pdf", "Spec [Rev 3].pdf"],
  ],
] as const)("separates filename identities from prose in %s", (query, expected) => {
  expect(extractResolvedTargets(wiki, [query]).map((target) => target.label)).toEqual(expected);
});

it.each([
  "Inspect the original plot in old monthly Alpha.pdf on page 1.",
  "Show the figure in old monthly Alpha.pdf on page 1.",
  "请核查 old monthly Alpha.pdf 第1页的原图。",
  "请读old monthly Alpha.pdf第1页的原图。",
])("keeps the modified filename separate from known figure evidence in %s", (query) => {
  expect(evaluateRouteCoverage(wiki, { query })).toMatchObject({
    coveredTargets: [],
    missingTargets: ["old monthly Alpha.pdf"],
    evidenceHandles: [],
    missingModalities: ["figure"],
  });
});

it("keeps a coordinated modified filename separate from its known basename", () => {
  const query = "Compare Sample.pdf or old monthly Beta.pdf.";
  expect(evaluateRouteCoverage(wiki, { query, requireModality: ["figure"] })).toMatchObject({
    coveredTargets: [],
    missingTargets: ["Sample.pdf", "old monthly Beta.pdf"],
    evidenceHandles: [],
    missingModalities: ["figure"],
  });
});

it.each(["in", "of", "from", "within", "inside", "into", "under", "against"])(
  "recognizes a grouped modifier after %s",
  (prep) => {
    const file = "old [Rev 3], Monthly.tsv";
    expect(
      extractResolvedTargets(wiki, [`Inspect the table ${prep.toUpperCase()} ${file}.`]),
    ).toMatchObject([{ label: file, sourceFile: true }]);
  },
);

it.each([
  ["in one two three four five six Sample.txt", "one two three four five six Sample.txt"],
  ["in one two three four five six seven Sample.txt", "Sample.txt"],
  ["in old This.csv", "old This.csv"],
  ["in old\nAlpha.pdf", "Alpha.pdf"],
  ["IN file old Alpha.pdf", "Alpha.pdf"],
  ["in folder/Spec.doc", "folder/Spec.doc"],
] as const)("respects atom boundaries in %s", (query, file) => {
  expect(extractResolvedTargets(wiki, [query])).toMatchObject([{ label: file, sourceFile: true }]);
});

it.each(["pdf", "doc", "docx", "md", "markdown", "txt", "csv", "tsv"])(
  "recognizes .%s between Han prose and rejects longer ASCII extensions",
  (extension) => {
    const file = `Sample.${extension}`;
    expect(
      extractResolvedTargets(wiki, [`请读${file}第1页。`]).map((target) => target.label),
    ).toEqual([file]);
    for (const suffix of ["a", "2", "_x", "-x", ".bak"])
      expect(
        extractResolvedTargets(wiki, [`请读${file}${suffix}。`]).filter((t) => t.sourceFile),
      ).toEqual([]);
  },
);

it.each(["月度报告.pdf", "éAlpha.pdf", "foo/Alpha.pdf"])(
  "never resolves a known suffix inside %s",
  (file) => {
    expect(evaluateRouteCoverage(wiki, { query: file })).toMatchObject({
      coveredTargets: [],
      missingTargets: [file],
      evidenceHandles: [],
    });
  },
);
