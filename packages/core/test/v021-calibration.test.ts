import { describe, expect, it } from "vitest";
import { AnchorSchema } from "../src/browser.js";
import { inspectSceneCoverageData } from "../src/discover.js";
import {
  type Anchor,
  type LoadedWiki,
  type SceneDoc,
  discoverScenes,
  evaluateRouteCoverage,
  extractDesignatorMentions,
  normalizeDesignatorToken,
  tokenizeDiscoveryQuery,
  WikiConfigSchema,
} from "../src/index.js";

function scene(sceneId: string, title: string, content = "", domainId = "library"): SceneDoc {
  const id = `${domainId}/${sceneId}`;
  return {
    id,
    sceneId,
    domainId,
    kind: "scene",
    relativePath: `domains/${id}/index.md`,
    filePath: "",
    content,
    raw: content,
    headings: [],
    chains: [],
    details: [],
    pendingItems: [],
    hasPendingConfirmations: false,
    frontmatter: {
      schema: "scene-index/v1",
      sceneId,
      title,
      aliases: [],
      summary: "Research notes",
      maintainers: ["editor"],
      confidence: 1,
      dependsOn: [],
      repositories: [],
    },
  };
}

function corpus(...docs: SceneDoc[]): LoadedWiki {
  const wiki: LoadedWiki = {
    rootDir: ".",
    configExists: true,
    config: WikiConfigSchema.parse({ name: "library" }),
    scenes: new Map(docs.map((doc) => [doc.id, doc])),
    domains: new Map(),
    reverseDependencies: new Map(),
    parseErrors: [],
  };
  for (const { domainId, id } of docs) {
    if (!wiki.domains.has(domainId))
      wiki.domains.set(domainId, {
        domainId,
        relativePath: "",
        filePath: "",
        frontmatter: {
          schema: "domain-index/v1",
          domainId,
          title: domainId,
          aliases: [],
          summary: "domain",
          maintainers: ["editor"],
        },
        content: "",
        raw: "",
        headings: [],
        isInfrastructureDomain: false,
        sceneIds: [],
      });
    wiki.domains.get(domainId)!.sceneIds.push(id);
  }
  return wiki;
}

function anchor(kind: Anchor["kind"], page: number, sectionTitle: string): Anchor {
  return { source: "archive", file: "report.pdf", kind, pageRange: [page, page], sectionTitle };
}

