import { describe, it, expect } from "vitest";
import { corpus, scene } from "./discovery-fixture.js";
import { evaluateRouteCoverage } from "../src/coverage.js";
import {
  extractCanonicalUnits,
  extractMetricConcepts,
  parseUnitConstraints,
  stripUnitTerms,
} from "../src/coverage/units.js";
import { extractVisualFacets } from "../src/coverage/qualifiers.js";
import {
  anchorSatisfiesVisualQuery,
  missingVisualRequirements,
  prepareVisualQuery,
  visualRelevance,
} from "../src/coverage/visuals.js";
import type { Anchor } from "../src/types.js";

function figure(handle: string, caption?: string): Anchor {
  return { kind: "figure", file: `${handle}.png`, handle, caption };
}
describe("visual constraints", () => {
  it("keeps independent numeric audit questions out of a figure's measurement constraints", () => {
    const query = prepareVisualQuery([
      "Compare revenue in EUR. Show Figure 2 for net generation. Use MWh, not MW.",
    ]);
    expect(query).toMatchObject({
      requiredUnits: ["mwh"],
      excludedUnits: ["mw"],
      metricConcepts: ["net_generation"],
    });
  });
  it("consumes a full unit before matching a shorter spelling", () => {
    expect(
      extractCanonicalUnits("megawatt-hours 兆瓦时 kilowatt hour 千瓦时 吉瓦时 太瓦时 瓦时"),
    ).toEqual(["mwh", "kwh", "gwh", "twh", "wh"]);
    expect(extractCanonicalUnits("MW kW GW TW xMW MWx 3kW 兆瓦 千瓦 吉瓦 太瓦")).toEqual([
      "mw",
      "kw",
      "gw",
      "tw",
    ]);
    expect(
      extractCanonicalUnits(
        "percent % 美元 US$ 欧元 人民币 metric tons kilometres 公斤 Hz kHz MHz GHz",
      ),
    ).toEqual(["percent", "usd", "eur", "cny", "tonne", "km", "kg", "hz", "khz", "mhz", "ghz"]);
  });
  it("keeps measurement instructions following the visual request", () => {
    expect(prepareVisualQuery(["Show the figure. Verify it uses MWh, not MW."])).toMatchObject({
      requiredUnits: ["mwh"],
      excludedUnits: ["mw"],
    });
  });
  it("does not qualify a different edition through a citation in its body", () => {
    const prior = scene("prior", "ACME 2023", "The ACME 2024 report will revise the forecast.");
    prior.frontmatter.anchors = [figure("FIG-1", "Net Generation in MWh")];
    expect(
      evaluateRouteCoverage(corpus(prior), {
        query: "Show the Net Generation figure in ACME 2024, measured in MWh.",
      }),
    ).toMatchObject({ decision: "escalate_to_agent", missingTargets: ["ACME 2024"] });
    const collection = scene("all-editions", "Historical records");
    collection.frontmatter.anchors = [
      { kind: "section", file: "archive.pdf", sectionTitle: "ACME 2024", pageRange: [8, 8] },
      { ...figure("FIG-2", "Net Generation in MWh"), file: "archive.pdf", pageRange: [8, 8] },
    ];
    expect(
      evaluateRouteCoverage(corpus(prior, collection), {
        query: "ACME 2024 Net Generation figure in MWh",
      }).decision,
    ).toBe("fast_path");
  });
  it("removes negated units and metrics from positive constraints", () => {
    for (const text of [
      "measured in MWh, not MW",
      "兆瓦时，而非兆瓦",
      "mwh instead of in megawatts",
    ]) {
      expect(parseUnitConstraints([text])).toMatchObject({
        requiredUnits: ["mwh"],
        excludedUnits: ["mw"],
      });
      expect(prepareVisualQuery([text]).terms).not.toContain("mw");
    }
    expect(
      extractMetricConcepts("净发电量而不是装机容量; annual output, not nameplate rating"),
    ).toEqual(["net_generation", "annual_output"]);
    expect(extractMetricConcepts("吞吐量 ridership 预算 营业收入 emissions 费用")).toEqual([
      "throughput",
      "ridership",
      "budget",
      "revenue",
      "emissions",
      "cost",
    ]);
  });
  it.each([
    "figure",
    "original figure",
    "official bar chart",
    "official published original line chart",
  ])("extracts the quoted title before %s", (marker) => {
    expect(
      prepareVisualQuery([`Show “Net Generation” ${marker}`]).names.map((x) => x.label),
    ).toEqual(["Net Generation"]);
  });
  it("requires each numbered figure to carry its own units and metric", () => {
    const query = prepareVisualQuery([
      "Show Figure 1 and Figure 3 for net generation in MWh, not MW",
    ]);
    const one = figure("one", "Figure 1. Net Generation (MWh)"),
      three = figure("three", "Figure 3. Net Generation (MW)");
    expect(missingVisualRequirements(query, "figure", [one, three], [one, three])).toEqual([
      expect.stringContaining('"Figure 3"'),
    ]);
    three.caption = "Figure 3. Net Generation (MWh)";
    expect(missingVisualRequirements(query, "figure", [one, three], [one, three])).toEqual([]);
    expect(anchorSatisfiesVisualQuery(three, "table", query, [three]).ok).toBe(false);
  });
  it("retains captionless evidence while enforcing a numbered section title", () => {
    const a = figure("one"),
      b = { ...figure("three"), sectionTitle: "Figure 3" };
    const query = prepareVisualQuery(["Figure 1 net generation MWh"]);
    expect(anchorSatisfiesVisualQuery(a, "figure", query, [a]).ok).toBe(true);
    expect(missingVisualRequirements(query, "figure", [a, b], [a, b])).toEqual([
      'missing "Figure 1"',
    ]);
  });
  it("uses metrics named by peer captions to distinguish otherwise compatible assets", () => {
    const q = prepareVisualQuery(["annual output figure for net generation in MWh"]);
    const a = figure("one", "Annual Output (MWh)");
    const b = figure("two", "Annual Output — Net Generation (MWh)");
    expect(anchorSatisfiesVisualQuery(a, "figure", q, [a, b]).ok).toBe(false);
    expect(anchorSatisfiesVisualQuery(b, "figure", q, [a, b]).ok).toBe(true);
    const only = figure("three", "Net Generation (MWh)");
    expect(anchorSatisfiesVisualQuery(only, "figure", q, [only]).ok).toBe(true);
  });
  it.each([
    "For ACME 2024 show the “Annual Output” original figure of net generation in MWh, not MW.",
    "请给出 ACME 2024 按兆瓦时统计全年净发电量的原图。",
  ])("promotes the exact asset on the requested edition for %s", (query) => {
    const correct = figure("FIG-2", "Figure 2. Annual Output — Net Generation (MWh)");
    const wrong = figure("FIG-1", "Figure 1. Annual Output — Nameplate Rating (MW)");
    const make = (assets: Anchor[]) => {
      const target = scene("current", "ACME 2024"),
        prior = scene("prior", "ACME 2023");
      target.frontmatter.anchors = assets;
      prior.frontmatter.anchors = [{ ...correct, handle: "FIG-3" }];
      return corpus(target, prior);
    };
    const result = evaluateRouteCoverage(make([wrong, correct]), { query });
    expect(result.decision).toBe("fast_path");
    expect(result.evidenceHandles[0]?.handle).toBe("FIG-2");
    expect(evaluateRouteCoverage(make([wrong]), { query }).decision).toBe("escalate_to_agent");
    expect(evaluateRouteCoverage(make([]), { query }).decision).toBe("escalate_to_agent");
    expect(visualRelevance(prepareVisualQuery([query]), wrong)).toBeLessThan(
      visualRelevance(prepareVisualQuery([query]), correct),
    );
  });
});

