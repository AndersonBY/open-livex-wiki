import type { RouteEvidenceRequest } from "../src/browser.js";
import { expect, it } from "vitest";
import { discoverScenes, evaluateRouteCoverage } from "../src/browser.js";
import {
  extractQueriedPageSpec,
  extractQueriedPages,
  normalizePageIntervals,
  subtractIntervals,
} from "../src/coverage/pages.js";
import { extractResolvedTargets } from "../src/coverage/targets.js";
import { corpus, scene } from "./discovery-fixture.js";

function report(id: string, file: string, pages = [1, 2]) {
  const doc = scene(id, "Harbor.pdf", "Absent.pdf and NoHarbor.pdf appear in the bibliography.");
  doc.frontmatter.anchors = pages.map((p) => ({
    kind: "figure",
    file,
    caption: `Figure ${p}`,
    pageRange: [p, p],
    mediaPath: `${id}/page-${p}.png`,
  }));
  return doc;
}
const docs = [
  report("archive", "Old North Harbor.pdf"),
  report("survey", "North Harbor.pdf"),
  report("original", "Harbor.pdf"),
];
const wiki = corpus(...docs);

it.each([1, 4])("resolves only the named source and its media at topK %i", (topK) => {
  for (const doc of docs) {
    const file = doc.frontmatter.anchors![0]!.file;
    for (const surface of [file, `《${file}》`, `"${file}"`, `‘${file}’`, `\`${file}\``]) {
      for (const targets of [undefined, [file]]) {
        const route = evaluateRouteCoverage(wiki, {
          query: `Read the original plots in ${surface}.`,
          targets,
          topK,
        });
        expect(route.coveredTargets).toEqual([file]);
        expect(route.missingTargets).toEqual([]);
        expect(route.satisfiedModalities).toEqual(["figure"]);
        expect(route.ambiguousVisualSceneIds).toBeUndefined();
        expect(route.evidenceHandles.map((h) => h.mediaPath)).toEqual([
          `${doc.sceneId}/page-1.png`,
          `${doc.sceneId}/page-2.png`,
        ]);
      }
    }
  }
});

it("recovers the exact file outside the top ranked scene and distinguishes filenames from captions", () => {
  const query = "archive";
  expect(discoverScenes(wiki, { query, limit: 1 })[0]?.id).toBe("library/archive");
  const route = evaluateRouteCoverage(wiki, {
    query,
    queries: [query],
    targets: ["Harbor.pdf"],
    topK: 1,
  });
  expect(route.matchedScenes.map((s) => s.id)).toEqual(["library/original"]);
  expect(route.coveredTargets).toEqual(["Harbor.pdf"]);
  expect(
    evaluateRouteCoverage(wiki, { query: 'Check the "North Harbor.pdf" figure on page 1.' })
      .satisfiedModalities,
  ).toEqual(["figure"]);
});

it("isolates missing sources even when their names occur in retrieved prose", () => {
  for (const file of ["Absent.pdf", "NoHarbor.pdf", "Absent Harbor.pdf"]) {
    for (const targets of [undefined, [file]]) {
      const route = evaluateRouteCoverage(wiki, {
        query: `Read the original plot in ${file.includes(" ") ? `"${file}"` : file}.`,
        targets,
      });
      expect(route).toMatchObject({
        coveredTargets: [],
        missingTargets: [file],
        satisfiedModalities: [],
        missingModalities: ["figure"],
        evidenceHandles: [],
      });
      expect(route.ambiguousVisualSceneIds).toBeUndefined();
    }
  }
  expect(
    evaluateRouteCoverage(wiki, { query: "Read original plots in Harbor.pdf", domainId: "other" })
      .missingTargets,
  ).toEqual(["Harbor.pdf"]);
});

