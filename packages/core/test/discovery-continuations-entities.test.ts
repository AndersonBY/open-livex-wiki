import { expect, it } from "vitest";
import { evaluateRouteCoverage, discoverScenes, traceReferences } from "../src/browser.js";
import { getPrecomputedWikiIndex } from "../src/discover/index-builder.js";
import { getSceneTermDf } from "../src/discover/postings.js";
import { corpus, scene } from "./discovery-fixture.js";

it.each([
  { banner: false, slip: false },
  { banner: false, slip: true },
  { banner: true, slip: false },
  { banner: true, slip: true },
])(
  "ranks a three-page chain in order (banner: $banner, interleaved slip: $slip)",
  ({ banner, slip }) => {
    const entry = scene("p-1", "Quartz Schedule", "Quartz schedule lists allocations for");
    entry.frontmatter.aliases = ["Quartz"];
    const mid = scene(
      slip ? "p-3" : "p-2",
      "Quantity",
      banner
        ? "## Quartz schedule (continued): Each quartz parcel contains"
        : "each quartz parcel contains",
    );
    const end = scene(
      slip ? "p-4" : "p-3",
      "Inventory",
      banner ? "Quartz (cont.) — Several quartz grains." : "several quartz grains.",
    );
    const peers = Array.from({ length: 14 }, (_, idx) =>
      scene(`peer-${idx}`, "Independent quartz note", "Filed."),
    );
    const wiki = corpus(
      end,
      mid,
      ...peers,
      entry,
      ...(slip ? [scene("p-2", "Mail slip", "Filed separately.")] : []),
      scene("p-1", "Other", "Filed.", "elsewhere"),
    );
    for (const domainId of [undefined, "library"])
      for (const queries of [["quartz schedule"], ["quartz allocations", "quartz schedule"]]) {
        const hits = discoverScenes(wiki, { domainId, queries, limit: 3 });
        expect(
          hits.map((hit) => hit.id),
          `${domainId ?? "global"}: ${queries.join(" / ")} (${hits.map((hit) => hit.score).join(", ")})`,
        ).toEqual([entry.id, mid.id, end.id]);
        expect(hits[0]!.score!).toBeGreaterThan(hits[1]!.score!);
        expect(hits[1]!.score!).toBeGreaterThan(hits[2]!.score!);
      }
  },
);

it.each([false, true])("keeps all three schedule pages together (draft: %s)", (withDraft) => {
  const subject = "Quartz parcel schedule";
  const entry = scene("p-1", withDraft ? `${subject} register` : "Register", "Quartz parcels for");
  const mid = scene("p-3", withDraft ? "Quantities" : subject, "Quartz (continued): Amounts for");
  const end = scene("p-4", "Totals", "Quartz (continued): Final quantities.");
  const slip = scene("p-2", "Mail slip", "Filed separately.");
  const rival = scene("rival", "Earlier parcel schedule");
  const draft = scene("draft", subject, "Draft.", "elsewhere");
  const wiki = corpus(entry, slip, mid, end, rival, ...(withDraft ? [draft] : []));
  const limit = withDraft ? 4 : 3;
  const hits = discoverScenes(wiki, { query: subject, limit });
  const leader = withDraft ? entry : mid;
  expect(hits.slice(0, withDraft ? 2 : 1).map((hit) => hit.id)).toEqual(
    withDraft ? [draft.id, entry.id] : [mid.id],
  );
  expect(hits.map((hit) => hit.id).sort()).toEqual(
    [entry.id, mid.id, end.id, ...(withDraft ? [draft.id] : [])].sort(),
  );
  const anchorScore = hits.find((hit) => hit.id === leader.id)!.score!;
  for (const hit of hits.slice(withDraft ? 2 : 1)) expect(hit.score!).toBeLessThan(anchorScore);
});