it.each([false, true])(
  "orders three representative handles by request mention (reverse=%s)",
  (reverse) => {
    const labels = ["ACME 2023", "ACME 2024", "DELTA 2024"];
    const docs = labels.map((label, i) => {
      const d = scene(`report-${i}`, label);
      d.frontmatter.anchors = [figure(`FIG-${i + 1}`, "Net Generation (MWh)")];
      return d;
    });
    const requested = reverse ? labels.toReversed() : labels;
    const sentences = requested.map((l) => `Show the Net Generation figure in ${l}.`);
    for (const options of [
      { query: sentences.join(" ") },
      { query: "Show figures", queries: sentences },
      { query: `Show Net Generation figures in ${requested.join(" and ")}.` },
      { query: `请展示${requested.join("、")}的 Net Generation 图表。` },
    ]) {
      const result = evaluateRouteCoverage(corpus(...docs), options);
      expect(
        result.evidenceHandles.slice(0, 3).map((h) => h.handle),
        options.query,
      ).toEqual(requested.map((l) => `FIG-${labels.indexOf(l) + 1}`));
    }
  },
);

describe("measurement and reporting qualifiers", () => {
  it.each([
    ["percentage points, percentage-point, pct. pts., pp, 百分点", ["percentage_points"]],
    ["percent, percentage, pct., % and 百分比", ["percent"]],
    ["cubic–metres, cu. m, m³, square metres, sq. m, m²", ["m3", "m2"]],
    [
      "GBP £ 英镑 JPY ¥ 日元 litres liters 公升 minutes 小时 days trips 人次",
      ["gbp", "jpy", "liter", "minute", "hour", "day", "trip"],
    ],
    [
      "m³∕hr, m3 per hour, 立方米每小时; EUR per each visit; 欧元每居民",
      ["m3/h", "eur/visit", "eur/resident"],
    ],
    [
      "GBP per capita USD/people EUR per MWh EUR/tonnes km ⁄ h",
      ["gbp/capita", "usd/capita", "eur/mwh", "eur/tonne", "km/h"],
    ],
    [
      "EUR/day EUR per seconds EUR / yr EUR per minutes EUR/units EUR/trips",
      ["eur/d", "eur/s", "eur/yr", "eur/min", "eur/unit", "eur/trip"],
    ],
    ["EUR per Appendix B, EUR per Table 1, EUR / Appendix", ["eur"]],
    [
      "EUR/customers EUR per customer GBP per an operation; USD per bus; USD per class",
      ["eur/customer", "gbp/operation", "usd/bus", "usd/class"],
    ],
  ] as const)("canonicalizes %s", (text, expected) =>
    expect(extractCanonicalUnits(text)).toEqual(expected),
  );

  it("consumes negated rate expressions while retaining the reporting basis", () => {
    const text = "excluding VAT, in EUR per visit, not EUR per resident";
    expect(parseUnitConstraints([text])).toEqual({
      requiredUnits: ["eur/visit"],
      excludedUnits: ["eur/resident"],
      cleanedTexts: ["excluding VAT, in EUR per visit,  "],
    });
    expect(stripUnitTerms(text).trim()).toBe("excluding VAT, in  ,");
  });

  it("extracts period, statistic, status, polarity, and segment aliases", () => {
    expect(
      extractVisualFacets(
        "实际值 预计 不含税 含税 exclude nothing net of VAT gross of VAT 第二季度 1H 下半年 按季 月度 全年 95分位 平均数 median Northern weekdays weekends",
        true,
      ),
    ).toEqual({
      statuses: ["actual", "forecast"],
      inclusions: ["exclude:tax", "include:tax", "exclude:vat", "include:vat"],
      periods: ["q2", "h1", "h2", "monthly", "quarterly", "full_year"],
      statistics: ["p95", "median", "mean"],
      directions: ["north", "weekday", "weekend"],
    });
    expect(
      extractVisualFacets("Capital Budget: Annual Output 全年 excluding EUR including the").periods,
    ).toEqual([]);
    expect(
      extractVisualFacets("Capital Budget: Annual Output 全年 excluding EUR including the")
        .inclusions,
    ).toEqual([]);
    expect(extractVisualFacets("Capital Budget").statuses).toEqual([]);
  });

  it("takes residual specifiers only from the visual request sentence", () => {
    const q = prepareVisualQuery([
      'Journal: ORG "Volume" figure for West District in cubic metres. Summarize other findings.',
    ]);
    expect(q.scopeTokens).toEqual(["west", "district"]);
    expect(prepareVisualQuery(["Journal: ORG Sales Forecast 原图"]).scopeTokens).toEqual([]);
    expect(
      prepareVisualQuery(
        ["Show figure “Annual Output” in AST 2024 (MWh) for Amber Leaf and KX-81"],
        ["Amber Leaf"],
      ).scopeTokens,
    ).toEqual([]);
    expect(prepareVisualQuery(["show the figure"])).toMatchObject({
      hasVisualIntent: false,
      scopeTokens: [],
    });
  });

  it("keeps abbreviations, unit objects, document identifiers and sentence boundaries out of residuals", () => {
    const q = prepareVisualQuery([
      "Show figure for West District incl. VAT in cu. m and AX-12.3. Average other findings.",
    ]);
    expect(q.scopeTokens).toEqual(["west", "district"]);
    expect(q.facets.inclusions).toEqual(["include:vat"]);
    const unitObject = prepareVisualQuery(["Show figure including EUR for each district"]);
    expect(unitObject.facets.inclusions).toEqual([]);
    expect(unitObject.scopeTokens).toEqual(["district"]);
  });

  it.each([
    ["p95", "95th percentile"],
    ["m3/h", "m³ per hour"],
  ])("treats %s as a visual measurement across source editions", (qualifier, caption) => {
    const doc = scene("series-2025", "SERIES 2025");
    doc.frontmatter.anchors = [figure("FIG-2", `Recorded Levels (${caption})`)];
    const result = evaluateRouteCoverage(corpus(doc), {
      query: `SERIES 2025 "Recorded Levels" figure in ${qualifier}`,
    });
    expect(result.coveredTargets).toEqual(["SERIES 2025"]);
    expect(result.missingTargets).toEqual([]);
    expect(result.decision).toBe("fast_path");
  });
});

