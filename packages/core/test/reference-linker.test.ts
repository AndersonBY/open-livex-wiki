import { describe, expect, it } from "vitest";
import { corpus, scene } from "./discovery-fixture.js";
import {
  computeCrossSceneReferenceLinks as link,
  discoverScenes,
  extractReferenceCodes,
  inferReferenceNamespace as namespace,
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
  it("extracts formal uppercase codes once in encounter order", () => {
    expect(
      extractReferenceCodes("ZX-999-1A QA-123 ZX-999-1A qa-222 A-123 AA-12 XQA-12345678901"),
    ).toEqual(["ZX-999-1A", "QA-123"]);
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
      skippedHubCodes: ["QA-123", "QA-456"],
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
