import { expect, it } from "vitest";
import {
  verifyEvidenceCitations,
  discoverScenes,
  rowsHeader,
  evaluateRouteCoverage,
  tokenizeDiscoveryQuery,
} from "../src/browser.js";
import { scene, corpus } from "./discovery-fixture.js";

it("binds SQL page IDs and typed pages to the physical frame, not a reproduced heading", () => {
  const doc = scene("directory", "Directory", "", "docs");
  const sibling = scene("other", "Other directory", "", "docs");
  const quote = "原始目录：north wing";
  const first = `Reprinted excerpt:\n\n## Page 2 (p.2)\n\n${quote}`;
  const second = "Second physical page.";
  const content = `# Source Pages\n<!-- olw-page-lengths: [${first.length},${second.length}] -->\n\n## Page 1 (p.1)\n\n${first}\n\n## Page 2 (p.2)\n\n${second}\n`;
  doc.details.push({
    name: "pages",
    title: "Source Pages",
    raw: content,
    content,
    frontmatter: {},
    filePath: "",
    relativePath: "pages.md",
  });
  for (const entry of [doc, sibling])
    entry.frontmatter.sources = [{ source: "docs", path: "directory.md", pageCount: 2 }];
  const verify = (input: Parameters<typeof verifyEvidenceCitations>[1][number]) =>
    verifyEvidenceCitations([doc, sibling], [{ quote, ...input }]).results[0];
  for (const page of [1, 2, 3]) {
    for (const input of [{ sceneId: doc.id, page }, { ref: `${doc.id}#p${page}` }]) {
      expect(verify(input)).toMatchObject(
        page === 1
          ? {
              valid: true,
              pageVerified: true,
              normalizedPageRef: "docs:1",
              resolvedSceneId: doc.id,
            }
          : { valid: false, pageVerified: false, issues: ["page_unverified"] },
      );
    }
  }
  for (const page of [0, -1, 1.5, NaN, Infinity])
    expect(verify({ sceneId: doc.id, page })?.issues).toContain("unknown_reference");
  for (const input of [
    { sceneId: sibling.id, ref: `${doc.id}#p1` },
    { page: 2, ref: `${doc.id}#p1` },
    { sceneId: doc.id, page: 2, ref: "docs:1" },
  ])
    expect(verify(input)?.issues).toContain("conflicting_reference");
  expect(verify({ ref: "docs:1", page: 1 })?.issues).toContain("ambiguous_reference");
  expect(verify({ sceneId: doc.id, ref: `${sibling.id}#p2 docs:1` })?.issues).toContain(
    "ambiguous_reference",
  );
  expect(verify({ ref: "directory.md", page: 1 })?.issues).toContain("filename_only_citation");
});

it.each([
  ["N14.csv", ","],
  ["R82.tsv", "\t"],
])("grounds physical page citations in complete records from %s", (file, delimiter) => {
  const doc = scene(file.slice(0, 3).toLowerCase(), file, "Markdown preview only", "docs");
  doc.frontmatter.sources = [{ source: "docs", path: file }];
  const header = ["Region", "Visits"].join(delimiter);
  const row = ["North  Bay", "480"].join(delimiter);
  const raw = `${rowsHeader}${header}\r\n${row}\r\n`;
  doc.details.push({
    name: "rows",
    raw,
    content: raw,
    title: file,
    filePath: "",
    relativePath: "rows.md",
    frontmatter: {},
  });
  for (const scope of [{ ref: `${doc.id}#p1` }, { sceneId: doc.id, page: 1 }]) {
    const verify = (quote: string) =>
      verifyEvidenceCitations([doc], [{ ...scope, quote }]).results[0];
    for (const [quote, rowNumber, exactMatch] of [
      [row, 1, true],
      [header, 0, true],
      ["North Bay", 1, false],
    ] as const)
      expect(verify(quote)).toMatchObject({
        valid: true,
        pageVerified: true,
        exactMatch,
        matchedLocation: { kind: "row", carrier: "rows_detail", rowNumber },
      });
    for (const quote of [row.slice(0, -1), row.replace("480", "481"), doc.content])
      expect(verify(quote)).toMatchObject({
        valid: false,
        pageVerified: false,
        issues: ["page_unverified"],
      });
  }
});

