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

it("retains a terminal voucher alongside the continuation with residual or targeted budget", () => {
  const docs = [
    ["intake", "Quartz register", "QR-111"],
    ["batch", "Batch", "QR-111 BT-222"],
    ["appeals", "Appeals", "BT-222 AP-333"],
    ["review", "Review", "AP-333 RV-444"],
    ["ruling", "Ruling", "RV-444"],
    ["settlement", "Settlement voucher", "BT-222"],
  ].map(([domain, title, content]) => scene("record", title!, content, domain!));
  const wiki = corpus(...docs),
    ids = docs.map((doc) => doc.id);
  for (const seed of [{ query: "Quartz register" }, { seedSceneIds: [ids[0]!] }]) {
    for (const limit of [8, 16]) {
      const result = traceReferences(wiki, { ...seed, limit });
      expect(result.scenes.map((s) => s.id)).toEqual(ids);
      expect(result.steps.find((s) => s.code === "BT-222")?.retainedSceneIds).toEqual([
        ids[2],
        ids[5],
      ]);
      expect(result.exhaustedBudget).toBe(false);
    }
    expect(traceReferences(wiki, { ...seed, limit: 5 }).exhaustedBudget).toBe(true);
  }
  for (const limit of [3, 4]) {
    const result = traceReferences(wiki, {
      query: "Quartz register settlement voucher",
      domainId: "intake",
      limit,
    });
    expect(result.scenes.map((s) => s.id)).toContain(ids[5]);
  }
  for (const copies of [3, 6, 9]) {
    const notices = Array.from({ length: copies }, (_, i) =>
      scene("notice", "Courtesy copy", "BT-222", `copy-${i}`),
    );
    const report = traceReferences(corpus(...docs, ...notices), {
      query: "Quartz register settlement voucher courtesy copy",
      domainId: "intake",
    });
    expect(report.scenes.map((s) => s.id).sort()).toEqual([...ids].sort());
    expect(report.steps.flatMap((s) => s.retainedSceneIds)).not.toContain(notices[0]!.id);
  }
});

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

it("identifies only the canonical directed star and preserves a reverse manual edge", () => {
  const docs = ["alpha", "beta", "gamma"].map((domain) => scene("one", "Index", "QA-123", domain));
  docs[0]!.frontmatter.dependsOn = [docs[1]!.id];
  docs[2]!.frontmatter.dependsOn = [docs[0]!.id];
  const audit = auditReferenceProvenance(corpus(...docs));
  expect(audit.edges.map((e) => [e.status, e.codes])).toEqual([
    ["derived_active", ["QA-123"]],
    ["legacy_unattributed", ["QA-123"]],
  ]);
  expect(audit.unattributedDerivedEdges).toEqual([audit.edges[0]]);
  expect(audit.summary).toMatchObject({ unattributedDerivedCount: 1, missingAutoEdgeCount: 0 });
});

