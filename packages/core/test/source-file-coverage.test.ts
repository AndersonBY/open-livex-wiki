import { expect, it } from "vitest";
import { discoverScenes, evaluateRouteCoverage } from "../src/browser.js";
import { extractQueriedPageSpec, extractQueriedPages } from "../src/coverage/pages.js";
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
  report("ledger", "Harbor.pdf"),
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
  expect(route.matchedScenes.map((s) => s.id)).toEqual(["library/ledger"]);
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

it.each([
  ["pages 1, 2, and 4", [1, 2, 4]],
  ["pages 1, 2 & 4", [1, 2, 4]],
  ["pp. 1 and 4", [1, 4]],
  ["pp. 1, 2", [1, 2]],
  ["p. 4", [4]],
  ["page 1 and again on page 2", [1, 2]],
  ["each of pages 1-2", [1, 2]],
  ["第 1、2 页", [1, 2]],
  ["第 1 页和第 4 页", [1, 4]],
  ["分别检查第 1 至 2 页", [1, 2]],
  ["pages 1-2, 4", [1, 2, 4]],
] as const)("requires every page in %s", (locator, values) => {
  const spec = extractQueriedPageSpec([locator + " https://example.org:9/path"]);
  expect(spec.pages).toEqual(new Set(values));
  expect(spec.requiredPages).toEqual(spec.pages);
});

it.each(["pages 3–5", "pages 3 to 5", "pages 3-5"])("uses %s as a search range", (locator) => {
  expect(extractQueriedPageSpec([locator]).requiredPages.size).toBe(0);
  expect(extractQueriedPages([locator])).toEqual(new Set([3, 4, 5]));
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
    complete ? ["ledger/page-1.png", "ledger/page-2.png"] : ["ledger/page-1.png"],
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
    "ledger/page-2.png",
    "survey/page-1.png",
  ]);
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
