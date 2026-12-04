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
  [
    "Compare ‘left/Old Spec [Rev 3].pdf’ and Spec [Rev 3].pdf",
    ["left/Old Spec [Rev 3].pdf", "Spec [Rev 3].pdf"],
  ],
] as const)("separates filename identities from prose in %s", (query, expected) => {
  expect(
    extractResolvedTargets(wiki, [query])
      .filter((target) => target.sourceFile)
      .map((target) => target.label),
  ).toEqual(expected);
});