it("normalizes source paths, preserves label casing and consumes filename spans before designators", () => {
  const doc = scene("notes", "Survey");
  doc.frontmatter.sources = [{ source: "library", path: "./archive/technical/Doc2.docx" }];
  const library = corpus(doc);
  const target = ".\\TECHNICAL\\Doc2.docx";
  const query = "Read 《technical/Doc2.docx》 and absent.PDF (see https://example.org/linked.pdf)";
  expect(
    extractResolvedTargets(library, [query], [target]).map((t) => [
      t.label,
      t.sourceFile,
      t.designatorVariants,
    ]),
  ).toEqual([
    [target, true, []],
    ["absent.PDF", true, []],
  ]);
  expect(evaluateRouteCoverage(library, { query, targets: [target] })).toMatchObject({
    coveredTargets: [target],
    missingTargets: ["absent.PDF"],
  });
});

const sameBasename = corpus(
  report("root", "Alpha.pdf", [1, 3]),
  report("nested", "乙/Alpha.pdf", [1, 3]),
  report("other", "Beta.pdf", [2]),
);

it.each([
  ["Alpha.pdf", "Alpha.pdf"],
  ['"Alpha.pdf"', "Alpha.pdf"],
  ["乙/Alpha.pdf", "乙/Alpha.pdf"],
] as const)("resolves %s to its exact corpus path", (surface, file) => {
  expect(extractResolvedTargets(sameBasename, [surface])).toMatchObject([
    { label: file, exactSourcePath: true },
  ]);
  for (const options of [
    { query: `Read the figure in ${surface} on page 1.` },
    { query: "Read the figure on page 1.", targets: [file] },
  ]) {
    expect(evaluateRouteCoverage(sameBasename, options)).toMatchObject({
      coveredTargets: [file],
      missingTargets: [],
      evidenceHandles: [{ file, pageRange: [1, 1] }],
    });
  }
});

it("binds coordinated page requests to the root files", () => {
  const route = evaluateRouteCoverage(sameBasename, {
    query: "请读Alpha.pdf第3页和Beta.pdf第2页的原图。",
  });
  expect(route.coveredTargets).toEqual(["Alpha.pdf", "Beta.pdf"]);
  expect(route.missingModalities).toEqual([]);
  expect(route.evidenceHandles.map(({ file, pageRange }) => [file, pageRange]).sort()).toEqual([
    ["Alpha.pdf", [3, 3]],
    ["Beta.pdf", [2, 2]],
  ]);
});

it("falls back to both directory matches when the basename has no exact corpus path", () => {
  const library = corpus(report("east", "east/Report.pdf"), report("west", "west/Report.pdf"));
  const query = 'Read the figure in "Report.pdf" on page 1.';
  const targets = extractResolvedTargets(library, [query]);
  expect(targets).toMatchObject([{ label: "Report.pdf", sourceFile: true }]);
  expect(targets[0]?.exactSourcePath).toBeUndefined();
  const route = evaluateRouteCoverage(library, { query });
  expect(route.coveredTargets).toEqual(["Report.pdf"]);
  expect(route.evidenceHandles.map(({ file }) => file).sort()).toEqual([
    "east/Report.pdf",
    "west/Report.pdf",
  ]);
});

it.each([
  [
    "pages 1, 2, and 4",
    [
      [1, 2],
      [4, 4],
    ],
  ],
  [
    "pages 1, 2 & 4",
    [
      [1, 2],
      [4, 4],
    ],
  ],
  [
    "pp. 1 and p. 4",
    [
      [1, 1],
      [4, 4],
    ],
  ],
  ["pp. 1, 2", [[1, 2]]],
  ["p. 4", [[4, 4]]],
  ["page 1 and again on page 2", [[1, 2]]],
  ["each of pages 1-2", [[1, 2]]],
  ["第 1、2 页", [[1, 2]]],
  [
    "第1页及第4页",
    [
      [1, 1],
      [4, 4],
    ],
  ],
  ["分别检查第 1 至 2 页", [[1, 2]]],
  [
    "pages 1-2, 4",
    [
      [1, 2],
      [4, 4],
    ],
  ],
  [
    "page 1 and page 3",
    [
      [1, 1],
      [3, 3],
    ],
  ],
] as const)("requires every page in %s", (locator, values) => {
  const spec = extractQueriedPageSpec([locator + " https://example.org:9/path"]);
  expect(spec.pages).toEqual(values);
  expect(spec.requiredPages).toEqual(spec.pages);
});

