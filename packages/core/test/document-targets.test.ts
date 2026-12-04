import { expect, it } from "vitest";
import { evaluateRouteCoverage } from "../src/browser.js";
import { extractResolvedTargets, fileBoundaryPattern } from "../src/coverage/targets.js";
import { corpus, scene } from "./discovery-fixture.js";

const files = [
  "left/Spec [Rev 3].pdf",
  "right/Spec [Rev 3].pdf",
  "North Alpha.pdf",
  "Old North Alpha.pdf",
  "Read Me.pdf",
  "Alpha.pdf",
  "Beta.pdf",
  "第一期 Alpha.pdf",
  "报告.pdf",
];
function figureDocument(file: string, index: number, pages = [1]) {
  const doc = scene(`sample-${index}`, file);
  doc.frontmatter.anchors = pages.map((page) => ({
    kind: "figure",
    file,
    caption: `Figure ${page}`,
    pageRange: [page, page],
    mediaPath: `${index}-${page}.png`,
  }));
  return doc;
}
const wiki = corpus(...files.map((file, index) => figureDocument(file, index)));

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
  ["请查看文件 Alpha.pdf", ["Alpha.pdf"]],
  ["Inspect the figure in 2024年 Alpha.pdf", ["2024年 Alpha.pdf"]],
  ["Inspect the figure in 2期 Alpha.pdf", ["2期 Alpha.pdf"]],
  ["Inspect the figure in 修订2 Alpha.pdf", ["修订2 Alpha.pdf"]],
  ["请检查一下第一期 Alpha/Chart.pdf", ["第一期 Alpha/Chart.pdf"]],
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
  ["Use north hall/Spec [Rev 3].pdf.", ["north hall/Spec [Rev 3].pdf"]],
  ["Inspect original plots in Alpha.pdf on page 1.", ["Alpha.pdf"]],
  ["Show figures in Alpha.pdf on page 1.", ["Alpha.pdf"]],
  ["Inspect the original plot in Alpha.pdf on page 1.", ["Alpha.pdf"]],
  ["请核查prior spring Alpha.pdf第1页的原图。", ["prior spring Alpha.pdf"]],
  ["请读 old Alpha.pdf 第 1 页的原图。", ["old Alpha.pdf"]],
  ["Use 报告/Spec.pdf.", ["报告/Spec.pdf"]],
  ["Use folder/north hall/报告.pdf.", ["folder/north hall/报告.pdf"]],
  ["Use old 报告.pdf.", ["old 报告.pdf"]],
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

it.each([
  "Inspect the original plot in 第一期 Alpha.pdf on page 1.",
  "请检查第一期 Alpha.pdf第1页的原图。",
  "Use 第一期 Alpha.pdf. Inspect the original plot on page 1.",
])("returns only the named edition's page-one figure in %s", (query) => {
  expect(evaluateRouteCoverage(wiki, { query })).toMatchObject({
    coveredTargets: ["第一期 Alpha.pdf"],
    missingTargets: [],
    missingModalities: [],
    evidenceHandles: [{ file: "第一期 Alpha.pdf", pageRange: [1, 1] }],
  });
});

it.each([
  ["Inspect the original plot in 第二期 Alpha.pdf on page 1.", "第二期 Alpha.pdf"],
  ["Show the figure in 甲 Alpha.pdf on page 1.", "甲 Alpha.pdf"],
  ["Show the figure in 秋季 Alpha.pdf on page 1.", "秋季 Alpha.pdf"],
  ["请检查第二期 Alpha.pdf第1页的原图。", "第二期 Alpha.pdf"],
  ["请查看秋季 Alpha.pdf第1页的原图。", "秋季 Alpha.pdf"],
  ["请读甲 Alpha.pdf第1页的原图。", "甲 Alpha.pdf"],
  ["Use 第二期 Alpha.pdf. Inspect the original plot on page 1.", "第二期 Alpha.pdf"],
  [
    "For this review, use 第二期 Alpha.pdf. Inspect the original plot on page 1.",
    "第二期 Alpha.pdf",
  ],
  ["Harvest 第二期 Alpha.pdf. Inspect the original plot on page 1.", "第二期 Alpha.pdf"],
])("reports the full missing filename in %s", (query, file) => {
  expect(evaluateRouteCoverage(wiki, { query })).toMatchObject({
    coveredTargets: [],
    missingTargets: [file],
    evidenceHandles: [],
    missingModalities: ["figure"],
  });
});

it("keeps the covered and missing figures separate in an English comparison", () => {
  const query = "Compare Alpha.pdf and 第二期 Beta.pdf.";
  expect(evaluateRouteCoverage(wiki, { query, requireModality: ["figure"] })).toMatchObject({
    coveredTargets: ["Alpha.pdf"],
    missingTargets: ["第二期 Beta.pdf"],
    evidenceHandles: [{ file: "Alpha.pdf", pageRange: [1, 1] }],
    missingModalities: ["figure"],
  });
});

