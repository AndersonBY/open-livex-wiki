import { expect, it } from "vitest";
import {
  discoverScenes,
  extractDesignatorMentions,
  inspectSceneCoverageData,
  normalizeDesignatorToken,
} from "../src/discover.js";
import { getPrecomputedWikiIndex } from "../src/discover/index-builder.js";
import {
  expandMultiEntitySingleQuery,
  stripTrailingOutputInstruction,
} from "../src/discover/query-expansion.js";
import { buildPreparedQueryPlan } from "../src/discover/scoring.js";
import { scoreTermAgainstDoc } from "../src/discover/term-scoring.js";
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
  const query =
    "What were the null no not none zero one two three four in MW or ID QX-101 readings?";
  const plan = tokenizeDiscoveryQuery(query);
  expect(plan.normalizedPhrase).toBe(query.toLowerCase());
  expect(plan.groups.map((g) => g.primary)).toEqual([
    "null",
    "no",
    "not",
    "none",
    "zero",
    "one",
    "two",
    "three",
    "four",
    "mw",
    "id",
    "qx-101",
    "readings",
  ]);
  expect(tokenizeDiscoveryQuery("which were these").groups).toHaveLength(1);
});

it("excludes genre and numeric identities and routes compound spellings once per group", () => {
  for (const spelling of ["multi-year", "multiyear"]) {
    const wiki = directory();
    const generic = [
      "annual",
      "report",
      "return",
      "returns",
      "table",
      "codebook",
      "dataset",
      "bulletin",
      "statistics",
      "123",
      "1998",
    ];
    wiki.domains.get("alpha")!.frontmatter.title = generic.join(" ");
    wiki.scenes.get("alpha/balance")!.frontmatter.sources![0]!.path = `archive/${spelling}.pdf`;
    const index = getPrecomputedWikiIndex(wiki);
    for (const token of generic) expect(index.domainIdentityMap.has(token)).toBe(false);
    expect(index.domainIdentityMap.get("multiyear")).toEqual(["alpha"]);
    if (spelling === "multi-year") expect(index.domainIdentityMap.get(spelling)).toEqual(["alpha"]);
    for (const query of ["multi-year", "multiyear"]) {
      const panel = discoverScenes(wiki, { query }).find((hit) => hit.sceneId === "panel");
      expect(panel?.score).toBe(40);
    }
  }
});

it("separates prose from spaced versions without breaking compact model prefixes", () => {
  for (const raw of [
    "Multi-Year 26.1",
    "multi-year 26.1",
    "Handbook 17.1",
    "handbook 17.1",
    "LONGER-AB 17.1",
  ]) {
    expect(normalizeDesignatorToken(raw)).toBeUndefined();
    expect(extractDesignatorMentions(raw)).toEqual([]);
    expect(tokenizeDiscoveryQuery(raw).groups.map((group) => group.primary)).toEqual(
      raw.toLowerCase().split(" "),
    );
  }
  for (const raw of [
    "QT 99",
    "qrx 62",
    "QRXT 826",
    "qrp 7-100.1",
    "QT 1969",
    "QT 2050",
    "AB-CD 26.1",
    "QT R12345",
  ]) {
    expect(normalizeDesignatorToken(raw)).toBe(raw.toLowerCase().replace(/[^a-z0-9]/g, ""));
  }
});

