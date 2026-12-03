import { describe, expect, it } from "vitest";
import { corpus, scene } from "./discovery-fixture.js";
import {
  computeCrossSceneReferenceLinks as link,
  discoverScenes,
  discoverScenesWithRelations,
  extractReferenceCodes,
  getRelations,
  inferReferenceNamespace as namespace,
  validateWiki,
} from "../src/index.js";
import type { ReferenceLinkCandidateScene } from "../src/types.js";

function entry(
  id: string,
  file = `${id}.md`,
  text = "QA-123",
  title = "",
): ReferenceLinkCandidateScene {
  return { id, file, domainId: "reports", text, title };
}

describe("document reference linking", () => {
  it("canonicalizes uniform-case identifiers and preserves distinct suffixes in encounter order", () => {
    expect(
      extractReferenceCodes("ZX-999-1A QA-123 ZX-999-1A qa-222 A-123 AA-12 XQA-12345678901"),
    ).toEqual(["ZX-999-1A", "QA-123", "QA-222"]);
    expect(extractReferenceCodes("QA\u2011123. qa/123/a QA.123.A QA-123-B qa-123")).toEqual([
      "QA-123",
      "QA-123-A",
      "QA-123-B",
    ]);
    expect(
      extractReferenceCodes(
        [
          "https://host/#QA-123 ftp://host/qa/123 /QA-123 x.QA-123 qa@QA-123 a_QA-123",
          "v1.2.3 a/1234/b foo.123.456.789 file.2024.pdf QA-2025-denominator.txt",
          "QA-2025-flow Alpha-2024-a.md post-1989 fig.102 pp.100",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
  it("uses explicit series and date metadata in priority order", () => {
    expect(
      namespace({
        file: "Acme Corp 2024 Ledger.pdf",
        source: "Else 2025",
        title: "  Main   Office | Index",
      }),
    ).toBe("main office:2024");
    expect(namespace({ file: "dir\\Acme Corp 2024 Ledger.pdf", title: "2024-05-01 | Page" })).toBe(
      "acme corp:2024",
    );
    expect(namespace({ file: "ORG_Report-A.pdf" })).toBe("series:org");
    expect(namespace({ source: "Acme-2023-corpus" })).toBe("acme:2023");
    expect(namespace({ domainId: "area-2022", source: "area-2022-corpus" })).toBe("year:2022");
    expect(namespace({ domainId: "area", source: "area" })).toBe("undated");
    expect(namespace({ title: "2020" }, "global")).toBe("global");
    for (const issuer of ["Alpha", "Beta", "Acme Corp"]) {
      expect(namespace({ file: `2025-09-20_${issuer}-x.md` })).toBe(`${issuer.toLowerCase()}:2025`);
      expect(namespace({ file: `20250920_${issuer}_x.md` })).toBe(`${issuer.toLowerCase()}:2025`);
    }
    for (const file of ["2024-a.md", "2024-b.md"]) expect(namespace({ file })).toBe("year:2024");
  });
  it("filters a document's repeated boilerplate without suppressing other documents", () => {
    const rows = [
      entry("a", "d/a"),
      entry("b", "d\\a"),
      entry("c", "d/a", ""),
      entry("x"),
      entry("y"),
    ];
    expect([...link(rows).dependsOnByScene]).toEqual([["x", ["y"]]]);
    rows.push(entry("d", "d/a", ""));
    expect(link(rows).dependsOnByScene.get("a")).toEqual(["x", "y"]);
    expect(link([entry("a", "d/a"), entry("b", "d\\a")]).edgeCount).toBe(0);
    expect(
      link([entry("a", "d/a"), entry("b", "d/a")], { crossDocumentOnly: false }).edgeCount,
    ).toBe(1);
  });
  it("isolates editions and issuers and resolves only unambiguous undated mentions", () => {
    const a = entry("a", "2024.pdf", "QA-123", "Acme | A"),
      b = entry("b", "appendix.md", "QA-123", "Acme | B");
    expect(link([a, b])).toMatchObject({ edgeCount: 1, ambiguousCodes: [] });
    expect(link([a, b], { scopeMode: "series-year" }).edgeCount).toBe(0);
    const c = entry("c", "2025.pdf", "QA-123", "Acme | C"),
      d = entry("d", "other 2024.md", "QA-123", "Other | D");
    expect(link([a, b, c, d])).toMatchObject({ edgeCount: 0, ambiguousCodes: ["QA-123"] });
    expect(link([a, b, c, d], { scopeMode: "global" })).toMatchObject({
      edgeCount: 3,
      ambiguousCodes: [],
    });
    expect(link([a, entry("z")]).edgeCount).toBe(1);
    expect(link([a, c, entry("z")]).edgeCount).toBe(0);
  });
  it("skips oversized groups and builds a stable lexical star", () => {
    const rows = ["d", "c", "b", "a"].map((id) => entry(id, id, "QA-123 QA-456"));
    expect([...link(rows).dependsOnByScene]).toEqual([["a", ["b", "c", "d"]]]);
    expect(link(rows, { maxGroupSize: 3 })).toMatchObject({
      edgeCount: 0,
      skippedHubCodes: [
        { code: "QA-123", sceneCount: 4 },
        { code: "QA-456", sceneCount: 4 },
      ],
    });
    const more = Array.from({ length: 9 }, (_, i) => entry(String(i)));
    expect(link(more.slice(0, 5))).toMatchObject({ edgeCount: 4, skippedHubCodes: [] });
    expect(link(more)).toMatchObject({
      edgeCount: 0,
      skippedHubCodes: [{ code: "QA-123", sceneCount: 9 }],
    });
  });
  it.each(["Correction to 2024 accession QA-123.", "Accession qa/123 (FY 2024)."])(
    "links an explicitly cited edition across host years: %s",
    (text) => {
      const rows = [
        entry("a", "Alpha-2025-a.md", text),
        entry("b", "Alpha-2024-b.md"),
        entry("c", "Alpha-2025-c.md", "2024; current accession QA-123."),
      ];
      expect([...link(rows).dependsOnByScene]).toEqual([["a", ["b"]]]);
      rows[0]!.text += " Current accession QA-123.";
      expect([...link(rows).dependsOnByScene]).toEqual([["a", ["b", "c"]]]);
      expect(link(rows, { scopeMode: "global", maxGroupSize: 3 })).toMatchObject({
        edgeCount: 2,
        skippedHubCodes: [],
      });
    },
  );
  it("keeps shortest-hop order under every path orientation and either insertion order", () => {
    for (let mask = 0; mask < 8; mask++) {
      const docs = ["Needleword", "Ledger", "Index", "Memo"].map((title, i) =>
        scene(`p${i + 1}`, title),
      );
      const root = docs[0]!;
      const branch = scene("a", "Appendix");
      branch.frontmatter.dependsOn = [root.id];
      for (let i = 0; i < 3; i++) {
        const reverse = (mask >> i) & 1;
        docs[i + reverse]!.frontmatter.dependsOn.push(docs[i + 1 - reverse]!.id);
      }
      const expected = [root.id, branch.id, ...docs.slice(1).map((d) => d.id)];
      for (const order of [
        [...docs, branch],
        [branch, ...docs.toReversed()],
      ]) {
        const wiki = corpus(...order);
        for (const direction of ["both", "undirected"] as const) {
          const relations = getRelations(wiki, root.id, { direction, depth: 3 });
          expect(relations.visited).toEqual(expected);
          expect(relations.edges.map((e) => e.depth)).toEqual([1, 1, 2, 3]);
          expect(relations.cycles).toEqual([]);
        }
        expect(
          discoverScenesWithRelations(wiki, { query: "Needleword", relationDepth: 3 }).map(
            (d) => d.id,
          ),
        ).toEqual(expected);
      }
    }
  });
  it("defers sibling leaves only while at least two remain outside the query seeds", () => {
    const parent = scene("parent", "Quartz");
    const first = scene("a", "Quartz receipt");
    const second = scene("b", "Appendix");
    const branch = scene("branch", "Ledger");
    const end = scene("end", "Totals");
    parent.frontmatter.dependsOn = [first.id, second.id, branch.id];
    branch.frontmatter.dependsOn = [end.id];
    const wiki = corpus(parent, first, second, branch, end);
    const rank = (seedTopK: number) =>
      discoverScenesWithRelations(wiki, { query: "quartz", relationDepth: 3, seedTopK }).map(
        (hit) => hit.sceneId,
      );
    expect(rank(1)).toEqual(["parent", "branch", "end", "a", "b"]);
    expect(rank(2)).toEqual(["parent", "a", "b", "branch", "end"]);
  });
  it("reports duplicate and orphaned generated dependencies on their own field", async () => {
    const a = scene("a", "Index"),
      b = scene("b", "Ledger");
    a.frontmatter.dependsOn = [b.id];
    a.frontmatter.autoDependsOn = [b.id, b.id, "library/missing"];
    const result = await validateWiki(corpus(a, b));
    expect(result.issues.filter((issue) => issue.field === "autoDependsOn")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "DUPLICATE_DEPENDENCY", severity: "warning" }),
        expect.objectContaining({ code: "ORPHAN_AUTO_DEPENDENCY", severity: "error" }),
      ]),
    );
  });
  it("observes in-place edge revisions, directed cycles, and missing targets", () => {
    const a = scene("a", "First"),
      b = scene("b", "Second");
    a.frontmatter.dependsOn = [b.id, b.id];
    const wiki = corpus(a, b);
    const traverse = () => getRelations(wiki, a.id, { direction: "undirected", depth: 2 });
    expect(traverse().edges).toHaveLength(1);
    a.frontmatter.dependsOn.splice(0, 2, a.id, "library/missing");
    wiki.reverseDependencies.get(b.id)!.splice(0);
    wiki.reverseDependencies.set(a.id, [a.id]);
    expect(traverse()).toMatchObject({
      visited: [a.id],
      edges: [
        { from: a.id, to: a.id, depth: 1, direction: "deps" },
        { from: a.id, to: "library/missing", depth: 1, direction: "deps", missingTarget: true },
      ],
      danglingTargets: ["library/missing"],
      cycles: [`${a.id} -> ${a.id}`],
    });
  });
  it("adds only mutable outgoing edges and respects existing transitive paths", () => {
    const rows = [
      entry("a"),
      entry("b"),
      entry("z"),
      { ...entry("c"), existingDependsOn: ["transit"] },
      { ...entry("transit", "other", ""), existingDependsOn: ["z"] },
    ];
    const result = link(rows, { mutableSceneIds: new Set(["b", "z"]) });
    expect([...result.dependsOnByScene]).toEqual([
      ["b", ["a", "c", "z"]],
      ["z", ["a"]],
    ]);
    expect(link([{ ...entry("b"), existingDependsOn: ["a"] }, entry("a")]).edgeCount).toBe(0);
  });
  it("preserves seed metadata and merges dependencies by hop and ID", () => {
    const a = scene("a", "Needleword"),
      b = scene("b", "Ledger"),
      c = scene("c", "Appendix", "", "other"),
      d = scene("d", "Index");
    a.frontmatter.dependsOn = [d.id, b.id];
    b.frontmatter.dependsOn = [c.id];
    const w = corpus(a, b, c, d),
      query = "Needleword";
    const base = discoverScenes(w, { query });
    expect(base.map((x) => x.id)).toEqual([a.id]);
    const expanded = discoverScenes(w, { query, domainId: "library", expandRelations: true });
    expect(expanded.map((x) => x.id)).toEqual([a.id, b.id, d.id, c.id]);
    expect(expanded[0]).toEqual(base[0]);
    expect(expanded[3]?.matchedFields).toEqual(["relation"]);
    expect(discoverScenes(w, { query, limit: 2, expandRelations: { depth: 1 } })).toEqual(
      expanded.slice(0, 2),
    );
    expect(discoverScenes(w, { query, expandRelations: { direction: "dependents" } })).toEqual(
      base,
    );
    expect(discoverScenes(w, { expandRelations: true })).toEqual(discoverScenes(w));
  });
});