it.each([
  ["报告.pdf", "月度报告.pdf", false],
  ["第一期 Alpha.pdf", "请检查第一期 Alpha.pdf第1页的原图。", true],
  ["第一期 Beta.pdf", "请分别读 Alpha.pdf 第 2 页和第一期 Beta.pdf 第 3 页的原图。", true],
] as const)("checks the start boundary of %s in %s", (file, query, matches) => {
  expect(fileBoundaryPattern(file).test(query)).toBe(matches);
});

it.each([
  ["Use old Alpha.pdf. Show the figure on page 1.", ["old Alpha.pdf"], []],
  [
    "Use prior spring Alpha.pdf. Inspect the original plot on page 1.",
    ["prior spring Alpha.pdf"],
    [],
  ],
  [
    "Collate prior spring Alpha.pdf and Beta.pdf. Inspect the original plot on page 1.",
    ["prior spring Alpha.pdf"],
    ["Beta.pdf"],
  ],
  [
    "Harvest prior spring Alpha.pdf. Inspect the original plot on page 1.",
    ["prior spring Alpha.pdf"],
    [],
  ],
  [
    "Harvest prior spring Alpha.pdf and Beta.pdf. Inspect the original plot on page 1.",
    ["prior spring Alpha.pdf"],
    ["Beta.pdf"],
  ],
  [
    "Harvest prior spring Alpha.pdf and old Beta.pdf. Inspect the original plot on page 1.",
    ["prior spring Alpha.pdf", "old Beta.pdf"],
    [],
  ],
] as const)(
  "does not substitute basename evidence in %s",
  (query, missingTargets, coveredTargets) => {
    const result = evaluateRouteCoverage(wiki, { query });
    expect(result.missingTargets).toEqual(missingTargets);
    expect(result.coveredTargets).toEqual(coveredTargets);
    expect(result.evidenceHandles.map(({ file }) => file)).toEqual(coveredTargets);
    if (!coveredTargets.length) expect(result.missingModalities).toEqual(["figure"]);
  },
);

it.each([
  ["请分别读 Alpha.pdf 第 4 页和 Beta.pdf 第 1 页的原图。", ["Beta.pdf#1"], ["figure"]],
  ...[
    "请分别读 Alpha.pdf 第 2 页和 Beta.pdf 第 3 页的原图。",
    "请分别读 Alpha.pdf 第 2 页以及 Beta.pdf 第 3 页的原图。",
    "请分别读 Alpha.pdf 第 2 页，再读 Beta.pdf 第 3 页的原图。",
    "请读Alpha.pdf第2页与Beta.pdf第3页的原图。",
  ].map((query) => [query, ["Alpha.pdf#2", "Beta.pdf#3"], []] as const),
] as const)("keeps page evidence with its named document in %s", (query, expected, missing) => {
  const docs = corpus(
    figureDocument("Alpha.pdf", 0, [1, 2]),
    figureDocument("Beta.pdf", 1, [1, 2, 3]),
  );
  const result = evaluateRouteCoverage(docs, { query });
  expect(result.coveredTargets).toEqual(["Alpha.pdf", "Beta.pdf"]);
  expect(result.missingTargets).toEqual([]);
  expect(result.missingModalities).toEqual(missing);
  expect(
    result.evidenceHandles.map(({ file, pageRange }) => `${file}#${pageRange?.[0]}`).sort(),
  ).toEqual(expected);
});

it.each([
  [
    "第一期 Beta.pdf",
    ["Alpha.pdf", "第一期 Beta.pdf"],
    [],
    ["Alpha.pdf#2", "第一期 Beta.pdf#3"],
    [],
  ],
  ["第二期 Beta.pdf", ["Alpha.pdf"], ["第二期 Beta.pdf"], ["Alpha.pdf#2"], ["figure"]],
] as const)("binds the second page clause to %s", (file, covered, missing, handles, modalities) => {
  const docs = corpus(
    figureDocument("Alpha.pdf", 0, [1, 2]),
    figureDocument("Beta.pdf", 1),
    figureDocument("第一期 Beta.pdf", 2, [1, 3]),
  );
  const query = `请分别读 Alpha.pdf 第 2 页和${file} 第 3 页的原图。`;
  const result = evaluateRouteCoverage(docs, { query });
  expect(result.coveredTargets).toEqual(covered);
  expect(result.missingTargets).toEqual(missing);
  expect(result.missingModalities).toEqual(modalities);
  expect(
    result.evidenceHandles.map(({ file, pageRange }) => `${file}#${pageRange?.[0]}`).sort(),
  ).toEqual(handles);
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