describe("source × entity evidence", () => {
  it.each(["figure", "table"] as const)(
    "requires %s for each source and each matched bookmark",
    (modality) => {
      const reports = ["ARC-24-601", "ARC-25-602"].map((title, index) => {
        const doc = scene(`report-${index}`, title);
        doc.frontmatter.anchors = [
          anchor("section", 19, "Widget KX 80"),
          anchor("section", 49, "Widget KX 81"),
          anchor(modality, 1, "Cover"),
          anchor(modality, 20, "First assessment"),
          anchor(modality, 50, "Second assessment"),
        ];
        return doc;
      });
      const opts = {
        query: "KX-80 KX-81, KX 2024, ARC 2024 and ARC 2025",
        requireModality: [modality],
      };
      const run = () => evaluateRouteCoverage(corpus(...reports), opts);
      const good = run();
      expect(good.decision).toBe("fast_path");
      expect(good.coveredTargets).toEqual(["KX-80", "KX-81", "ARC 2024", "ARC 2025"]);
      expect(
        good.evidenceHandles.slice(0, 4).map((handle) => [handle.kind, handle.pageRange?.[0]]),
      ).toEqual([
        [modality, 20],
        [modality, 50],
        [modality, 20],
        [modality, 50],
      ]);
      const second = reports[1]!.frontmatter.anchors!;
      second.pop();
      expect(run()).toMatchObject({
        decision: "escalate_to_agent",
        missingTargets: [],
        missingModalities: [modality],
      });
      expect(run().reasons.join(" ")).toContain("library/report-1: KX-81");
      second.push({ ...anchor(modality, 1, "Supplement"), scopeNote: "KX-81 assessment" });
      expect(run().decision).toBe("fast_path");
      reports[1]!.frontmatter.anchors = [];
      expect(run().missingModalities).toEqual([modality]);
    },
  );

  it("does not substitute one source's images or an unrelated body hit for another source", () => {
    const left = scene("alpha", "First edition", "Budget 2025");
    left.frontmatter.sources = [{ source: "archive", path: "annual/NORTH-24-888.pdf" }];
    left.frontmatter.anchors = [anchor("figure", 1, "Cover")];
    const right = scene("beta", "Second edition");
    right.frontmatter.repositories = [
      { repo: "north-FY2025", gitUrl: "local", commitId: "abcde12" },
    ];
    const result = evaluateRouteCoverage(corpus(left, right), {
      query: "First edition and Second edition",
      targets: ["NORTH 2024", "NORTH 2025"],
      requireModality: ["figure"],
    });
    expect(result).toMatchObject({
      decision: "escalate_to_agent",
      missingModalities: ["figure"],
      missingTargets: [],
    });
    expect(result.reasons.join(" ")).toContain(right.id);
  });

  it("checks every body-only target when no source is named", () => {
    const left = scene("left", "Annual survey", "Amaranth");
    left.frontmatter.anchors = [anchor("figure", 8, "Overview")];
    const right = scene("right", "Quarterly survey", "Bergamot");
    expect(
      evaluateRouteCoverage(corpus(left, right), {
        query: "survey",
        targets: ["Amaranth", "Bergamot"],
        requireModality: ["figure"],
      }),
    ).toMatchObject({
      missingTargets: [],
      missingModalities: ["figure"],
      decision: "escalate_to_agent",
    });
  });

  it("does not count a shared prefix or another PDF's page as section evidence", () => {
    const doc = scene("almanac", "Almanac");
    doc.frontmatter.anchors = [
      anchor("section", 22, "X 826"),
      { ...anchor("figure", 22, "Overview"), file: "different.pdf" },
      anchor("figure", 1, "X-8260"),
    ];
    expect(
      evaluateRouteCoverage(corpus(doc), { query: "X-826 figure", targets: ["Almanac"] }),
    ).toMatchObject({
      missingTargets: [],
      missingModalities: ["figure"],
      decision: "escalate_to_agent",
    });
  });
});

describe("designators and numbered labels", () => {
  it.each([1970, 1999, 2024, 2049])("leaves a spaced %i year separate", (year) => {
    const text = `QRA ${year}`;
    expect(normalizeDesignatorToken(text)).toBeUndefined();
    expect(extractDesignatorMentions(text)).toEqual([]);
    expect(tokenizeDiscoveryQuery(text).groups.map((group) => group.primary)).toEqual([
      "qra",
      String(year),
    ]);
  });
  it.each(["QRA-2025", "CVE-2024-1234", "QRA-24-106831", "QRA 1969", "QRA 2050"])(
    "keeps %s as an identifier",
    (text) => {
      expect(extractDesignatorMentions(text)[0]?.canonical).toBe(
        text.toLowerCase().replace(/[ -]/g, ""),
      );
    },
  );
  it.each(["Figure 1", "Table 3", "Section 4b", "Chapter IV", "Appendix D", "Exhibit 7"])(
    "preserves the structural phrase %s",
    (label) => {
      expect(tokenizeDiscoveryQuery(`核对${label}。`).groups).toContainEqual({
        primary: label.toLowerCase(),
        threeGrams: [],
        twoGrams: [],
      });
      expect(extractDesignatorMentions(label)).toEqual([]);
      const hit = scene("pinpoint", "Topic");
      hit.frontmatter.aliases = [label];
      expect(
        discoverScenes(
          corpus(scene("noise", "Figure Table Section Chapter Appendix Exhibit"), hit),
          { query: label },
        )[0]?.id,
      ).toBe(hit.id);
    },
  );
});

