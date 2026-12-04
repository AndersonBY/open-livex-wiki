import { expect, it } from "vitest";
import { evaluateRouteCoverage, type RouteEvidenceRequest } from "../src/browser.js";
import { extractResolvedTargets, fileBoundaryPattern } from "../src/coverage/targets.js";
import { corpus, scene } from "./discovery-fixture.js";

function document(id: string, file: string, domain = "library") {
  const doc = scene(id, file, "", domain);
  doc.frontmatter.anchors = [
    {
      kind: "figure",
      file,
      caption: "Inspection image",
      pageRange: [1, 1],
      mediaPath: id + ".png",
    },
  ];
  return doc;
}
const files = [
  "和风 A.pdf",
  "第 3 期 A.pdf",
  "old quarterly Atlas.pdf",
  "和田/西册/Weir.pdf",
  "Draft (Rev 3), Final.pdf",
];
const library = corpus(
  ...files.map((file, i) => document("doc-" + i, file)),
  document("root", "Weir.pdf"),
);

it.each(files)("resolves the caller's literal source %s", (source) => {
  const result = evaluateRouteCoverage(library, { requests: [{ source, modalities: ["figure"] }] });
  expect(result).toMatchObject({
    resolutionMode: "structured_requests",
    coveredTargets: [source],
    missingTargets: [],
    requiresLivePixelInspection: true,
  });
  expect(result.evidenceHandles.map((h) => h.file)).toEqual([source]);
});

it("prefers a root path to nested duplicates and binds a unique suffix exclusively", () => {
  for (const [source, expected] of [
    ["weir.pdf", "Weir.pdf"],
    ["  Weir.pdf  ", "Weir.pdf"],
    [".\\西册\\weir.pdf", files[3]!],
  ] as const) {
    const result = evaluateRouteCoverage(library, { requests: [{ source }] });
    expect(result.coveredTargets).toEqual([source]);
    expect(result.evidenceHandles.map((h) => h.file)).toEqual([expected]);
  }
});

it("reports ambiguity with sorted corpus paths, omitting unrelated handles", () => {
  const west = document("west", "west\\Station.pdf", "west");
  const east = document("east", "east/Station.pdf", "east");
  const wiki = corpus(west, east, document("other", "Other.pdf"));
  const request = { source: "Station.pdf", modalities: ["figure"] } as const;
  const result = evaluateRouteCoverage(wiki, {
    query: "Other.pdf",
    requests: [request, { source: "Other.pdf" }],
  });
  expect(result).toMatchObject({
    decision: "escalate_to_agent",
    coverageRatio: 0.5,
    coveredTargets: ["Other.pdf"],
    missingModalities: ["figure"],
    satisfiedModalities: [],
    ambiguousSources: { "Station.pdf": ["east/Station.pdf", "west/Station.pdf"] },
  });
  expect(result.reasons).toContain(
    'Ambiguous source "Station.pdf" matches multiple corpus files: east/Station.pdf, west/Station.pdf. Specify the relative path.',
  );
  expect(result.reasons).not.toContain("Zero wiki scenes matched the query");
  expect(result.reasons.join(" ")).toContain(
    "Station.pdf (ambiguous source matches: east/Station.pdf, west/Station.pdf)",
  );
  expect(result.evidenceHandles.map((h) => h.file)).toEqual(["Other.pdf"]);
  const scoped = evaluateRouteCoverage(wiki, { domainId: "east", requests: [request] });
  expect(scoped.ambiguousSources).toBeUndefined();
  expect(scoped.evidenceHandles.map((h) => h.sceneId)).toEqual([east.id]);
});

it("binds scene IDs directly and intersects the scene with a supplied source", () => {
  const doc = document("shelf", "east/Station.pdf");
  doc.frontmatter.anchors!.push(...document("other", "west/Station.pdf").frontmatter.anchors!);
  const wiki = corpus(doc, document("elsewhere", "east/Station.pdf"));
  expect(
    evaluateRouteCoverage(wiki, { requests: [{ sceneId: doc.id }] }).evidenceHandles.map(
      (h) => h.sceneId,
    ),
  ).toEqual([doc.id, doc.id]);
  expect(
    evaluateRouteCoverage(wiki, { requests: [{ sceneId: doc.id, source: "west/Station.pdf" }] }),
  ).toMatchObject({
    coveredTargets: [doc.id],
    evidenceHandles: [{ sceneId: doc.id, file: "west/Station.pdf" }],
  });
  for (const [sceneId, domainId] of [
    [doc.id, "outside"],
    ["library/missing", "library"],
  ] as const)
    expect(
      evaluateRouteCoverage(wiki, { domainId, requests: [{ sceneId }], query: "Station.pdf" }),
    ).toMatchObject({
      missingTargets: [sceneId],
      evidenceHandles: [],
    });
});

