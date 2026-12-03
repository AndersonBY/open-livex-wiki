import { expect, it } from "vitest";
import { discoverScenes, inspectSceneCoverageData } from "../src/discover.js";
import { getPrecomputedWikiIndex } from "../src/discover/index-builder.js";
import {
  expandMultiEntitySingleQuery,
  stripTrailingOutputInstruction,
} from "../src/discover/query-expansion.js";
import { buildPreparedQueryPlan } from "../src/discover/scoring.js";
import { tokenizeDiscoveryQuery } from "../src/discover/tokenizer.js";
import { corpus, scene } from "./discovery-fixture.js";

function directory() {
  const ledger = scene("balance", "Receipts", "Net receipts in crowns.", "alpha");
  ledger.frontmatter.sources = [{ source: "archive", path: "archive/instalments-2025.pdf" }];
  const meter = scene("meter", "Meter", "Measured capacity in MW and MWh.", "beta");
  const wiki = corpus(
    ledger,
    scene("panel", "Notes", "Reviewed.", "alpha"),
    meter,
    ...Array.from({ length: 65 }, (_, i) =>
      scene(`entry-${i}`, "Daily register", "Ledger and panel measurements.", "records"),
    ),
  );
  const domain = wiki.domains.get("alpha")!;
  domain.frontmatter.title = "Quartz ledger";
  domain.frontmatter.aliases = ["清算登记", "AX-901"];
  wiki.domains.get("beta")!.frontmatter.title = "Granite council";
  return wiki;
}

it("routes parent titles, aliases and filename stems without adding parent designators", () => {
  const w = directory(),
    index = getPrecomputedWikiIndex(w);
  for (const term of ["quartz", "清算", "instalments"]) {
    expect(index.domainIdentityMap.get(term)).toEqual(["alpha"]);
    expect(
      discoverScenes(w, { query: term })
        .slice(0, 2)
        .map((s) => s.domainId),
    ).toEqual(["alpha", "alpha"]);
  }
  expect(index.domainIdentityMap.has("2025")).toBe(false);
  expect(index.domainIdentityMap.has("pdf")).toBe(false);
  const coverage = inspectSceneCoverageData(w, "alpha/balance")!;
  expect(coverage.designators.has("ax901")).toBe(false);
  expect(coverage.allTextLower).not.toContain("ax-901");
  for (const query of ["Quartz ledger panel", "Which Quartz receipts? What Granite capacity?"]) {
    const full = discoverScenes(w, { query });
    for (const limit of [1, 2, 3, 8, 16, 50])
      expect(discoverScenes(w, { query, limit })).toEqual(full.slice(0, limit));
  }
});

it("strips only trailing format directives and retains unit constraints", () => {
  const question = "Which totals appear in the ledger?";
  const noisy = question + " Return [YYYY, MM, DD, ID, MW,MWh]. If unknowable use null.";
  expect(stripTrailingOutputInstruction(noisy)).toBe(question + " MW MWh");
  expect(stripTrailingOutputInstruction("Which MW reading is correct? Give [MW].")).toBe(
    "Which MW reading is correct?",
  );
  expect(stripTrailingOutputInstruction("What? Return [MW].")).toBe("What? Return [MW].");
  expect(stripTrailingOutputInstruction(question + " 依次输出 [MW]。无依据返回 [null]。")).toBe(
    question + " MW",
  );
  const wiki = directory();
  expect(discoverScenes(wiki, { query: noisy })).toEqual(
    discoverScenes(wiki, { query: question + " MW MWh" }),
  );
});

it("expands distinct corpus-backed questions and keeps anaphoric or scoped queries together", () => {
  const w = directory(),
    index = getPrecomputedWikiIndex(w);
  const expand = (q: string, scope?: Set<number>) =>
    expandMultiEntitySingleQuery(q, buildPreparedQueryPlan(q, index), index, scope);
  const clauses = ["Which Quartz receipts?", "What Granite capacity?"];
  const q = clauses.join(" ");
  expect(expand(q)).toEqual([q, ...clauses]);
  expect(discoverScenes(w, { query: q })).toEqual(discoverScenes(w, { queries: [q, ...clauses] }));
  expect(expand("Which Quartz receipts, and what Granite capacity?")).toHaveLength(3);
  for (const query of [
    "Which Quartz receipts? How many were there?",
    "Quartz receipts and Granite capacity",
  ])
    expect(expand(query)).toEqual([query]);
  expect(expand(q, new Set([0, 1]))).toEqual([q]);
});

it("preserves polarity, values, units and identifiers while dropping closed-class words", () => {
  const query = "What were the null not none zero one two three four MW QX-101 readings?";
  const plan = tokenizeDiscoveryQuery(query);
  expect(plan.normalizedPhrase).toBe(query.toLowerCase());
  expect(plan.groups.map((g) => g.primary)).toEqual([
    "null",
    "not",
    "none",
    "zero",
    "one",
    "two",
    "three",
    "four",
    "mw",
    "qx-101",
    "readings",
  ]);
  expect(tokenizeDiscoveryQuery("which were these").groups).toHaveLength(1);
});
