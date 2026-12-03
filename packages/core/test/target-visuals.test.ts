import { expect, it } from "vitest";
import { evaluateRouteCoverage, verifyEvidenceCitations } from "../src/browser.js";
import type { Anchor } from "../src/types.js";
import { corpus, scene } from "./discovery-fixture.js";

const editions = ["Report 2024", "Report 2025"];

it("delivers one named chart per report and program for a shared visual request after an audit", () => {
  const programs = ["Program A", "Program B"];
  const targets = [...editions, ...programs];
  const query = [
    "Audit cost in Report 2024 and Report 2025 for Program A and Program B.",
    "Verify their change of 12% and US$ 20.",
    "Compare the delay of 3 months.",
    "Provide the Program Performance original figure for both programs.",
  ].join(" ");
  const reports = editions.map((edition, i) => {
    const report = scene(i ? "alpha" : "zulu", edition);
    if (!i) report.frontmatter.aliases = programs;
    report.frontmatter.anchors = programs.flatMap((program, j): Anchor[] => {
      const page = 10 * (j + 1);
      const chart: Anchor = {
        kind: "figure",
        file: "plot.png",
        pageRange: [page, page],
        caption: "Program Performance",
      };
      return [
        { kind: "section", file: "source.pdf", sectionTitle: program, pageRange: [page, page] },
        chart,
        { ...chart, file: "copy.png" },
      ];
    });
    return report;
  });
  reports[1]!.frontmatter.anchors!.push({ kind: "figure", file: "map.png", handle: "FIG-1" });
  const unmatched = scene("000", "Gazette");
  unmatched.frontmatter.anchors = [{ kind: "figure", file: "other.png" }];
  const wiki = corpus(unmatched, ...reports);
  for (const queries of [undefined, editions.flatMap((e) => programs.map((p) => `${e} ${p}`))]) {
    const result = evaluateRouteCoverage(wiki, { query, queries, targets, topK: 2 });
    expect(result.decision, result.reasons.join(" ")).toBe("fast_path");
    expect(result.matchedScenes.map((s) => s.id)).toEqual(reports.map((s) => s.id));
    const expected = result.matchedScenes.flatMap(({ id }, i) =>
      programs.map((_, j) => [id, 10 * (j + 1), `${id}#FIG-${1 + i + 2 * j}`]),
    );
    const witnesses = result.evidenceHandles.slice(0, 4);
    expect(witnesses.map((h) => [h.sceneId, h.pageRange?.[0], h.handle])).toEqual(
      expect.arrayContaining(expected),
    );
    const citations = witnesses.map((h) => ({ ref: `[${h.handle}]`, quote: h.caption }));
    citations.push({ ref: `${reports[1]!.id}#FIG-1`, quote: editions[1] });
    expect(verifyEvidenceCitations(wiki, citations, { evidenceHandles: witnesses })).toMatchObject({
      valid: true,
      results: [
        ...witnesses.map((h) => ({ resolvedSceneId: h.sceneId, matchedHandle: h.handle })),
        { resolvedSceneId: reports[1]!.id, matchedHandle: `${reports[1]!.id}#FIG-1` },
      ],
    });
  }
  for (const a of reports[1]!.frontmatter.anchors!)
    if (a.kind === "figure" && a.pageRange?.[0] === 20) a.caption = "Enrollment";
  expect(evaluateRouteCoverage(corpus(...reports), { query, targets }).decision).toBe(
    "escalate_to_agent",
  );
});

const pairs = [
  ["Water Loss", "Water Loss", "median", "median"],
  ["Water Loss", "Water Loss", "Q1", "Q4"],
  ["Water Loss", "Water Loss", "East District", "West District"],
  ["Water Loss", "Water Loss", "EUR per visit", "EUR per resident"],
  ["Water Loss", "Water Loss", "excluding tax", "including tax"],
  ["Entry Time", "Exit Time", "95th percentile", "median"],
  ["Water Loss", "Water Loss", "urban Q1 median", "rural Q4 mean"],
  ["Water Loss", "Water Loss", "initial", "revised"],
] as const;