it.each([
  "pages 3–5",
  "pages from 3 to 5",
  "pages 3-5",
  "page 3 through page 5",
  "pp. 3 thru p. 5",
  "pages 3—5",
  "第3页至第5页",
])("uses %s as a search range", (locator) => {
  expect(extractQueriedPageSpec([locator]).requiredPages).toEqual([]);
  expect(extractQueriedPages([locator])).toEqual([[3, 5]]);
});

it.each([
  ["Inspect an original plot on each of pages 1 and 2 of Harbor.pdf.", true],
  ["Inspect an original plot on each of pages 1 and 4 of Harbor.pdf.", false],
  ["Inspect an original plot on each of pages 1-2 of Harbor.pdf.", true],
  ["Read figures on page 1 and again on page 2 of Harbor.pdf.", true],
  ["Read figures on every page 1-2 of Harbor.pdf.", true],
  ["Read the original plots in Harbor.pdf on pages 1 and 4.", false],
  ["请分别核查 Harbor.pdf 第 1 页和第 4 页的原图。", false],
  ["核查 Harbor.pdf 第 1、2 页的原图。", true],
  ["Read Figure 1 and Figure 2 on pages 1 and 2 of Harbor.pdf.", true],
] as const)("checks page-specific figures for %s", (query, complete) => {
  const route = evaluateRouteCoverage(wiki, { query, topK: 1 });
  if (query.startsWith("Inspect an original")) expect(route.requiresLivePixelInspection).toBe(true);
  expect(route.satisfiedModalities).toEqual(complete ? ["figure"] : []);
  expect(route.missingModalities).toEqual(complete ? [] : ["figure"]);
  if (!complete) expect(route.reasons.join(" ")).toContain("missing figure on page 4");
  expect(route.evidenceHandles.map((h) => h.mediaPath)).toEqual(
    complete ? ["original/page-1.png", "original/page-2.png"] : ["original/page-1.png"],
  );
});

it("assigns coordinated page lists to the exact filename in each branch", () => {
  const route = evaluateRouteCoverage(wiki, {
    query: "Inspect original plots in North Harbor.pdf on pages 1 and 4 and Harbor.pdf on page 2.",
    topK: 1,
  });
  expect(route.missingModalities).toEqual(["figure"]);
  expect(route.reasons.join(" ")).toContain("library/survey (missing figure on page 4)");
  expect(route.evidenceHandles.map((h) => h.mediaPath).sort()).toEqual([
    "original/page-2.png",
    "survey/page-1.png",
  ]);
});

it.each([
  ['"Unknown (v2).pdf"', "Unknown (v2).pdf"],
  ["《Unknown (v2).pdf》", "Unknown (v2).pdf"],
  ['"sub/Known (v2).pdf"', "sub/Known (v2).pdf"],
  ["'O'Brien [v2].pdf'", "O'Brien [v2].pdf"],
  ["sub/Harbor.pdf", "sub/Harbor.pdf"],
  ["«[A & B] + O'Brien, v2; final.pdf»", "[A & B] + O'Brien, v2; final.pdf"],
])("consumes the entire unknown filename %s", (surface, file) => {
  const library = corpus(report("edition", "Known (v2).pdf"), ...docs);
  const query = `Read the original plots in ${surface}.`;
  expect(extractResolvedTargets(library, [query])).toMatchObject([
    { label: file, sourceFile: true, designatorVariants: [] },
  ]);
  expect(evaluateRouteCoverage(library, { query })).toMatchObject({
    coveredTargets: [],
    missingTargets: [file],
    satisfiedModalities: [],
    missingModalities: ["figure"],
    evidenceHandles: [],
  });
});

