import { describe, expect, it, vi } from "vitest";
import { discoverScenes } from "../src/discover.js";
import { SceneSearchRow } from "../src/discover/scene-document.js";
import { corpus, scene } from "./discovery-fixture.js";

function assertExactPrunedTopK(
  wiki: ReturnType<typeof corpus>,
  queries: readonly string[],
  limits: readonly number[] = [1, 2, 3, 5, 8, 12],
): void {
  for (const query of queries) {
    const exhaustive = discoverScenes(wiki, { query });
    for (const limit of limits) {
      const pruned = discoverScenes(wiki, { query, limit });
      expect(pruned, `query=${JSON.stringify(query)} limit=${limit}`).toEqual(
        exhaustive.slice(0, limit),
      );
    }
  }
}

describe("discoverScenes exact finite upper-bound pruning", () => {
  it("preserves exact Top-K for CJK n-gram, stripped stem, generic suffix, and high-TF queries", () => {
    const exactTitle = scene(
      "cross-border-clearing",
      "跨境支付清算协议",
      "核心场景：跨境支付清算协议支持多币种清分与手续费拆账。",
      "settlement",
    );
    exactTitle.frontmatter.aliases = ["跨境清算"];

    const rawStemHit = scene(
      "raw-stem-doc",
      "通用路由说明",
      "文档明确说明关于跨境支付结算模块的完整调用边界。",
      "settlement",
    );

    const strippedTitle = scene(
      "cross-border-settlement",
      "跨境支付结算核销",
      "负责跨境支付结算后的资金核销、异常挂账与清分明细回传。",
      "settlement",
    );

    const highTfBody = scene(
      "high-tf-body",
      "月度巡检记录",
      `${"跨境支付结算 ".repeat(10)}用于验证高频正文词频加分不被误剪。`,
      "audit",
    );

    const genericSuffix = scene(
      "risk-platform",
      "风控拦截服务",
      "实时风控拦截服务负责黑名单与频控校验。",
      "risk",
    );

    const noise = Array.from({ length: 80 }, (_, idx) => {
      const domainId = idx % 2 === 0 ? "ledger" : "gateway";
      const doc = scene(
        `noise-${idx}`,
        `常规业务场景 ${idx}`,
        idx % 3 === 0
          ? "日常交易涉及支付通道、结算对账与风控拦截日志，服务运行正常。"
          : "系统定期核对跨境批次、清算状态以及协议回调记录。",
        domainId,
      );
      if (idx % 13 === 0) doc.frontmatter.summary = "包含常规支付与结算周期说明";
      return doc;
    });

    const wiki = corpus(exactTitle, rawStemHit, strippedTitle, highTfBody, genericSuffix, ...noise);
    assertExactPrunedTopK(wiki, [
      "跨境支付清算",
      "跨境支付清算协议",
      "关于跨境支付结算模块",
      "请问风控拦截服务",
      "跨境支付清算 风控拦截",
    ]);
  });

  it("handles subGram > primary (+8 bonus), >3 hitting bigrams, reverse/collapsed hits, and spaced a-xxxx rare anchors", () => {
    // Scene where primary hits body (16), while 5 distinct twoGrams hit title/alias/body so subGramScore > primary (+8)
    const subGramBeatsPrimary = scene(
      "subgram-plus8",
      "甲乙 乙丙 丙丁 丁戊 戊己",
      "正文仅出现一次甲乙丙丁戊己，测试 subGramScore > primaryHit 的 +8 上界。",
      "alpha",
    );
    subGramBeatsPrimary.frontmatter.aliases = ["甲乙", "乙丙", "丙丁", "丁戊", "戊己"];

    // Scene with short 2-char CJK title matched via reversePostings by a 3-gram ("丙丁戊") or rawToken
    const reverseCjk = scene("rev-cjk", "丁戊", "独立背景说明。", "alpha");

    // Spaced a-xxxx rare anchor match ("e commerce" starts title, triggering rareAnchorBonus when activeSize >= 16)
    const spacedAnchor = scene(
      "ecom-spaced",
      "e commerce storefront",
      "Checkout and fulfillment pipeline.",
      "beta",
    );
    const collapsedAnchor = scene(
      "ecommerce",
      "E-Commerce Gateway",
      "Handles payment tokenization.",
      "beta",
    );

    // Designator starts title (canonicalScore >= 72 triggers rareAnchorBonus)
    const desigAnchor = scene(
      "ax-guide",
      "AX-12 Calibration",
      "Hardware calibration guide.",
      "beta",
    );

    // Low-scoring detail-only and code-span-only hits that must NOT be misclassified as weak body-only hits
    const detailOnly = scene("detail-only", "归档目录", "无关正文。", "gamma");
    detailOnly.details = [
      {
        name: "appendix",
        title: "附注",
        relativePath: "domains/gamma/detail-only/appendix.md",
        filePath: "",
        content: "详情附件记录了甲乙与乙丙的对照说明。",
        raw: "详情附件记录了甲乙与乙丙的对照说明。",
      },
    ];
    const codeSpanOnly = scene(
      "code-span-only",
      "脚本清单",
      "调用 `甲乙` 与 `乙丙` 辅助工具完成核验。",
      "gamma",
    );

    // Low-threshold corpus (< 65 topStructuredScore case when querying stripped stem only present in body)
    const stemBodyA = scene("stem-body-a", "日常记录 A", "包含甲乙丙丁与戊己的普通描述。", "gamma");
    const stemBodyB = scene("stem-body-b", "日常记录 B", "包含甲乙丙丁与戊己的普通描述。", "gamma");

    const filler = Array.from({ length: 40 }, (_, i) =>
      scene(
        `fill-${i}`,
        `归档条目 ${i}`,
        i % 2 === 0
          ? "一般文本中零散出现甲乙、丙丁与戊己字样，以及 ecommerce 说明。"
          : "普通归档条目，偶尔提及 e commerce 与 ax 12 编号。",
        "gamma",
      ),
    );

    const wiki = corpus(
      subGramBeatsPrimary,
      reverseCjk,
      spacedAnchor,
      collapsedAnchor,
      desigAnchor,
      detailOnly,
      codeSpanOnly,
      stemBodyA,
      stemBodyB,
      ...filler,
    );

    assertExactPrunedTopK(wiki, [
      "甲乙丙丁戊己",
      "关于甲乙丙丁戊己模块",
      "e-commerce",
      "e-commerce checkout",
      "AX-12",
      "关于日常甲乙丙丁逻辑",
    ]);
  });

  it("preserves exact Top-K when page continuations and CJK fallbacks interact", () => {
    const p1 = scene("p-1", "跨境结算总表", "跨境支付结算明细如下，本页包含首批记录");
    p1.frontmatter.aliases = ["跨境结算"];
    const p2 = scene("p-2", "附表说明", "## 跨境结算（续表）：后续清分明细与汇总说明。");
    const p3 = scene("p-3", "归档尾页", "## 跨境结算（续页）：最终复核结论。");
    const peers = Array.from({ length: 30 }, (_, i) =>
      scene(`peer-${i}`, `普通台账 ${i}`, "常规支付与结算核对说明。"),
    );
    const wiki = corpus(p1, p2, p3, ...peers);
    const stripMissing = (items: ReturnType<typeof discoverScenes>) =>
      items.map(({ missingContinuationSceneIds: _, ...rest }) => rest);
    for (const query of ["跨境支付结算", "关于跨境结算模块"]) {
      const exhaustive = discoverScenes(wiki, { query });
      for (const limit of [1, 2, 3, 5, 8]) {
        const pruned = discoverScenes(wiki, { query, limit });
        expect(stripMissing(pruned), `query=${query} limit=${limit}`).toEqual(
          stripMissing(exhaustive.slice(0, limit)),
        );
      }
    }
    const lim1 = discoverScenes(wiki, { query: "跨境支付结算", limit: 1 });
    expect(lim1[0]?.missingContinuationSceneIds).toEqual(["library/p-2", "library/p-3"]);
  });

  it("actually prunes lazy entry materialization on CJK queries with finite ceilings", () => {
    const targets = [
      scene("t-1", "跨境支付清算协议", "核心跨境支付清算规则。"),
      scene("t-2", "跨境支付清算对账", "核心跨境支付清算对账流程。"),
    ];
    const noise = Array.from({ length: 200 }, (_, i) =>
      scene(`bg-${i}`, `普通场景 ${i}`, "日常交易流水涉及支付通道、常规清算窗口以及跨境批次日志。"),
    );
    const wiki = corpus(...targets, ...noise);

    const entryDescriptor = Object.getOwnPropertyDescriptor(SceneSearchRow.prototype, "entry")!;
    const entrySpy = vi.fn(entryDescriptor.get!);
    Object.defineProperty(SceneSearchRow.prototype, "entry", {
      ...entryDescriptor,
      get: entrySpy,
    });
    try {
      const pruned = discoverScenes(wiki, { query: "跨境支付清算", limit: 5 });
      const evaluatedCount = entrySpy.mock.calls.length;
      const exhaustive = discoverScenes(wiki, { query: "跨境支付清算" });
      expect(pruned).toEqual(exhaustive.slice(0, 5));
      expect(pruned.slice(0, 2).map((item) => item.sceneId)).toEqual(["t-1", "t-2"]);
      // Out of 202 matching scenes, exact finite upper-bound pruning should skip almost all body-only scenes.
      expect(evaluatedCount).toBeLessThan(15);
    } finally {
      Object.defineProperty(SceneSearchRow.prototype, "entry", entryDescriptor);
    }
  });
});
