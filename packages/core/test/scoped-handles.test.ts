import { expect, it } from "vitest";
import {
  allocateSceneAnchorHandles,
  evaluateRouteCoverage,
  indexAnchorHandles,
  verifyEvidenceCitations,
} from "../src/browser.js";
import { corpus, scene } from "./discovery-fixture.js";
import type { Anchor } from "../src/types.js";

it("allocates scene-local labels without consuming reserved or duplicated explicit labels", () => {
  const anchors: Anchor[] = [undefined, "FIG-1", "FIG-1", undefined].map((handle) => ({
    kind: "figure",
    file: "image.png",
    handle,
  }));
  expect(allocateSceneAnchorHandles(anchors)).toEqual(["FIG-2", "FIG-1", "FIG-3", "FIG-4"]);
});

it("round-trips colliding handles across retrieval orders, limit and citation constraints", () => {
  const docs = ["mill-inspection", "bridge-survey"].map((id, i) => {
    const doc = scene(id, id.replace("-", " "), "", "city");
    doc.frontmatter.anchors = [
      {
        kind: "figure",
        file: `${id}.pdf`,
        handle: "FIG-1",
        caption: `Measured clearance ${i + 7} m`,
        pageRange: [i + 1, i + 1],
      },
    ];
    return doc;
  });
  for (const order of [docs, docs.toReversed()]) {
    const wiki = corpus(...order);
    const index = indexAnchorHandles(wiki);
    expect(index.owners.has("FIG-1")).toBe(false);
    expect(index.entriesByHandle.get("FIG-1")?.map((e) => e.sceneId)).toEqual(
      docs.map((d) => d.id).sort(),
    );
    for (const doc of docs) {
      const other = docs.find((s) => s !== doc)!;
      const h = `${doc.id}#FIG-1`,
        quote = doc.frontmatter.anchors![0]!.caption!;
      for (const topK of [1, 2]) {
        const route = evaluateRouteCoverage(wiki, { query: doc.frontmatter.title, topK });
        expect(route.evidenceHandles.find((e) => e.sceneId === doc.id)?.handle).toBe(h);
        for (const handle of [h, "FIG-1"]) {
          const result = verifyEvidenceCitations(wiki, [{ sceneId: doc.id, handle, quote }], {
            allowedSceneIds: [h],
            requiredSceneGroups: [[h]],
            evidenceHandles: route.evidenceHandles,
          });
          expect(result.valid).toBe(true);
        }
      }
      for (const ref of [h, `[${h}]`])
        expect(verifyEvidenceCitations(wiki, [{ ref, quote }]).valid).toBe(true);
      for (const ref of [
        doc.frontmatter.anchors![0]!.file,
        `city:${doc.frontmatter.anchors![0]!.pageRange![0]}`,
      ])
        expect(verifyEvidenceCitations(wiki, [{ ref, handle: "FIG-1", quote }]).valid).toBe(true);
      expect(
        verifyEvidenceCitations(wiki, [{ handle: "FIG-1", quote }]).results[0]?.issues,
      ).toEqual(["ambiguous_reference"]);
      expect(
        verifyEvidenceCitations(wiki, [{ sceneId: other.id, handle: h, quote }]).results[0]?.issues,
      ).toEqual(["conflicting_reference"]);
    }
  }
});

it("recognizes page ranges and multilingual locators without treating URL ports as pages", () => {
  const doc = scene("register", "Register");
  doc.frontmatter.anchors = [2, 4].map((page) => ({
    kind: "figure",
    file: "register.pdf",
    pageRange: [page, page],
    mediaPath: `assets/page-${page}.png`,
    scopeNote: "scanned_page_without_text_layer",
  }));
  for (const locator of ["pages 3–5", "pages 3 to 5", "pages 3-5", "p.4", "第 4 页", "library:4"]) {
    const route = evaluateRouteCoverage(corpus(doc), { query: `Register ${locator}` });
    expect(route.requiresLivePixelInspection).toBe(true);
    expect(route.evidenceHandles.filter((h) => h.mediaPath).map((h) => h.mediaPath)).toEqual([
      "assets/page-4.png",
    ]);
  }
  expect(
    evaluateRouteCoverage(corpus(doc), { query: "Register https://example.org:4/log" })
      .requiresLivePixelInspection,
  ).toBeFalsy();
});