it("recovers the opening schedule page when both continued pages outrank the other schedules", () => {
  const subject = "Quartz parcel schedule";
  const wiki = corpus(
    scene("p-1", "Quartz register", "Quartz allocations for"),
    scene("p-2", "Mail slip", "Filed independently."),
    scene("p-3", "Receipt slip", "Received separately."),
    scene("p-4", subject, `${subject} (continued). Quantities by lot.`),
    scene("p-5", subject, `${subject} (continued). Final totals.`),
    ...Array.from({ length: 7 }, (_, i) =>
      scene(`schedule-${i}`, `Quartz schedule for district ${i + 1}`),
    ),
  );
  const hits = discoverScenes(wiki, { domainId: "library", query: subject, limit: 3 });
  expect(hits.map((hit) => hit.sceneId).sort()).toEqual(["p-1", "p-4", "p-5"]);
});

it("caps a lower-ranked anchor's promotion and leaves an already stronger continuation alone", () => {
  const rank = (linked: boolean, stronger: boolean) => {
    const leader = scene("catalog", "Mineral");
    const anchor = scene("p-1", "Mineral schedule", linked ? "Amounts are" : "Amounts are final.");
    const next = scene("p-2", stronger ? "Mineral" : "Report", "listed here.");
    if (!stronger) next.frontmatter.aliases = ["Mineral table"];
    return discoverScenes(corpus(leader, anchor, next), { query: "mineral" });
  };
  const before = rank(false, false);
  const after = rank(true, false);
  expect(after.map((hit) => hit.sceneId)).toEqual(["catalog", "p-1", "p-2"]);
  expect(after[2]!.score).toBe(after[1]!.score! - 1);
  expect(after[2]!.score!).toBeGreaterThan(before[2]!.score!);
  const stronger = rank(false, true);
  const linked = rank(true, true);
  expect(linked.slice(0, 2)).toEqual(stronger.slice(0, 2));
  expect(linked[2]!.sceneId).toBe("p-1");
  expect(linked[2]!.score).toBe(stronger[2]!.score);
});

it.each([false, true])(
  "gates backward fusion boosts on an outside rival (present: %s)",
  (rival) => {
    const rank = (tail: string) => {
      const next = scene("p-2", "Beryl", "listed here.");
      const wiki = corpus(scene("p-1", "Stone logs", tail), next, scene("record", "Garnet"));
      return discoverScenes(wiki, {
        queries: rival ? ["stone", "beryl", "garnet"] : ["stone", "beryl"],
      });
    };
    const before = rank("Amounts are final.");
    const after = rank("Amounts are");
    expect(after.map((hit) => hit.sceneId)).toEqual(
      rival ? ["p-2", "record", "p-1"] : ["p-2", "p-1"],
    );
    expect(after[0]!.score).toBe(before[0]!.score);
    if (rival) expect(after.at(-1)!.score).toBe(before.at(-1)!.score);
    else expect(after.at(-1)!.score!).toBeGreaterThan(before.at(-1)!.score!);
    expect(after.at(-1)!.score!).toBeLessThan(after[0]!.score!);
  },
);

it("links matching continued headers after a completed page but not unrelated subjects", () => {
  for (const [header, linked] of [
    ["## Quartz (continued): Inventory.", true],
    ["Quartz（续表）：清单。", true],
    ["## Amber (continued): Inventory.", false],
  ] as const) {
    const index = getPrecomputedWikiIndex(
      corpus(scene("p-1", "Start", "Quartz inventory."), scene("p-2", "End", header)),
    );
    expect(index.hasPageContinuations).toBe(linked);
  }
});

it("caches only whole acronym occurrences and identifier prefixes as short-term postings", () => {
  const docs = ["in GED", "changed", "engaged", "merged"].map((text, idx) =>
    scene(`note-${idx}`, "Excerpt", text),
  );
  const prefix = scene("gedarchive", "Register");
  const wiki = corpus(...docs, prefix);
  discoverScenes(wiki, { query: "ged quartz parcel granite cobalt" });
  expect(getSceneTermDf(getPrecomputedWikiIndex(wiki), "ged")).toBe(2);
  expect(
    discoverScenes(corpus(...docs), { query: "GED" })
      .map((hit) => hit.id)
      .sort(),
  ).toEqual([docs[0]!.id]);
});