const qualifierPairs = [
  ["Service Cost", "in EUR per visit", "EUR per resident"],
  ["Storage Volume", "for West District in cubic metres", "East District in cubic metres"],
  ["Capital Budget", "audited actuals", "budget forecast"],
  ["Index Shift", "in percentage points", "percent change"],
  ["Hourly Flow", "in m³/h", "in m³"],
  ["Invoice Total", "excluding VAT", "including VAT"],
  ["Activity Summary", "Q4 only", "full year"],
  ["Waiting Time", "95th percentile in minutes", "median in minutes"],
] as const;

it("checks residual words at word boundaries in anchor metadata", () => {
  const q = prepareVisualQuery(["Show the figure for West District in cubic metres"]);
  const wrong = figure("FIG-1", "Western districts (m³)");
  const right = { ...wrong, symbol: "district" };
  expect(anchorSatisfiesVisualQuery(wrong, "figure", q, [wrong]).reasons).toEqual([
    "missing qualifier district",
  ]);
  expect(anchorSatisfiesVisualQuery(right, "figure", q, [right]).ok).toBe(true);
  expect(visualRelevance(q, right)).toBeGreaterThan(visualRelevance(q, wrong));
});

it("ranks a qualified scope note above its section and the otherwise identical decoy", () => {
  const doc = scene("archive", "Monthly review");
  const section: Anchor = {
    kind: "section",
    handle: "SEC-1",
    sectionTitle: "AX-12",
    file: "report.pdf",
    pageRange: [8, 8],
  };
  const asset = { ...section, kind: "figure" as const, caption: "Balance" };
  doc.frontmatter.anchors = [
    section,
    { ...asset, handle: "FIG-1", scopeNote: "forecast" },
    { ...asset, handle: "FIG-2", scopeNote: "actual" },
  ];
  const result = evaluateRouteCoverage(corpus(doc), {
    query: 'AX-12 "Balance" figure for audited actuals',
  });
  expect(result.decision).toBe("fast_path");
  expect(result.evidenceHandles.map((h) => h.handle)).toEqual(["FIG-2", "SEC-1", "FIG-1"]);
});

