import { expect, it } from "vitest";
import { evaluateRouteCoverage } from "../src/browser.js";
import { extractQueriedPageSpec, scenePageCount } from "../src/coverage/pages.js";
import { extractResolvedTargets } from "../src/coverage/targets.js";
import { corpus, scene } from "./discovery-fixture.js";

function illustrated(file: string, pages: number[], count: number) {
  const doc = scene("sample", "Sample");
  doc.frontmatter.sources = [{ source: file, path: file, pageCount: count }];
  doc.frontmatter.anchors = pages.map((page) => ({
    source: file,
    file,
    kind: "figure",
    pageRange: [page, page],
    caption: `Figure ${page}`,
    mediaPath: `${file}-${page}.png`,
  }));
  return doc;
}

it.each([
  "Inspect the original plot on every page of Sample.pdf.",
  "Inspect the original plot on each page of Sample.pdf.",
  "Inspect all pages of Sample.pdf for an original plot.",
  "Inspect Sample.pdf page by page for an original plot.",
  "Sample.pdf on every page of the document (original plot).",
  "请逐页核查《Sample.pdf》的原图。",
  "Sample.pdf 请逐页核查全文的原图 原图。",
  "核查《Sample.pdf》每一页的原图。",
  "核查《Sample.pdf》所有页面的原图。",
  "核查《Sample.pdf》各页的原图。",
])("requires a figure for the full extent: %s", (query) => {
  for (const pages of [
    [1, 3],
    [1, 2, 3],
  ]) {
    const route = evaluateRouteCoverage(corpus(illustrated("Sample.pdf", pages, 3)), { query });
    const complete = pages.length === 3;
    expect(route.satisfiedModalities).toEqual(complete ? ["figure"] : []);
    expect(route.missingModalities).toEqual(complete ? [] : ["figure"]);
    expect(route.evidenceHandles.map((handle) => handle.pageRange?.[0])).toEqual(pages);
    if (!complete) expect(route.reasons.join(" ")).toContain("missing figure on page 2");
  }
});

it("applies an unnumbered request to the range from the preceding sentence", () => {
  const query = "Inspect pages 1-2 of Sample.pdf. Verify a plot on every page.";
  expect(extractQueriedPageSpec([query])).toEqual({
    pages: [[1, 2]],
    requiredPages: [],
    allPagesRequired: true,
  });
  for (const pages of [[1], [1, 2]]) {
    const route = evaluateRouteCoverage(corpus(illustrated("Sample.pdf", pages, 5)), { query });
    expect(route.missingModalities).toEqual(pages.length === 2 ? [] : ["figure"]);
    if (pages.length === 1) expect(route.reasons.join(" ")).toContain("missing figure on page 2)");
  }
});

it("does not truncate a declared extent at the query endpoint limit", () => {
  const route = evaluateRouteCoverage(corpus(illustrated("Sample.pdf", [1], 1_000_001)), {
    query: "Inspect the original plot on every page of Sample.pdf.",
  });
  expect(route.missingModalities).toEqual(["figure"]);
  expect(route.reasons.join(" ")).toContain("missing figure on page 2-1000001)");
});

it("keeps full extent and numeric endpoints with their own files", () => {
  const doc = illustrated("Alpha.pdf", [1, 2], 3);
  const second = illustrated("Beta.pdf", [1, 3], 6);
  doc.frontmatter.sources!.push(...second.frontmatter.sources!);
  doc.frontmatter.anchors!.push(...second.frontmatter.anchors!);
  const wiki = corpus(doc);
  const inspect = () =>
    evaluateRouteCoverage(wiki, {
      query: "Inspect original plots in Alpha.pdf on every page and Beta.pdf on page 1.",
    });
  const route = inspect();
  expect(route.missingModalities).toEqual(["figure"]);
  expect(route.reasons.join(" ")).toContain("missing figure on page 3)");
  expect(route.evidenceHandles.map((handle) => handle.mediaPath).sort()).toEqual([
    "Alpha.pdf-1.png",
    "Alpha.pdf-2.png",
    "Beta.pdf-1.png",
  ]);
  const query = "请分别读 Alpha.pdf 和 Beta.pdf 的原图。";
  expect(extractQueriedPageSpec([query])).toEqual({ pages: [], requiredPages: [] });
  expect(evaluateRouteCoverage(wiki, { query }).satisfiedModalities).toEqual(["figure"]);
  doc.frontmatter.anchors!.push(...illustrated("Alpha.pdf", [3], 3).frontmatter.anchors!);
  expect(inspect().satisfiedModalities).toEqual(["figure"]);
});

it("prefers declared extent, document anchors, framed pages, then source-owned anchors", () => {
  const doc = illustrated("Alpha.pdf", [1, 2], 6);
  const [target] = extractResolvedTargets(corpus(doc), ["Alpha.pdf"]);
  const content =
    "# Source Pages\n\n## Page 1 (p.1)\n\nx\n\n## Page 2 (p.2)\n\ny\n\n## Page 3 (p.3)\n\nz";
  doc.details = [
    {
      name: "pages",
      content,
      raw: content,
      filePath: "",
      relativePath: "pages.md",
      title: "Pages",
      frontmatter: {},
    },
  ];
  doc.frontmatter.sources!.push({ source: "extra", path: "Alpha.pdf", pageCount: 7 });
  doc.frontmatter.anchors!.push({ kind: "document", file: "Alpha.pdf", pageRange: [1, 4] });
  expect(scenePageCount(doc, target)).toBe(7);
  doc.frontmatter.sources = [];
  expect(scenePageCount(doc, target)).toBe(4);
  doc.frontmatter.anchors!.pop();
  expect(scenePageCount(doc, target)).toBe(3);
  doc.frontmatter.sources.push({ source: "second", path: "Beta.pdf", pageCount: 9 });
  expect(scenePageCount(doc, target)).toBe(2);
  expect(scenePageCount(doc)).toBe(9);
  doc.frontmatter.anchors = [];
  doc.details = [];
  expect(scenePageCount(doc, target)).toBeUndefined();
});