describe("indexed retrieval", () => {
  it("dampens the local running header, including its spaced designator variant", () => {
    const pages = Array.from({ length: 6 }, (_, index) =>
      scene(`sheet-${index}`, "VX-99 Circular", index === 5 ? "Escrow variance" : "Filed"),
    );
    pages[0]!.frontmatter.aliases = ["VX 99"];
    const wiki = corpus(
      ...pages,
      ...Array.from({ length: 25 }, (_, index) =>
        scene(`other-${index}`, "Other periodical", "", "other"),
      ),
    );
    const search = (query: string, domainId?: string) => discoverScenes(wiki, { query, domainId });
    expect(search("VX 99", "library")[0]!.score!).toBeLessThan(search("VX 99")[0]!.score! / 2);
    expect(search("Circular VX 99 escrow variance", "library")[0]?.id).toBe(pages[5]?.id);
  });

  it("retains separate claim winners ahead of shared runners-up across domains", () => {
    const docs = ["escrow", "rebate", "margin"].map((word, index) =>
      scene(word, word, "", index === 0 ? "west" : "east"),
    );
    const general = scene("general", "escrow rebate margin", "", "west");
    const wiki = corpus(...docs, general);
    const hits = discoverScenes(wiki, { queries: ["escrow", "rebate", "margin"], limit: 3 });
    expect(new Set(hits.map((item) => item.id))).toEqual(new Set(docs.map((item) => item.id)));
  });

  it("prefers chart evidence among otherwise equivalent pages and does not boost unrelated queries", () => {
    const left = scene("first", "Quarterly performance");
    const right = scene("second", "Quarterly performance", "Dollars in millions", "supplement");
    const wiki = corpus(left, right);
    expect(discoverScenes(wiki, { queries: ["performance", "quarterly performance"] })[0]?.id).toBe(
      right.id,
    );
    expect(discoverScenes(wiki, { query: "quarterly" })[0]?.id).toBe(left.id);
  });

  it("interleaves comparable pages from a second domain rather than filling the quota with the first", () => {
    const snapshots = Array.from({ length: 4 }, (_, index) =>
      scene(`issue-${index}`, "Reserve forecast", "", "annual"),
    );
    const peer = scene("issue-1", "Reserve forecast", "", "monthly");
    const hits = discoverScenes(corpus(...snapshots, peer), {
      queries: ["reserve", "forecast"],
      limit: 4,
    });
    expect(hits.map((hit) => hit.id)).toContain(peer.id);
  });

  it("does not match Figure 10 for Figure 1 or leak matches between domain scopes", () => {
    const wiki = corpus(
      scene("plate", "Figure 1", "", "first"),
      scene("plate", "Figure 10", "", "second"),
    );
    const opts = { query: "Figure 1", limit: 2 };
    const result = discoverScenes(wiki, opts);
    expect(result.map((hit) => hit.id)).toEqual(["first/plate"]);
    result[0]!.title = "Modified return value";
    expect(discoverScenes(wiki, opts)[0]?.title).toBe("Figure 1");
    expect(discoverScenes(wiki, { ...opts, domainId: "second" })).toEqual([]);
  });

  it("preserves reverse-only phrase evidence even when the complete phrase has no posting", () => {
    const doc = scene("rare-item", "Review", "notes");
    doc.frontmatter.aliases = ["bright dawn"];
    const prefix = "unrelated ".repeat(20);
    const query = `${prefix}bright dawnsuffix`;
    const hit = discoverScenes(corpus(doc), { query, limit: 1 })[0];
    expect(hit?.matchedFields).toContain("alias");
    const noReverse = discoverScenes(corpus(doc), {
      query: `${prefix}bright other dawnsuffix`,
      limit: 1,
    })[0];
    expect(hit?.score).toBeGreaterThan(noReverse?.score ?? 0);
  });

  it("returns the exhaustive top K including ties, snippets and sub-scene evidence", () => {
    const docs = Array.from({ length: 58 }, (_, index) => {
      const doc = scene(
        `plate-${index}`,
        index % 4 ? `Notes ${index}` : "Copper survey",
        index % 3
          ? "田野调查 records; Copper ore appendix B"
          : "AX 63 basalt performance in units in millions",
      );
      doc.frontmatter.aliases = [index % 7 ? "inventory" : "mineral deposit"];
      return doc;
    });
    const wiki = corpus(...docs);
    for (const query of [
      "田野调查 Copper Appendix B",
      "auth AX-63 inventory performance",
      "notes ore pla",
      "uncommon mineral deposit suffix",
      "plate6",
      "M-OXIDE survey",
      "田野记录",
    ]) {
      const full = discoverScenes(wiki, { query });
      for (const limit of [1, 4, 12])
        expect(discoverScenes(wiki, { query, limit })).toEqual(full.slice(0, limit));
    }
  });

  it("preserves split canonical chunks and suffixes before and after full coverage inspection", () => {
    const doc = scene(
      "inventory",
      "Inventory",
      "L-M 8-2.6; NQ-RT721; ZX https://example.invalid/doc 42; QP 8A.5",
    );
    const wiki = corpus(doc, scene("other", "Other"));
    const keys = ["lm826", "m826", "nqrt721", "rt721", "zx42", "qp8a5"];
    const results = keys.map((query) =>
      discoverScenes(wiki, { query: `${query} copper quartz amber`, limit: 2 }),
    );
    for (const hits of results) expect(hits.map((hit) => hit.id)).toEqual([doc.id]);
    expect(inspectSceneCoverageData(wiki, doc.id)?.designators).toEqual(new Set(keys));
    for (const [idx, query] of keys.entries())
      expect(discoverScenes(wiki, { query: `${query} copper quartz amber`, limit: 2 })).toEqual(
        results[idx],
      );
  });

  it("indexes normalized inline paths without admitting fenced paths", () => {
    const doc = scene("markup", "Markup", "Example `left\\right`;\n```txt\n`skip\\this`\n```\n");
    const wiki = corpus(doc);
    const text = inspectSceneCoverageData(wiki, doc.id)?.allTextLower;
    expect(text).toContain("left/right");
    expect(text).not.toContain("skip/this");
    expect(discoverScenes(wiki, { query: "left/right" })[0]?.matchedFields).toContain("code");
  });

  it("batches overlapping literals without losing an interior or shorter prefix match", () => {
    const docs = [
      scene("one", "Amber", "abcd 田野记录"),
      scene("two", "Basalt", "abc"),
      scene("three", "Cedar", "bcd"),
    ];
    const query = "abcd abc bcd amber 田野";
    const individually = corpus(...docs);
    for (const term of ["abcd", "abc", "bcd", "amber", "田野"])
      discoverScenes(individually, { query: term });
    expect(discoverScenes(corpus(...docs), { query, limit: 3 })).toEqual(
      discoverScenes(individually, { query }),
    );
  });

  it.each([
    "checkin",
    "auth",
    "thentic",
    "田野调查",
    "settings_api.py",
    "superquartzite",
    "ZX 42",
    "M-SYSTEM",
  ])("keeps %s hits and scores independent of unrelated postings", (query) => {
    const relevant = scene(
      "check-in",
      "authentication",
      "田野调查；settings and api; ZX-42; M SYSTEM",
    );
    relevant.frontmatter.aliases = ["quartz"];
    const one = discoverScenes(corpus(relevant), { query });
    expect(one[0]?.id).toBe(relevant.id);
    expect(
      discoverScenes(corpus(scene("noise", "Unrelated"), relevant), { query }).find(
        (hit) => hit.id === relevant.id,
      ),
    ).toEqual(one[0]);
  });

  it("retains the 32nd posting and rejects low-bit collisions in the sampled bigram filter", () => {
    const terms = Array.from(
      { length: 32 },
      (_, idx) => `probe${String.fromCharCode(97 + (idx >> 4), 97 + (idx & 15))}`,
    );
    const last = terms[31]!;
    const collision = [...last]
      .map((letter) => String.fromCharCode(letter.charCodeAt(0) + 256))
      .join("");
    const docs = [scene("positive", "Record", last), scene("collision", "Record", collision)];
    const wiki = corpus(...docs);
    expect(discoverScenes(wiki, { query: terms.join(" ") }).map((hit) => hit.sceneId)).toEqual([
      "positive",
    ]);
    expect(discoverScenes(wiki, { query: last })).toEqual(
      discoverScenes(corpus(...docs), { query: last }),
    );
  });
});