it("reports a recorded edge outside the current directed star as stale", () => {
  const a = scene("alpha", "Index", "QA-123", "first"),
    b = scene("beta", "Index", "QA-123", "second");
  b.frontmatter.dependsOn = [a.id];
  b.frontmatter.autoDependsOn = [a.id];
  expect(auditReferenceProvenance(corpus(a, b)).edges).toMatchObject([
    {
      from: b.id,
      to: a.id,
      recordedInAutoDependsOn: true,
      status: "derived_stale",
      codes: ["QA-123"],
    },
  ]);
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

it.each([3, 4, 6])("retains all %i distinct installments in a single-code volume", (size) => {
  const code = "QX-100100";
  const entry = scene("entry", "Register", code, "ledger");
  const vouchers = Array.from({ length: size }, (_, i) => {
    const index = size === 3 ? ["one", "two", "three"][i] : i + 1;
    const title = `${code} | Signed installment ${index} | ${1255 + i} crowns.`;
    return scene(`p-${i + 1}`, title, title, "vouchers");
  });
  const note = scene("aaa", "Mailroom copy", code, "vouchers");
  const review = scene("review", "Review", code + " RV-303", "panel");
  const closure = scene("closure", "Closure", "RV-303", "panel");
  const notices = Array.from({ length: size === 4 ? 9 : size }, (_, i) =>
    scene(
      `copy-${i}`,
      "Courtesy notice",
      `Courtesy notice regarding batch ${code}. Circulation copy only; no settlement authority.`,
      "notices",
    ),
  );
  const wiki = corpus(entry, ...vouchers, review, closure, note, ...notices);
  for (const scopeMode of ["global", "auto"] as const) {
    const matches = lookupScenesByReference(wiki, code, { scopeMode });
    expect(matches).toHaveLength(wiki.scenes.size - 1);
    expect(new Set(matches.map((m) => m.namespace))).toEqual(
      new Set([scopeMode === "global" ? "global" : "undated"]),
    );
    const opts = { scopeMode, seedSceneIds: [entry.id], limit: 30 };
    const trace = traceReferences(wiki, opts);
    expect(trace.scenes.map((s) => s.id)).toEqual([
      entry.id,
      review.id,
      closure.id,
      ...vouchers.map((s) => s.id),
      note.id,
    ]);
    expect(trace.suppressedTerminalCount).toBe(notices.length);
    expect(trace.steps.find((s) => s.code === code)?.suppressedTerminalCount).toBe(notices.length);
    expect(trace.exhaustedBudget).toBe(false);
    expect(traceReferences(wiki, { ...opts, limit: size + 3 })).toMatchObject({
      exhaustedBudget: true,
    });
    const all = traceReferences(wiki, { ...opts, includeAllTerminals: true });
    expect(all.suppressedTerminalCount).toBe(0);
    expect(all.scenes).toHaveLength(wiki.scenes.size);
  }
});

it.each([3, 4, 6])("retains %i amount-only originals across page and outline scenes", (size) => {
  const code = "QX-100100";
  for (const outline of [false, true]) {
    const record = (id: string, text: string) => {
      const file = `${id}.pdf`;
      const summary = `Outline of "${text}" (${file}) from corpus source "ledger".`;
      const content = outline
        ? [
            `# ${text}`,
            "## 1. Business Background",
            summary,
            `- **Corpus Source**: ledger → ${file}`,
            "- **Ingestion**: Generated by `olw ingest-docs`.",
            "## 2. Change History",
            "| Date | Summary | Source Baseline |",
            "| --- | --- | --- |",
            `| 2025-01-01 | Ingested document outline via \`olw ingest-docs\` | ${file} |`,
            "## 3. Chain Details",
            "### Section 1: Entry (p.1)",
            `- **Location**: ${file} p.1`,
            `- **Summary**: ${text}`,
            "## 4. Pending Confirmations",
            "None",
          ].join("\n")
        : text;
      const doc = scene(id, text, content, "ledger");
      doc.frontmatter.summary = outline ? summary : text;
      return doc;
    };
    const receipts = Array.from({ length: size }, (_, i) =>
      record(
        `voucher-${i}`,
        `${code} | Independently signed cash receipt. Amount received: ${1250 + i * 115} crowns.`,
      ),
    );
    const notices = ["quartz", "granite", "slate"].map((id) =>
      record(
        id,
        `Courtesy notice regarding batch ${code}. Circulation copy only; no settlement authority.`,
      ),
    );
    const wiki = corpus(...receipts, ...notices);
    const options = { codes: [code], query: "quartz", seedTopK: 0 };
    const result = traceReferences(wiki, options);
    expect(result.scenes.map((item) => item.id)).toEqual(receipts.map((item) => item.id));
    expect(result.suppressedTerminalCount).toBe(3);
    expect(traceReferences(wiki, { ...options, includeAllTerminals: true }).scenes).toHaveLength(
      size + 3,
    );
  }
});

it("keeps code-bearing record labels in the undated namespace", () => {
  const code = "QX-100100";
  const docs = ["Batch", "Reference"].map((label) =>
    scene(label.toLowerCase(), `${label} ${code} | Ledger entry`, code),
  );
  expect(lookupScenesByReference(corpus(...docs), code, { scopeMode: "auto" })).toMatchObject(
    docs.map((doc) => ({ id: doc.id, namespace: "undated" })),
  );
});
