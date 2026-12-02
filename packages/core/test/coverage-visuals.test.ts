import { describe, it, expect } from "vitest";
import { corpus, scene } from "./discovery-fixture.js";
import { evaluateRouteCoverage } from "../src/coverage.js";
import {
  extractCanonicalUnits,
  extractMetricConcepts,
  parseUnitConstraints,
} from "../src/coverage/units.js";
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