describe("asset-specific coverage", () => {
  it.each(["figure", "table"] as const)(
    "ranks and requires the named %s in every aligned scope",
    (kind) => {
      const report = scene("report", "Quarterly review");
      const first = anchor("section", 3, "AX-12");
      const second = anchor("section", 11, "BX-24");
      const asset = (page: number, handle: string, caption: string) =>
        AnchorSchema.parse({ ...anchor(kind, page, "Appendix"), handle, caption, assetId: handle });
      const photo = asset(3, "Photo", "Artist's rendering");
      const trend = asset(3, "Trend", "Revenue Trend");
      const other = asset(11, "Other", "Revenue Trend");
      const opts = { query: `AX-12 BX-24: "Revenue Trend" ${kind}` };
      const run = (...assets: Anchor[]) => {
        report.frontmatter.anchors = [first, second, ...assets];
        return evaluateRouteCoverage(corpus(report), opts);
      };
      expect(AnchorSchema.safeParse({ ...photo, caption: "" }).success).toBe(false);
      const good = run(photo, trend, other);
      expect(good.decision).toBe("fast_path");
      expect(good.evidenceHandles.slice(0, 2).map((x) => x.handle)).toEqual(["Trend", "Other"]);
      const gap = run(photo, other);
      expect(gap.decision).toBe("escalate_to_agent");
      expect(gap.missingModalities).toEqual([kind]);
      expect(gap.reasons.join(" ")).toContain('library/report: AX-12 (missing "Revenue Trend")');
      expect(run({ ...photo, caption: undefined }, { ...other, caption: undefined }).decision).toBe(
        "fast_path",
      );
    },
  );

  it.each(["Figure 1", "Fig. 1", "图 1", "Table 1", "表 1", "Chart 1"])(
    "respects the number boundary in %s",
    (label) => {
      const report = scene("edition", "Catalog");
      const kind = /Table|表/.test(label) ? "table" : "figure";
      const query = `Catalog ${label}`;
      const run = (title: string) => {
        report.frontmatter.anchors = [anchor(kind, 5, title)];
        return evaluateRouteCoverage(corpus(report), { query });
      };
      expect(run(`${label}0`).missingModalities).toEqual([kind]);
      expect(run(label).decision).toBe("fast_path");
    },
  );

  it("ignores issuer prefixes and matches an unquoted title beside a Chinese modality", () => {
    const report = scene("journal", "Journal");
    report.frontmatter.anchors = [{ ...anchor("figure", 1, "Atlas"), caption: "Sales Forecast" }];
    const run = (query: string) => evaluateRouteCoverage(corpus(report), { query });
    expect(run("Journal: ORG Sales Forecast 原图").decision).toBe("fast_path");
    expect(run("Journal: ORG Revenue Trend 原图").missingModalities).toEqual(["figure"]);
  });
});