it("keeps ordinary words following a slash outside the filename", () => {
  const query = "Read the ratio a/b in Report.pdf";
  expect(extractResolvedTargets(wiki, [query]).map((t) => t.label)).toEqual(["Report.pdf"]);
});

it.each([
  ["every page from page 1 to page 3", false],
  ["pages 1-3 with a plot on every page", false],
  ["pages 1-3 with a plot on each page", false],
  ["第1页至第3页，每一页都需要有原图", false],
  ["第1至3页，逐一页核查原图", false],
  ["all pages 1-3", false],
  ["in pages 1-3", true],
] as const)("checks distributive coverage for %s", (locator, complete) => {
  const route = evaluateRouteCoverage(wiki, {
    query: `Read original plots in Harbor.pdf ${locator}.`,
  });
  expect(route.satisfiedModalities).toEqual(complete ? ["figure"] : []);
  expect(route.missingModalities).toEqual(complete ? [] : ["figure"]);
  if (!complete) expect(route.reasons.join(" ")).toContain("missing figure on page 3");
});

it.each([
  ["1 to 502", [1, 251, 502], "2-250, 252-501"],
  ["2 to 503", [251, 502], "2-250, 252-501, 503"],
  ["1 to 520", [1, 251, 502], "2-250, 252-501, 503-520"],
] as const)("returns every available figure and exact gaps on pages %s", (range, pages, gaps) => {
  const doc = report("large", "Harbor.pdf", [1, 251, 502]);
  doc.frontmatter.anchors!.push({ kind: "document", file: "Harbor.pdf", pageRange: [1, 503] });
  const route = evaluateRouteCoverage(corpus(doc), {
    query: `Read original plots in Harbor.pdf on each of pages ${range}.`,
  });
  expect(route).toMatchObject({ satisfiedModalities: [], missingModalities: ["figure"] });
  expect(
    route.evidenceHandles
      .filter((h) => h.kind === "figure")
      .map((h) => h.pageRange![0])
      .sort((a, b) => a - b),
  ).toEqual(pages);
  expect(route.reasons.join(" ")).toContain(`(missing figure on page ${gaps})`);
});

it("subtracts overlapping, adjacent, and spanning intervals at safe bounds", () => {
  const covered = normalizePageIntervals([
    [8, 12],
    [7, 7],
    [9, 10],
    [14, 1_000_000],
    [0, 4],
    [1, 1_000_001],
    [1.5, 2],
    [4, 3],
    [1, NaN],
  ]);
  expect(covered).toEqual([
    [7, 12],
    [14, 1_000_000],
  ]);
  expect(
    subtractIntervals(
      [
        [3, 8],
        [10, 16],
        [20, 1_000_000],
      ],
      covered,
    ),
  ).toEqual([
    [3, 6],
    [13, 13],
  ]);
});

it.each([
  ["figure", "original plots"],
  ["table", "tables"],
] as const)("retains known %s evidence when another file is unresolved", (kind, noun) => {
  const doc = report("east", "east/Harbor.pdf", [1, 4]);
  for (const a of doc.frontmatter.anchors!) a.kind = kind;
  const route = evaluateRouteCoverage(corpus(doc), {
    query: `Read ${noun} in "east/Harbor.pdf" on page 1 and "Absent.pdf" on page 4.`,
  });
  expect(route).toMatchObject({
    coveredTargets: ["east/Harbor.pdf"],
    missingTargets: ["Absent.pdf"],
    satisfiedModalities: [],
    missingModalities: [kind],
    evidenceHandles: [{ kind, file: "east/Harbor.pdf", pageRange: [1, 1] }],
  });
});

