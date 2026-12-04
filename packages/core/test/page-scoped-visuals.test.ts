import { describe, expect, it } from "vitest";
import { evaluateRouteCoverage } from "../src/coverage.js";
import { extractResolvedTargets, matchesTarget } from "../src/coverage/targets.js";
import { extractQueriedPages } from "../src/coverage/pages.js";
import { corpus, scene } from "./discovery-fixture.js";

function report(title: string, figures: number[]) {
  const doc = scene(title.toLowerCase(), title, "Heading\n\n![Chart](preview.png)");
  const file = title + ".pdf";
  doc.frontmatter.sources = [{ source: "library", path: file, pageCount: 4 }];
  doc.frontmatter.anchors = figures.map((page) => ({
    kind: "figure",
    file,
    pageRange: [page, page],
    scopeNote: "hybrid_page_with_unindexed_raster",
    mediaPath: `assets/${title}/page-${page}.png`,
  }));
  const pages = ["Survey introduction", "Survey readings", "Field notes", "Closing summary"].map(
    (heading, i) => (figures.includes(i + 1) ? `${heading}\nSee the figure.` : heading),
  );
  const raw =
    "# Source Pages\n\n" +
    pages.map((body, i) => `## Page ${i + 1} (p.${i + 1})\n\n${body}`).join("\n\n");
  doc.details = [
    {
      name: "pages",
      title: "Pages",
      filePath: "",
      relativePath: "pages.md",
      raw,
      content: raw,
      frontmatter: {},
    },
  ];
  return doc;
}

const atlas = report("Atlas", [1, 2]);
const ledger = report("Ledger", [1, 2, 4]);
ledger.frontmatter.summary = "Companion to Atlas.pdf with headings and figures from the survey.";
const media = (result: ReturnType<typeof evaluateRouteCoverage>) =>
  result.evidenceHandles.flatMap((h) => (h.mediaPath ? [h.mediaPath] : [])).sort();

describe.each([
  ["single PDF", corpus(atlas)],
  ["multiple PDFs", corpus(atlas, ledger)],
] as const)("%s", (_, wiki) => {
  const route = (query: string) => evaluateRouteCoverage(wiki, { query, topK: 4 });
  it.each([
    "请读原图。",
    "请看原图。",
    "请核查原始散点图。",
    "请查看原始走势图。",
    "Show the figure.",
  ])("only delivers the requested physical figure for %s", (query) => {
    const present = route("Atlas.pdf page 1. " + query);
    expect(present).toMatchObject({
      coveredTargets: ["Atlas.pdf"],
      decision: "escalate_to_agent",
      requiresLivePixelInspection: true,
      requiredModalities: ["figure"],
      satisfiedModalities: ["figure"],
      missingModalities: [],
    });
    expect(media(present)).toEqual(["assets/Atlas/page-1.png"]);

    const absent = route("Atlas.pdf page 4. " + query);
    expect(absent).toMatchObject({
      decision: "escalate_to_agent",
      requiredModalities: ["figure"],
      satisfiedModalities: [],
      missingModalities: ["figure"],
    });
    expect(absent.requiresLivePixelInspection).toBe(query.startsWith("请") ? true : undefined);
    expect(media(absent)).toEqual([]);
  });
  it("distinguishes a heading lookup from a chart request on a numbered page", () => {
    const heading = route("Atlas.pdf 第 4 页。What is the heading?");
    expect(heading).toMatchObject({
      decision: "fast_path",
      requiredModalities: [],
      satisfiedModalities: [],
    });
    expect(heading.matchedScenes).toHaveLength(wiki.scenes.size);
    expect(heading.requiresLivePixelInspection).toBeUndefined();
    expect(media(heading)).toEqual([]);
    const chart = route("Atlas.pdf 第 2 页。请看走势图。");
    expect(chart).toMatchObject({
      decision: "escalate_to_agent",
      requiresLivePixelInspection: true,
      satisfiedModalities: ["figure"],
    });
    expect(media(chart)).toEqual(["assets/Atlas/page-2.png"]);
    for (const request of ["请给出原图。", "请看走势图。"])
      expect(route("Atlas.pdf 第 4 页。" + request)).toMatchObject({
        decision: "escalate_to_agent",
        missingModalities: ["figure"],
      });
  });
});

it("requires each named file to witness the figure on its own requested page", () => {
  const compare = (page: number) =>
    evaluateRouteCoverage(corpus(atlas, ledger), {
      query: `Compare Atlas.pdf page ${page} figure and Ledger.pdf page 4 figure`,
      topK: 4,
    });
  const both = compare(1);
  expect(both).toMatchObject({
    coveredTargets: ["Atlas.pdf", "Ledger.pdf"],
    satisfiedModalities: ["figure"],
    missingModalities: [],
  });
  expect(media(both)).toEqual(["assets/Atlas/page-1.png", "assets/Ledger/page-4.png"]);
  const gap = compare(4);
  expect(gap).toMatchObject({
    satisfiedModalities: [],
    missingModalities: ["figure"],
    reasons: expect.arrayContaining([expect.stringMatching(/missing figure.*atlas/i)]),
  });
  expect(media(gap)).toEqual(["assets/Ledger/page-4.png"]);
});