it("requires one scene to supply all named figures when no source is specified", () => {
  const docs = ["Figure 1", "Figure 2"].map((caption, i) => {
    const doc = scene(`part-${i}`, "Catalog");
    doc.frontmatter.anchors = [figure(`FIG-${i + 1}`, caption)];
    return doc;
  });
  const result = evaluateRouteCoverage(corpus(...docs), {
    query: "Catalog: Figure 1 and Figure 2",
  });
  expect(result.matchedScenes).toHaveLength(2);
  expect(result.coveredTargets).toEqual([]);
  expect(result.missingModalities).toEqual(["figure"]);
});

describe.each(qualifierPairs)("%s visual evidence", (title, qualifier, decoyBasis) => {
  const correct = figure("FIG-2", `${title} — ${qualifier}`);
  const decoy = figure("FIG-1", `${title} — ${decoyBasis}`);
  for (const size of [1, 8]) {
    describe.each(["explicit target", "inferred target", "no target"] as const)(
      `${size} scene(s), %s`,
      (mode) => {
        it.each(["both", "target", "decoy"] as const)("%s", (state) => {
          const edition = "SERIES 2025";
          const docs = Array.from({ length: size }, (_, i) =>
            scene(`report-${i}`, `${edition} ${title} part ${i}`),
          );
          if (size > 1) docs[0]!.frontmatter.anchors = [figure("cover", "Publication cover")];
          // The relevant scene is last. Siblings without this visual still cover the edition.
          docs.at(-1)!.frontmatter.anchors =
            state === "both" ? [decoy, correct] : [state === "target" ? correct : decoy];
          const query = `Show the "${title}" figure ${qualifier}${mode === "inferred target" ? ` in ${edition}` : ""}.`;
          const result = evaluateRouteCoverage(corpus(...docs), {
            query,
            ...(mode === "explicit target" ? { targets: [edition] } : {}),
          });
          expect(result.matchedScenes).toHaveLength(size);
          expect(result.coveredTargets).toEqual(mode === "no target" ? [] : [edition]);
          expect(result.missingTargets).toEqual([]);
          if (state === "decoy") {
            expect(result.decision).toBe("escalate_to_agent");
            expect(result.missingModalities).toEqual(["figure"]);
            expect(result.reasons.join(" ")).toContain(
              `${docs.at(-1)!.id} (missing "${title}" matching`,
            );
          } else {
            expect(result.decision, result.reasons.join(" ")).toBe("fast_path");
            expect(result.evidenceHandles[0]).toMatchObject({
              handle: "FIG-2",
              sceneId: docs.at(-1)!.id,
            });
          }
        });
      },
    );
  }
});