it("preserves timestamp and clock spans, including seconds and offsets", () => {
  for (const [raw, primary] of [
    ["2011-12-30  09:59", "2011-12-30 09:59"],
    ["2011-12-30T09:59:00.001+0430", "2011-12-30t09:59:00.001+0430"],
  ]) {
    const g = tokenizeDiscoveryQuery(`UTC ${raw}`).groups.at(-1);
    expect(g).toMatchObject({
      primary,
      isTechnicalIdentifier: true,
      isCompoundTimestamp: true,
      subTokens: [primary!.slice(0, 10), primary!.slice(11)],
    });
  }
  expect(tokenizeDiscoveryQuery("09:59").groups).toMatchObject([
    { primary: "09:59", isTechnicalIdentifier: true },
  ]);
});
it("returns both exact pages for a timestamp pair or a slash-qualified entity pair", () => {
  const zones = ["Zone/Alpha", "Zone/Beta", "Zone/Upper_Delta"];
  const clocks = ["09:57", "09:58", "09:59", "10:00", "10:01", "10:02"];
  const docs = zones.flatMap((zone) =>
    clocks.map((time, i) =>
      scene(
        `p-00${i + 1}`,
        "Clock record",
        `UTC 2011-12-30 ${time} ${zone} offset -600`,
        zone.toLowerCase().replace(/[/_]/g, "-"),
      ),
    ),
  );
  docs.push(scene("local", "Clock record", "local 2011-12-30 09:59 Zone/Alpha", "zone-alpha"));
  for (let i = 0; i < 42; i++) docs.push(scene(`note-${i}`, "Archive", "Other records"));
  const w = corpus(...docs);
  const run = (a: string, b: string) =>
    discoverScenes(w, { query: `${a} 的记录与 ${b} 的记录`, limit: 2 })
      .map((d) => d.id)
      .sort();
  expect(run("UTC 2011-12-30 09:59 Zone/Alpha", "UTC 2011-12-30 10:00 Zone/Alpha")).toEqual([
    "zone-alpha/p-003",
    "zone-alpha/p-004",
  ]);
  expect(run("UTC 2011-12-30 10:00 Zone/Beta", "UTC 2011-12-30 10:00 Zone/Upper_Delta")).toEqual([
    "zone-beta/p-004",
    "zone-upper-delta/p-004",
  ]);
  for (const [first, second] of [
    ["UTC 2011-12-30 09:59", "UTC 2011-12-30 10:00"],
    ["UTC 2011-12-30 09:59:00", "UTC 2011-12-30 10:00:00"],
    ["2011-12-30 09:59 UTC", "2011-12-30 10:00 GMT"],
    ["2011-12-30T09:59:00Z", "2011-12-30T10:00:00Z"],
    ["2011-12-30T15:29:00+05:30", "2011-12-30T15:30:00+0530"],
    ["2011-12-30T06:29:00-03:30", "2011-12-30T06:30:00-0330"],
    ["2011-12-30T06:29:00−03:30", "2011-12-30T06:30:00−03:30"],
  ] as const) {
    expect(run(`${first} Zone/Alpha`, `${second} Zone/Alpha`), first).toEqual([
      "zone-alpha/p-003",
      "zone-alpha/p-004",
    ]);
    expect(run(`${first} Zone/Beta`, `${first} Zone/Upper_Delta`), first).toEqual([
      "zone-beta/p-003",
      "zone-upper-delta/p-003",
    ]);
  }
  const domainOnly = docs.map((doc) => ({
    ...doc,
    content: doc.content.replace(/Zone\/[A-Za-z_]+/g, ""),
  }));
  const hits = discoverScenes(corpus(...domainOnly), {
    query: "UTC 2011-12-30 10:00 Zone/Beta and UTC 2011-12-30 10:00 Zone/Upper_Delta",
    limit: 2,
  });
  expect(hits.map((d) => d.id).sort()).toEqual(["zone-beta/p-004", "zone-upper-delta/p-004"]);
});