it("covers a filename and a report edition without returning a third document's figures", () => {
  const edition = report("Report-2024", [1]);
  edition.frontmatter.title = "Report 2024";
  const result = evaluateRouteCoverage(corpus(atlas, edition, ledger), {
    query: "Compare Atlas.pdf page 1 figure and Report 2024 figure",
  });
  expect(result.matchedScenes.map((hit) => hit.id)).toContain(ledger.id);
  expect(result.coveredTargets.toSorted()).toEqual(["Atlas.pdf", "Report 2024"]);
  expect(result.missingTargets).toEqual([]);
  expect(result.satisfiedModalities).toContain("figure");
  expect(media(result)).toEqual(["assets/Atlas/page-1.png", "assets/Report-2024/page-1.png"]);
});

it("keeps a reference to the named file in another document from claiming its page", () => {
  const other = report("Survey", [4]);
  other.content = "Atlas.pdf page 4";
  other.frontmatter.anchors!.push({
    kind: "section",
    file: "Survey.pdf",
    sectionTitle: other.content,
    pageRange: [4, 4],
  });
  const result = evaluateRouteCoverage(corpus(atlas, other), {
    query: "Atlas.pdf page 4. Show the figure.",
    topK: 4,
  });
  expect(result.missingModalities).toEqual(["figure"]);
  expect(result.requiresLivePixelInspection).toBeUndefined();
  expect(media(result)).toEqual([]);
  expect(result.evidenceHandles.every((handle) => handle.sceneId === atlas.id)).toBe(true);
});

it("filters tables and ordinary media by physical page even when Markdown contains a table", () => {
  const doc = report("Book", []);
  doc.content = "| Item | Value |\n|---|---|\n| Total | 4 |";
  doc.frontmatter.anchors = [
    { kind: "table", file: "Book.pdf", pageRange: [4, 4], mediaPath: "assets/table.png" },
  ];
  const route = (pages: string) =>
    evaluateRouteCoverage(corpus(doc), { query: `Book.pdf ${pages} table` });
  const present = route("pages 3-5");
  expect(present.satisfiedModalities).toEqual(["table"]);
  expect(media(present)).toEqual(["assets/table.png"]);
  const absent = route("page 2");
  expect(absent.missingModalities).toEqual(["table"]);
  expect(media(absent)).toEqual([]);
  expect(extractQueriedPages(["pages 3-5"])).toEqual([[3, 5]]);
  expect(extractQueriedPages(["pages 1-9000000000"])).toEqual([]);
});

it("probes tied DOCX scenes beyond topK while returning only the selected document's handles", () => {
  const docs = Array.from({ length: 24 }, (_, i) => {
    const title = i === 0 ? "Beacon" : `Survey-${String.fromCharCode(96 + i)}`;
    const doc = scene(title.toLowerCase(), title, "Survey of the pier");
    doc.frontmatter.anchors = [
      { kind: "figure", file: title + ".docx", mediaPath: "assets/view.png" },
    ];
    return doc;
  });
  const wiki = corpus(...docs);
  const route = (query: string) => evaluateRouteCoverage(wiki, { query, topK: 1 });
  const tied = route("Find the original image of the pier.");
  expect(tied.ambiguousVisualSceneIds).toHaveLength(6);
  expect(tied.matchedScenes).toHaveLength(1);
  expect(tied.evidenceHandles.map((h) => h.sceneId)).toEqual([tied.matchedScenes[0]!.id]);
  const named = route("Inspect the original image in Beacon.docx.");
  expect(named.ambiguousVisualSceneIds).toBeUndefined();
  expect(named.evidenceHandles.map((h) => h.file)).toEqual(["Beacon.docx"]);
});

it.each(["pdf", "doc", "docx", "md", "markdown", "txt", "csv", "tsv"])(
  "resolves corpus filenames at document boundaries for .%s",
  (ext) => {
    const doc = scene("entry", "Notes");
    const file = "Atlas." + ext;
    doc.frontmatter.anchors = [{ kind: "section", file: "dir/" + file }];
    const wiki = corpus(doc);
    const targets = (text: string) => extractResolvedTargets(wiki, [text]);
    const [target] = targets(file);
    expect(target?.label).toBe(file);
    for (const text of [file + ".", "dir/" + file, file + " 第 4 页"]) {
      expect(targets(text)).toHaveLength(1);
      expect(matchesTarget(text, target!)).toBe(true);
    }
    const otherFile = "My" + file;
    expect(targets(otherFile).map((t) => t.label)).toEqual([otherFile]);
    expect(matchesTarget(otherFile, target!)).toBe(false);
    const dotted = "foo." + file;
    expect(targets(dotted).map((t) => t.label)).toEqual([dotted]);
    expect(matchesTarget(dotted, target!)).toBe(false);
    expect(targets(file + ".bak")).toEqual([]);
    expect(matchesTarget(file + ".bak", target!)).toBe(false);
    expect(targets("https://example.org/" + file)).toEqual([]);
  },
);