describe("body frequency and scoped query fusion", () => {
  it("ranks a designator confirmed by both title and alias ahead of an alias alone", () => {
    const overview = scene("a-overview", "Overview", "Quarterly output");
    const subject = scene("b-subject", "AX 42 overview", "Quarterly output");
    for (const doc of [overview, subject]) doc.frontmatter.aliases = ["AX 42"];
    const hits = discoverScenes(corpus(overview, subject), { query: "AX-42 quarterly output" });
    expect(hits.map((hit) => hit.id)).toEqual([subject.id, overview.id]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score!);
  });

  it("keeps the high-TF page above the structured leader with and without WAND pruning", () => {
    const docs = Array.from({ length: 18 }, (_, i) => scene(`sheet-${i}`, "Circular"));
    for (const doc of docs) doc.frontmatter.summary = "Weekly bulletin";
    docs[0]!.frontmatter.title = "Bulletin digest";
    docs[0]!.content = "mica";
    docs[1]!.content = "mica ".repeat(8);
    docs[2]!.content = "mica";
    const wiki = corpus(...docs);
    const options = { domainId: "library", query: "bulletin mica" };
    const exhaustive = discoverScenes(wiki, options);
    expect(exhaustive[0]?.id).toBe(docs[1]!.id);
    expect(discoverScenes(wiki, { ...options, limit: 1 })).toEqual(exhaustive.slice(0, 1));
    docs[1]!.content = "mica ".repeat(80);
    expect(discoverScenes(corpus(...docs), options)[0]?.score).toBe(exhaustive[0]?.score);
  });

  it("keeps claim pages above boilerplate and out-of-scope designator winners", () => {
    const docs = Array.from({ length: 24 }, (_, i) =>
      scene(`sheet-${i}`, "Annual bulletin", i < 4 ? "Escrow adjustments" : "Standard issue"),
    );
    docs[4]!.frontmatter.title = "Bulletin";
    docs[5]!.frontmatter.title = "Auxiliary";
    docs[6]!.frontmatter.title = "NX-991";
    const other = scene("other", "NX-99", "", "elsewhere");
    const wiki = corpus(...docs, other);
    const hits = discoverScenes(wiki, {
      domainId: "library",
      queries: ["escrow adjustments", "bulletin", "NX-99 auxiliary"],
      limit: 4,
    });
    expect(hits.map((x) => x.id)).toEqual(docs.slice(0, 4).map((x) => x.id));
  });
});