it("prefers a corpus-unique entity to shared prose titles for both trace seed budgets", () => {
  const entity = scene("unique", "Zylarite archive register", "RX-718");
  const peer = scene("linked", "Filed receipt", "RX-718");
  const generic = Array.from({ length: 66 }, (_, idx) =>
    scene(
      `record-${idx}`,
      "This archive preserves the original intake ledger with the inspection schedule for later review.",
      "Filed.",
    ),
  );
  const wiki = corpus(...generic, peer, entity);
  const query = "zylarite intake ledger inspection schedule";
  const hits = discoverScenes(wiki, { query });
  expect(hits[0]!.id).toBe(entity.id);
  expect(hits[0]!.score!).toBeGreaterThanOrEqual(1.3 * hits[1]!.score!);
  expect(discoverScenes(wiki, { query, limit: 1 })).toEqual(hits.slice(0, 1));
  for (const seedTopK of [1, 3]) {
    const result = traceReferences(wiki, { query, seedTopK });
    expect(result.seeds).toEqual([entity.id]);
    expect(result.scenes.map((hit) => hit.id)).toEqual([entity.id, peer.id]);
  }
});

it("ranks shared title matches above a rare body term regardless of title length", () => {
  const wiki = corpus(
    scene("isolated", "Note", "Dolomite."),
    ...Array.from({ length: 20 }, (_, idx) =>
      scene(`record-${idx}`, idx < 5 ? `Notes on shale${" and sediment".repeat(idx * 2)}` : "Log"),
    ),
  );
  const hits = discoverScenes(wiki, { query: "dolomite shale" });
  expect(hits.slice(0, 5).map((hit) => hit.sceneId)).toEqual(
    Array.from({ length: 5 }, (_, idx) => `record-${idx}`),
  );
  expect(hits[0]!.score).toBe(hits[4]!.score);
});

it.each([2, 3])("keeps an open clause across %i standalone pages", (slips) => {
  for (const banner of [false, true]) {
    const start = scene("p-1", "Quartz intake", "Quartz intake specifies");
    const mid = scene(
      `p-${slips + 2}`,
      "Quantities",
      banner ? "(continued): Quartz quantities for" : "quantities of quartz for",
    );
    const end = scene(
      `p-${slips + 3}`,
      "Lots",
      banner ? "Quartz (continued): Remaining lots." : "remaining quartz lots.",
    );
    const wiki = corpus(
      start,
      ...Array.from({ length: slips }, (_, i) =>
        scene(`p-${i + 2}`, "Slip", "Filed independently."),
      ),
      mid,
      end,
    );
    for (const queries of [["quartz intake"], ["quartz intake", "intake schedule"]]) {
      const limited = discoverScenes(wiki, { queries, limit: 1 });
      expect(limited[0]).toMatchObject({
        id: start.id,
        missingContinuationSceneIds: [mid.id, end.id],
      });
      const full = discoverScenes(wiki, { queries, limit: 3 });
      expect(full.map((s) => s.id)).toEqual([start.id, mid.id, end.id]);
      for (const item of full) expect(item.missingContinuationSceneIds).toBeUndefined();
    }
    const route = evaluateRouteCoverage(wiki, { query: "quartz intake", topK: 1 });
    expect(route.decision).toBe("escalate_to_agent");
    expect(route.reasons).toContain(
      `Incomplete multi-page continuation for ${start.id}: missing segment(s) ${mid.id}, ${end.id}`,
    );
    expect(evaluateRouteCoverage(wiki, { query: "quartz intake", topK: 3 }).decision).toBe(
      "fast_path",
    );
  }
});