it("keeps figures and tables attached to their file in a scene with multiple documents", () => {
  const doc = report("collection", "Harbor.pdf", [1]);
  doc.frontmatter.anchors!.push(
    { kind: "table", file: "Harbor.pdf", caption: "Depth", pageRange: [1, 1] },
    ...report("neighbor", "North Harbor.pdf", [2]).frontmatter.anchors!,
    { kind: "table", file: "North Harbor.pdf", caption: "Depth", pageRange: [2, 2] },
  );
  for (const mod of ["table", "figure"] as const) {
    const route = evaluateRouteCoverage(corpus(doc), {
      query: `Read the ${mod} on pages 1 and 2 in Harbor.pdf`,
    });
    expect(route.missingModalities).toEqual([mod]);
    expect(route.reasons.join(" ")).toContain(`missing ${mod} on page 2`);
    expect(new Set(route.evidenceHandles.map((h) => h.file))).toEqual(new Set(["Harbor.pdf"]));
  }
});

it("emits no handles for unmatched caller targets even when discovery finds related scenes", () => {
  const route = evaluateRouteCoverage(wiki, {
    query: "Read the original plot for Harbor",
    targets: ["unlisted survey series"],
  });
  expect(route.matchedScenes.length).toBeGreaterThan(0);
  expect(route.missingTargets).toEqual(["unlisted survey series"]);
  expect(route.satisfiedModalities).toEqual([]);
  expect(route.evidenceHandles).toEqual([]);
});

it("requires individual pages by default and treats ranges as search windows", () => {
  const doc = report("sparse", "Sparse.pdf", [1, 3]);
  doc.frontmatter.sources = [{ source: "library", path: "Sparse.pdf", pageCount: 4 }];
  const library = corpus(doc);
  const check = (pages?: RouteEvidenceRequest["pages"], everyPage?: boolean) =>
    evaluateRouteCoverage(library, {
      requests: [{ source: "Sparse.pdf", pages, everyPage, modalities: ["figure"] }],
    });
  expect(check([1, 3]).satisfiedModalities).toEqual(["figure"]);
  expect(check([1, 2]).reasons.join(" ")).toContain("missing figure on page 2");
  expect(check([[1, 3]]).satisfiedModalities).toEqual(["figure"]);
  expect(check([[1, 3]], true).reasons.join(" ")).toContain("missing figure on page 2");
  expect(check(undefined, true).reasons.join(" ")).toContain("missing figure on page 2, 4");
  expect(check([1, 2], false).satisfiedModalities).toEqual(["figure"]);
  expect(check([[4, 5]]).missingModalities).toEqual(["figure"]);
  const range = { start: 1, end: 3 };
  for (const flag of [false, undefined])
    expect(check([range], flag).satisfiedModalities).toEqual(["figure"]);
  expect(check([range], true).reasons.join(" ")).toContain("missing figure on page 2");
  expect(check([3, range]).satisfiedModalities).toEqual(["figure"]);
  expect(check([2, range]).missingModalities).toEqual(["figure"]);
  expect(() => check([{ start: 5, end: 1 }])).toThrow(/Page range start/);
});

it("accepts 25 and 100 structured requests and rejects 101", () => {
  const batch = (n: number) =>
    evaluateRouteCoverage(wiki, {
      requests: Array.from({ length: n }, () => ({ sceneId: docs[0]!.id })),
    });
  for (const n of [25, 100]) expect(batch(n).coveredTargets).toHaveLength(n);
  expect(() => batch(101)).toThrow(/100/);
});

it.each([
  "Sample.pdfx",
  "Ledger.xlsx",
  "Slides.pptx",
  "chart.png",
  "DATA.JSON",
  "archive.zip",
  '"Unknown Sample.pdfx"',
  "《Annual Ledger.xlsx》",
])("keeps %s from leaking another source's figures", (surface) => {
  const file = surface.replace(/^["《]|["》]$/g, "");
  expect(
    evaluateRouteCoverage(wiki, { query: `Find the Harbor figure in ${surface}.` }),
  ).toMatchObject({
    missingTargets: [file],
    evidenceHandles: [],
    missingModalities: ["figure"],
    satisfiedModalities: [],
  });
});

