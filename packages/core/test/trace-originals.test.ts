import { expect, it } from "vitest";
import { traceReferences } from "../src/browser.js";
import { corpus, scene } from "./discovery-fixture.js";

it("retains signed, unsigned and repeated equal-amount originals, but not circulation copies", () => {
  const code = "RX-718";
  const amounts = [
    "-2100",
    "−2100",
    "(2100)",
    "+2100",
    "2100",
    ...Array<string>(3).fill("2044"),
    ...Array<string>(5).fill("2063"),
  ];
  const records = amounts.map((amount, idx) =>
    scene(`receipt-${idx}`, "Receipt", `${code}: ${amount}`),
  );
  const copies = [1, 2, 3].map((idx) =>
    scene(`copy-${idx}`, "Copy", `${code}: Courtesy circulation only`),
  );
  const result = traceReferences(corpus(...records, ...copies), { codes: [code], limit: 20 });
  expect(result.scenes.map((hit) => hit.id).sort()).toEqual(records.map((doc) => doc.id).sort());
  const suppression = {
    suppressedSceneIds: copies.map((doc) => doc.id),
    suppressedTerminalCount: 3,
  };
  expect(result).toMatchObject(suppression);
  expect(result.steps).toMatchObject([suppression]);
});

it("restores only folios cited by the second-step certificate, before applying the result limit", () => {
  const bridge = scene("bridge", "Transfer", "RX-718; CL-319");
  const closure = scene(
    "closure",
    "Filed",
    "CL-319: separate originals at slips:004, slips:5 and slips/signed. https://example.com/slips/p-7",
  );
  const slips = [4, 5, 6, 7].map((page) =>
    scene(page === 6 ? "signed" : `p-${page}`, "Copy", "RX-718: Copy", "slips"),
  );
  slips[1] = scene("second", "Copy", "RX-718: Copy", "slips");
  slips[1].frontmatter.anchors = [{ kind: "figure", file: "file.pdf", pageRange: [5, 5] }];
  const wiki = corpus(bridge, closure, ...slips);
  for (const limit of [3, 10]) {
    const result = traceReferences(wiki, { codes: ["RX-718"], limit });
    const suppression = { suppressedSceneIds: [slips[3]!.id], suppressedTerminalCount: 1 };
    expect(result).toMatchObject(suppression);
    expect(result.steps).toMatchObject([
      { step: 1, ...suppression },
      { step: 2, retainedSceneIds: [closure.id] },
    ]);
    expect(result.scenes.map((hit) => hit.id)).toEqual(
      [
        bridge.id,
        closure.id,
        ...slips
          .slice(0, 3)
          .map((doc) => doc.id)
          .sort(),
      ].slice(0, limit),
    );
    expect(result.exhaustedBudget).toBe(limit === 3);
  }
});