it.each(pairs)("binds %s / %s and %s / %s to their own edition", (left, right, a, b) => {
  const rows = [
    [left, a],
    [right, b],
  ] as const;
  const queries = rows.map(
    ([title, qualifier], i) => `Show the “${title}” figure ${qualifier} in ${editions[i]}.`,
  );
  const args = [
    { query: queries.join(" ") },
    { query: queries.join(" "), queries },
    { query: queries[0]!, queries: queries.slice(1) },
    { query: queries.map((q) => q.slice(0, -1)).join(" and ") },
    { query: queries.map((q) => q.slice(0, -1)).join("与") },
  ];
  for (const wrong of [false, true]) {
    const docs = rows.flatMap(([title, qualifier], i) => {
      const doc = scene(`edition-${i}`, editions[i]!);
      const peer = scene(`appendix-${i}`, editions[i]!);
      const good = {
        kind: "figure" as const,
        file: "chart.png",
        caption: `${title} ${qualifier}`,
        handle: `good-${i}`,
      };
      doc.frontmatter.anchors = [
        { ...good, handle: `decoy-${i}`, caption: "Distribution chart" },
        ...(wrong && i === 1 ? [] : [good]),
      ];
      peer.frontmatter.anchors = [
        {
          ...good,
          handle: `other-${i}`,
          caption: wrong && i === 1 ? `${title} ${a === b ? "mean" : a}` : good.caption,
        },
      ];
      return [doc, peer];
    });
    const wiki = corpus(...docs);
    for (const [index, query] of queries.entries()) {
      expect(evaluateRouteCoverage(wiki, { query }).decision, query).toBe(
        wrong && index === 1 ? "escalate_to_agent" : "fast_path",
      );
    }
    for (const opts of args) {
      const result = evaluateRouteCoverage(corpus(...docs), opts);
      expect(result.decision, JSON.stringify([opts, result.reasons])).toBe(
        wrong ? "escalate_to_agent" : "fast_path",
      );
      if (!wrong) {
        const first = result.evidenceHandles.slice(0, 2);
        expect(new Set(first.map((h) => h.handle.slice(-1))).size).toBe(2);
        expect(first.every((h) => !h.handle.startsWith("decoy"))).toBe(true);
      }
    }
  }
});

it.each([
  "Show the 2024 East District and 2025 West District “Water Loss” figures in Report 2024 and Report 2025.",
  "取 Report 2024 东区和 Report 2025 西区的 “Water Loss” 原图",
])("recognizes coordinated branch qualifiers in %s", (query) => {
  for (const wrong of [false, true]) {
    const docs = editions.map((label, i) => {
      const doc = scene(`edition-${i}`, label);
      doc.frontmatter.anchors = [
        {
          kind: "figure",
          file: "plot.png",
          caption: `Water Loss ${!i || wrong ? "East District" : "West District"}`,
        },
      ];
      return doc;
    });
    const res = evaluateRouteCoverage(corpus(...docs), { query });
    expect(res.coveredTargets.sort()).toEqual(editions);
    expect(res.decision, res.reasons.join(" ")).toBe(wrong ? "escalate_to_agent" : "fast_path");
  }
});

it("keeps the statistic and numbered title on both bare coordinated targets", () => {
  for (const second of ["mean", "median"]) {
    const docs = editions.map((label, i) => {
      const doc = scene(`edition-${i}`, label);
      doc.frontmatter.anchors = [
        { kind: "figure", file: "plot.png", caption: `Figure 2 ${i ? second : "median"}` },
      ];
      return doc;
    });
    const res = evaluateRouteCoverage(corpus(...docs), {
      query: "Compare Figure 2 median in Report 2024 and Report 2025",
    });
    expect(res.decision).toBe(second === "mean" ? "escalate_to_agent" : "fast_path");
  }
});

it("keeps shared and edition-specific units distinct", () => {
  const queries = editions.map(
    (edition, i) => `Show the “Energy Use” figure ${i ? "West" : "East"} in ${edition}.`,
  );
  const run = (opts: { query: string; queries?: string[] }, units: string[]) => {
    const docs = editions.map((label, i) => {
      const doc = scene(`edition-${i}`, label);
      doc.frontmatter.anchors = [
        {
          kind: "figure",
          file: "chart.png",
          caption: `Energy Use ${i ? "West" : "East"} ${units[i]}`,
        },
      ];
      return doc;
    });
    return evaluateRouteCoverage(corpus(...docs), { ...opts, targets: editions }).decision;
  };
  const shared = { query: `${queries.join(" ")} Use MWh, not MW.`, queries };
  expect(run(shared, ["MWh", "MWh"])).toBe("fast_path");
  expect(run(shared, ["MW", "MWh"])).toBe("escalate_to_agent");
  const exclusive = { query: `${queries[0]} ${queries[1]!.replace("West", "West in MWh")}` };
  expect(run(exclusive, ["kWh", "MWh"])).toBe("fast_path");
  const wrapped = { query: "Show the 2024 East and 2025 West “Energy Use” figures in MWh" };
  expect(run(wrapped, ["MWh", "MWh"])).toBe("fast_path");
  expect(run(wrapped, ["MW", "MWh"])).toBe("escalate_to_agent");
});