it("verifies page IDs, handles, delivery, required groups and verbatim text", () => {
  const a = scene("p-008", "Charts", "Measured   flow\nwas stable.");
  const b = scene("notes", "Appendix", "Other evidence.");
  a.frontmatter.anchors = [
    { kind: "figure", file: "Ledger.pdf", caption: "Flow trend", pageRange: [8, 8] },
  ];
  b.frontmatter.anchors = [
    {
      kind: "section",
      file: "Ledger.pdf",
      handle: "SEC-4",
      sectionTitle: "Appendix",
      pageRange: [9, 9],
    },
  ];
  const w = corpus(a, b);
  const ref = evaluateRouteCoverage(w, { query: "Flow figure" }).evidenceHandles.find(
    (h) => h.sceneId === a.id,
  )!.handle;
  const valid = verifyEvidenceCitations(
    w,
    [
      { ref: `[${ref}]`, quote: "Flow trend" },
      { ref: "library:8", quote: "Measured flow was stable." },
      { sceneId: a.id, ref: "Ledger.pdf", quote: "was stable." },
      { handle: "SEC-4", quote: "Appendix" },
      { ref: "library:9", quote: "Other evidence." },
    ],
    { allowedSceneIds: ["library:8", "library:9"], requiredSceneGroups: [[a.id], ["library:9"]] },
  );
  expect(valid).toMatchObject({
    valid: true,
    verifiedCount: 5,
    coveredSceneIds: [a.id, b.id],
    coveredPageRefs: ["library:8", "library:9"],
  });
  const invalid = verifyEvidenceCitations(
    w.scenes.values(),
    [
      { ref: "Ledger.pdf", quote: "Other evidence." },
      { ref: "library:9", quote: "Appendix" },
      { ref: a.id, quote: "Measured flow" },
      { ref: "unknown" },
      { ref: "https://example.com/library:8", quote: "stable" },
    ],
    { allowedSceneIds: [a.id], requiredSceneGroups: [["library:8"]], normalizeWhitespace: false },
  );
  expect(invalid).toMatchObject({
    valid: false,
    invalidCount: 5,
    missingRequiredGroups: [["library:8"]],
    results: [
      { issues: ["filename_only_citation"], candidateSceneIds: [b.id] },
      { issues: ["undelivered_scene"] },
      { issues: ["unverified_quote"] },
      { issues: ["unknown_reference", "missing_quote"] },
      { issues: ["unknown_reference"] },
    ],
  });
  expect(verifyEvidenceCitations(w, [{ ref: a.id }], { requireQuote: false }).valid).toBe(true);
});

it("canonicalizes only explicit zones and preserves seconds and fractional precision", () => {
  const keys = (s: string) =>
    tokenizeDiscoveryQuery(s).groups.flatMap((g) =>
      g.canonicalInstant ? [g.canonicalInstant] : [],
    );
  expect(
    keys("UTC 2024-02-29 23:59:15 and 2024-03-01T00:59:45+0100 and 2024-02-29 23:59 GMT"),
  ).toEqual(["utc@2024-02-29t23:59:15z", "utc@2024-02-29t23:59:45z", "utc@2024-02-29t23:59z"]);
  expect(keys("GMT 2024-03-01T00:59:00.00100+0100")).toEqual(["utc@2024-02-29t23:59:00.001z"]);
  for (const text of [
    "local 2024-02-29 23:59",
    "local 2024-02-29 23:59 UTC",
    "2024-02-29T23:59",
    "2023-02-29T00:00Z",
    "UTC 2024-04-31 12:00",
    "2024-03-01T00:60Z",
    "2024-03-01T00:59:63Z",
    "2024-03-01T12:00+2400",
  ])
    expect(keys(text), text).toEqual([]);
});

it("ranks offset-equivalent instants across title, detail and body at their original precision", () => {
  const minute = scene("minute", "Observation", "UTC 2024-02-29 23:59");
  const early = scene("early", "UTC 2024-02-29 23:59:15");
  const late = scene("late", "Observation");
  late.details = [
    {
      name: "log",
      title: "Times",
      relativePath: "log.md",
      filePath: "",
      raw: "",
      frontmatter: {},
      content: "2024-02-29 23:59:45 GMT",
    },
  ];
  const local = scene("local", "Observation", "local 2024-02-29 23:59:15");
  const wiki = corpus(minute, early, late, local);
  for (const [seconds, expected] of [
    ["00", minute],
    ["15", early],
    ["45", late],
  ] as const)
    expect(
      discoverScenes(wiki, { query: `2024-03-01T00:59:${seconds}+0100`, limit: 1 })[0]?.id,
    ).toBe(expected.id);
});

it("requires a complete clock token even for a whole-query phrase or timestamp fallback", () => {
  const doc = scene("entry", "Clock record", "2011-12-30 local 09:591");
  for (const query of ["09:59", "2011-12-30 09:59"]) {
    expect(discoverScenes(corpus(doc), { query })).toHaveLength(0);
  }
});