it("requires a section-aligned witness for each edition × entity, across sibling scenes", () => {
  const docs = ["SERIES 2024", "SERIES 2025"].flatMap((edition, year) =>
    ["AX-12", "BX-24"].map((entity, i) => {
      const doc = scene(`report-${year}-${i}`, edition);
      const section: Anchor = {
        kind: "section",
        file: "report.pdf",
        sectionTitle: entity,
        pageRange: [8, 8],
      };
      doc.frontmatter.anchors = [
        section,
        { ...figure(`FIG-${year}-${i}`, "Revenue Trend"), file: section.file, pageRange: [8, 8] },
      ];
      return doc;
    }),
  );
  const run = () =>
    evaluateRouteCoverage(corpus(...docs), {
      query: 'SERIES 2024 and SERIES 2025, AX-12 and BX-24: "Revenue Trend" figure',
    });
  expect(run().decision).toBe("fast_path");
  for (const doc of docs) {
    const asset = doc.frontmatter.anchors![1]!;
    asset.pageRange = [1, 1];
    const result = run();
    expect(result.decision).toBe("escalate_to_agent");
    expect(result.reasons.join(" ")).toContain(
      `${doc.id}: ${doc.frontmatter.anchors![0]!.sectionTitle}`,
    );
    asset.pageRange = [8, 8];
  }
});