it.each([
  "../secret.pdf",
  "https://example.com/a.pdf",
  "east/../Weir.pdf",
  "和田/西册/missing.pdf",
  "和暖 A.pdf",
])("keeps unresolved sources isolated: %s", (source) => {
  expect(
    evaluateRouteCoverage(library, {
      query: "Weir.pdf page 1",
      requests: [{ source, modalities: ["figure"] }],
    }),
  ).toMatchObject({
    coveredTargets: [],
    missingTargets: [source],
    evidenceHandles: [],
    missingModalities: ["figure"],
  });
});

it("resolves explicit entities and report editions independently of the discovery prose", () => {
  const wiki = corpus(document("series", "Annual 2024.pdf"), document("parts", "AX-12.md"));
  const result = evaluateRouteCoverage(wiki, {
    query: "Unrelated file.pdf page 99",
    requests: [{ target: "AX-12" }, { target: "Annual 2024" }],
  });
  expect(result.coveredTargets).toEqual(["AX-12", "Annual 2024"]);
  expect(result.missingTargets).toEqual([]);
  expect(result.evidenceHandles.map((h) => h.sceneId)).toEqual(["library/parts", "library/series"]);
  expect(
    evaluateRouteCoverage(wiki, { domainId: "outside", requests: [{ target: "AX-12" }] })
      .missingTargets,
  ).toEqual(["AX-12"]);
});

it("rejects invalid identities and page intervals before discovery", () => {
  expect(() => evaluateRouteCoverage(library, { query: " ", requests: [] })).toThrow(
    /query.*requests/i,
  );
  for (const request of [{}, { source: " " }, { target: "  ", sceneId: " " }])
    expect(() => evaluateRouteCoverage(library, { requests: [request] })).toThrow(
      /source, sceneId, or target/,
    );
  for (const pages of [
    [0],
    [-1],
    [1.25],
    [1_000_001],
    [NaN],
    [Infinity],
    [[2, 1]],
    [[1, 2, 3]],
    [[1]],
    [[0, 2]],
  ])
    expect(() =>
      evaluateRouteCoverage(library, {
        requests: [{ source: "Weir.pdf", pages } as RouteEvidenceRequest],
      }),
    ).toThrow(/page/i);
});

it("identifies explicit and heuristic resolution modes", () => {
  expect(
    evaluateRouteCoverage(library, { query: "Weir.pdf", targets: ["Weir.pdf"] }).resolutionMode,
  ).toBe("explicit_targets");
  expect(evaluateRouteCoverage(library, { query: "Weir.pdf" }).resolutionMode).toBe(
    "heuristic_query",
  );
});

it.each([
  '"Unlisted (v2).pdf"',
  "'Unlisted (v2).pdf'",
  "“Unlisted (v2).pdf”",
  "‘Unlisted (v2).pdf’",
  "《Unlisted (v2).pdf》",
  "«Unlisted (v2).pdf»",
  "`Unlisted (v2).pdf`",
])("extracts delimited %s without guessing prose", (surface) => {
  expect(extractResolvedTargets(library, ["Check " + surface + "."]).map((t) => t.label)).toEqual([
    "Unlisted (v2).pdf",
  ]);
});

it("recognizes structural paths, clean corpus boundaries and Han-adjacent ASCII names", () => {
  for (const name of ["a/b.csv", "missing.tsv", "月度报告.pdf", "éAlpha.pdf"])
    expect(extractResolvedTargets(library, [name]).map((t) => t.label)).toEqual([name]);
  expect(extractResolvedTargets(library, ["请读Weir.pdf第3页"]).map((t) => t.label)).toEqual([
    "Weir.pdf",
  ]);
  expect(extractResolvedTargets(library, ["https://example.com/Weir.pdf ../Weir.pdf"])).toEqual([]);
  expect(extractResolvedTargets(library, ['Read "../bad Weir.pdf"'])).toEqual([]);
  expect(fileBoundaryPattern("暖 Alpha.pdf").test("和暖 Alpha.pdf")).toBe(false);
  expect(fileBoundaryPattern("报告.pdf").test("月度报告.pdf")).toBe(false);
  expect(fileBoundaryPattern(files[0]!).test("《和风 A.pdf》")).toBe(true);
});