it("requires short ASCII word boundaries in prose and counts only valid body hits", () => {
  const docs = ["ID", "IDs", "actor_id", "hid", "incidents", "provides", "identity"].map(
    (text, idx) => scene(`entry-${idx}`, text, text),
  );
  expect(
    discoverScenes(corpus(...docs), { query: "ID" })
      .map((hit) => hit.title)
      .sort(),
  ).toEqual(["ID", "IDs", "actor_id"]);
  const bodyScore = (text: string) => {
    const index = getPrecomputedWikiIndex(corpus(scene("entry", "Quartz", text)));
    return scoreTermAgainstDoc("id", index.scenes[0]!.entry.doc, undefined, true).bestScore;
  };
  expect(bodyScore("hid incidents")).toBe(0);
  expect(bodyScore("hid IDs incidents")).toBe(bodyScore("ID"));
  expect(bodyScore("actor_id hid IDs")).toBeGreaterThan(bodyScore("ID"));
  const file = scene("entry", "Granite");
  file.frontmatter.sources = [{ source: "archive", path: "shelf/quartz-v4.pdf" }];
  expect(discoverScenes(corpus(file), { query: "v4" })[0]?.matchedFields).toContain("source");
});

function pages(linked: boolean) {
  const anchor = scene("p-0006", "Quartz", "Filed separately.");
  anchor.chains.push({
    id: "grain",
    title: "Grain",
    markdown: `Layers of granite${linked ? "" : "."}\n6/24`,
  });
  const partner = scene("p-0007", "Copper grains", "7/24\ncontain quartz.");
  const peers = Array.from({ length: 12 }, (_, idx) => {
    const peer = scene(`sample-${idx}`, "Sample");
    peer.headings = ["Grain: quartz"];
    return peer;
  });
  return corpus(
    partner,
    ...peers,
    anchor,
    scene("p-0008", "Slate", "Some grains"),
    scene("p-0010", "Layer", "continue here"),
  );
}

it("promotes only matching consecutive page partners, independently of the result limit", () => {
  const linked = pages(true),
    unlinked = pages(false);
  const index = getPrecomputedWikiIndex(linked);
  const anchorRow = index.scenes.findIndex(({ scene }) => scene.sceneId === "p-0006");
  expect([...index.continuationNextRow].filter((row) => row !== -1)).toEqual([0]);
  expect(index.continuationNextRow[anchorRow]).toBe(0);
  expect(index.continuationNextRow[0]).toBe(-1);
  expect(getPrecomputedWikiIndex(unlinked).hasPageContinuations).toBe(false);
  const options = { query: "quartz" };
  expect(
    discoverScenes(unlinked, options)
      .slice(0, 2)
      .map((hit) => hit.sceneId),
  ).not.toContain("p-0007");
  const full = discoverScenes(linked, options);
  expect(full.slice(0, 2).map((hit) => hit.sceneId)).toEqual(["p-0006", "p-0007"]);
  expect(discoverScenes(linked, { query: "copper" }).map((hit) => hit.sceneId)).toEqual(["p-0007"]);
  for (let limit = 1; limit <= 50; limit++)
    expect(discoverScenes(linked, { ...options, limit })).toEqual(
      limit === 1
        ? [{ ...full[0], missingContinuationSceneIds: [full[1]!.id] }]
        : full.slice(0, limit),
    );
});

it("couples fused hits even when each query matches just one side of the split", () => {
  const linked = pages(true),
    unlinked = pages(false);
  for (const wiki of [linked, unlinked])
    wiki.scenes.get("library/p-0006")!.frontmatter.aliases.push("porphyry");
  const queries = ["porphyry", "copper"];
  const before = discoverScenes(unlinked, { queries });
  const after = discoverScenes(linked, { queries });
  expect(after.map((hit) => hit.sceneId)).toEqual(["p-0006", "p-0007"]);
  expect(after[0]!.score).toBe(before[0]!.score);
  expect(after[1]!.score).toBe(
    Math.min(after[0]!.score! - 1, before[1]!.score! + Math.round(0.3 * after[0]!.score!)),
  );
  expect(after[1]!.score).toBeGreaterThan(before[1]!.score!);
  for (const limit of [1, 2, 3, 6, 12])
    expect(discoverScenes(linked, { queries, limit })).toEqual(
      limit === 1
        ? [{ ...after[0], missingContinuationSceneIds: [after[1]!.id] }]
        : after.slice(0, limit),
    );
});
