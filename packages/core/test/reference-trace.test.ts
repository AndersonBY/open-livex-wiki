import { expect, it } from "vitest";
import {
  computeCrossSceneReferenceLinks,
  discoverScenesWithRelations,
  traceReferences,
  lookupScenesByReference,
  normalizeReferenceCode,
  auditReferenceProvenance,
} from "../src/browser.js";
import { scene, corpus } from "./discovery-fixture.js";

it("prioritizes the full entity chain over a seed matching three shared register words", () => {
  const query = "Quartz intake review register";
  const chain = Array.from({ length: 6 }, (_, i) =>
    scene(
      `stage-${i}`,
      i ? "Record" : "Quartz register for intake review",
      [i && `QA-${100 + i}`, i < 5 && `QA-${101 + i}`].filter(Boolean).join(" "),
    ),
  );
  const generic = scene("other", "Beryl register for intake review", "QB-101");
  for (const seed of [chain[0]!, generic]) seed.frontmatter.aliases = ["register"];
  const neighbors = ["annex", "supplement"].map((id) => scene(id, "Record", "QB-101"));
  for (const [i, doc] of chain.slice(0, -1).entries())
    doc.frontmatter.dependsOn = [chain[i + 1]!.id];
  generic.frontmatter.dependsOn = neighbors.map((doc) => doc.id);
  const wiki = corpus(...chain, generic, ...neighbors);
  const hits = discoverScenesWithRelations(wiki, {
    query,
    seedTopK: 2,
    limit: 8,
    relationDepth: 5,
  });
  const ratio = hits[0]!.score! / hits[1]!.score!;
  expect(ratio).toBeGreaterThanOrEqual(1.3);
  expect(ratio).toBeLessThan(1.5);
  expect(hits.slice(0, 7).map((hit) => hit.id)).toEqual([
    chain[0]!.id,
    generic.id,
    ...chain.slice(1).map((doc) => doc.id),
  ]);
  expect(traceReferences(wiki, { query, seedTopK: 2 }).scenes.map((s) => s.id)).toEqual(
    chain.map((doc) => doc.id),
  );
});

it.each([0, 3, 6, 9])(
  "traces a chain through %i copy notices, with and without materialized edges",
  (copies) => {
    const chain = [
      "QA-100",
      "QA-100 QA-200",
      "QA-200 QA-300",
      "QA-300 QA-400",
      "QA-400 QA-500",
      "QA-500",
    ].map((content, i) =>
      scene("record", i === 0 ? "Quartz register" : "Record", content, `stage-${i}`),
    );
    const notices = Array.from({ length: copies }, (_, i) =>
      scene("notice", "Copy", "QA-200", `copy-${i}`),
    );
    const fallback = scene("record", "Register", "QB-100", "second");
    const other = scene("detail", "Other", "QB-100", "other");
    const docs = [...chain, ...notices, fallback, other];
    const ids = chain.map((d) => d.id);
    const w = corpus(...docs);
    const traced = traceReferences(w, {
      query: "Quartz register",
      domainId: "stage-0",
      seedTopK: 2,
    });
    expect(traced.scenes.map((d) => d.id)).toEqual(ids);
    expect(traced.steps.find((s) => s.code === "QA-200")).toMatchObject({
      candidateCount: copies + 1,
      retainedSceneIds: [ids[2]],
    });
    expect(lookupScenesByReference(w, "qa/200").map((m) => m.id)).toHaveLength(copies + 2);
    const links = computeCrossSceneReferenceLinks(
      docs.map((d) => ({ id: d.id, domainId: d.domainId, text: d.content })),
    );
    if (copies === 9) expect(links.skippedHubCodes).toEqual([{ code: "QA-200", sceneCount: 11 }]);
    for (const doc of docs) doc.frontmatter.dependsOn = links.dependsOnByScene.get(doc.id) ?? [];
    expect(chain[1]!.frontmatter.dependsOn).toContain(ids[2]);
    for (const seedTopK of [1, 2])
      for (const limit of [8, 16]) {
        const expanded = discoverScenesWithRelations(corpus(...docs), {
          query: "Quartz register",
          relationDepth: 5,
          seedTopK,
          limit,
        }).map((s) => s.id);
        expect(expanded.slice(seedTopK, seedTopK + 5)).toEqual(ids.slice(1));
        if (seedTopK === 2) expect(expanded[1]).toBe(fallback.id);
      }
  },
);

it("tracks namespaces per code occurrence without crossing ambiguous editions", () => {
  expect(normalizeReferenceCode("qa/123/a")).toBe("QA-123-A");
  expect(normalizeReferenceCode("QA‑123")).toBe("QA-123");
  const docs = [2024, 2025].map((y) => scene("item", `Group | ${y}`, "QA-123", `edition-${y}`));
  const later = scene("note", "Group | 2025", "Correction: QA-123 (2024). QB-777.", "notes");
  const w = corpus(...docs, later);
  expect(
    lookupScenesByReference(w, "QA-123", { namespace: "group:2024" }).map((m) => m.id),
  ).toEqual([later.id, docs[0]!.id]);
  expect(traceReferences(w, { seedSceneIds: [docs[0]!.id] }).scenes.map((s) => s.id)).toEqual([
    docs[0]!.id,
    later.id,
  ]);
  expect(traceReferences(w, { codes: ["qa/123"], maxSteps: 1, limit: 1 }).exhaustedBudget).toBe(
    true,
  );
});

it("recognizes any oriented pair in a linkable group and describes missing star links", () => {
  const docs = ["alpha", "beta", "gamma"].map((domain) => scene("one", "Index", "QA-123", domain));
  docs[1]!.frontmatter.dependsOn = [docs[2]!.id];
  docs[2]!.frontmatter.dependsOn = [docs[0]!.id];
  const audit = auditReferenceProvenance(corpus(...docs));
  expect(audit.edges.map((e) => [e.status, e.codes])).toEqual([
    ["derived_active", ["QA-123"]],
    ["derived_active", ["QA-123"]],
  ]);
  expect(audit.summary).toMatchObject({ unattributedDerivedCount: 2, missingAutoEdgeCount: 2 });
});

it("reports a recorded automatic edge whose evidence has disappeared", () => {
  const from = scene("alpha", "Alpha", "QA-123");
  const to = scene("beta", "Beta", "QB-456");
  from.frontmatter.dependsOn = [to.id];
  from.frontmatter.autoDependsOn = [to.id];
  const report = auditReferenceProvenance(corpus(from, to));
  expect(report.edges).toEqual([
    {
      from: from.id,
      to: to.id,
      codes: [],
      recordedInAutoDependsOn: true,
      status: "derived_stale",
    },
  ]);
});