it.each([
  "3.14",
  "v1.2",
  "fig.2",
  "Rev.2",
  "p.1",
  "pp.1",
  "https://example.com/a",
  "example.com",
  "example.com/path/chart.png",
  '"https://example.org/Slides.pptx"',
  "sentence.Next",
  "client.getItem",
  "Company.LTD",
])("keeps %s out of missing targets", (token) => {
  expect(evaluateRouteCoverage(wiki, { query: token }).missingTargets).toEqual([]);
});

it("binds hints, pages and modalities to each request in a shared scene", () => {
  const doc = report("collection", "First.pdf", [1, 3]);
  doc.frontmatter.anchors!.push(
    { kind: "table", file: "Second.pdf", caption: "Table 7", pageRange: [3, 3] },
    { kind: "figure", file: "Second.pdf", caption: "Figure 1", pageRange: [1, 1] },
    { kind: "table", file: "First.pdf", caption: "Table 7", pageRange: [3, 3] },
  );
  const requests = [
    { source: "Second.pdf", visualHint: "Table 7", pages: [3] },
    { source: "First.pdf", visualHint: "Figure 1", pages: [1] },
  ];
  const library = corpus(doc);
  const route = evaluateRouteCoverage(library, {
    requests,
    query: "Wrong.pdf page 99",
    targets: ["Wrong.pdf"],
  });
  expect(route).toMatchObject({
    coveredTargets: ["Second.pdf", "First.pdf"],
    missingTargets: [],
    satisfiedModalities: ["table", "figure"],
    requiresLivePixelInspection: true,
  });
  expect(route.evidenceHandles.map((h) => [h.file, h.kind, h.pageRange])).toEqual([
    ["Second.pdf", "table", [3, 3]],
    ["First.pdf", "figure", [1, 1]],
  ]);
  const gaps = evaluateRouteCoverage(library, {
    requests: [requests[0]!, { ...requests[1]!, visualHint: "Figure 3" }],
  });
  expect(gaps.satisfiedModalities).toEqual(["table"]);
  expect(gaps.missingModalities).toEqual(["figure"]);
});

it("keeps repeated requests for one file in caller order and checks bare visual hints", () => {
  const doc = report("survey", "Survey.pdf", [1, 2]);
  const anchors = doc.frontmatter.anchors!;
  anchors[0]!.caption = "Depth scatter";
  anchors[1]!.caption = "Depth histogram";
  anchors.push({
    kind: "section",
    file: "Survey.pdf",
    sectionTitle: "Transects",
    pageRange: [2, 2],
  });
  const library = corpus(doc);
  const route = evaluateRouteCoverage(library, {
    requests: [
      { source: "Survey.pdf", pages: [2], modalities: ["section"], visualHint: "Transects" },
      { source: "Survey.pdf", pages: [1], modalities: ["figure"], visualHint: "scatter" },
      { source: "Survey.pdf", pages: [2], modalities: ["figure"], visualHint: "scatter" },
    ],
  });
  expect(route.satisfiedModalities).toEqual(["section"]);
  expect(route.missingModalities).toEqual(["figure"]);
  expect(route.evidenceHandles.map((h) => [h.kind, h.pageRange])).toEqual([
    ["section", [2, 2]],
    ["figure", [1, 1]],
  ]);
});

it("requires the declared owner of image assets to match the requested document", () => {
  const doc = report("owner", "Notes.pdf", []);
  doc.frontmatter.sources = [{ source: "notes", path: "Notes.pdf" }];
  doc.frontmatter.anchors = ["foreign", "notes"].map((source) => ({
    source,
    file: source + ".png",
    mediaPath: source + ".png",
    pageRange: [1, 1],
  }));
  const route = evaluateRouteCoverage(corpus(doc), {
    requests: [{ source: "Notes.pdf", modalities: ["figure"] }],
  });
  expect(route.requiresLivePixelInspection).toBe(true);
  expect(route.evidenceHandles.map((h) => h.source)).toEqual(["notes"]);
});
