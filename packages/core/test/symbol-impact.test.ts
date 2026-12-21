import fs from "node:fs/promises";
import { expect, it } from "vitest";
import { analyzeDiffImpact, scenesByReviewPriority } from "../src/index.js";
import { compareSymbol } from "../src/symbol-impact.js";
import { createSymbolInspector } from "../src/validator/code-symbols.js";
import { settlementFixture } from "./settlement-fixture.js";

it.each([
  [
    "function f(){return 1} export {f as run}",
    "function f(){return 2} export {f as run}",
    "entry_changed",
  ],
  ["const run=1; export {run}", "const run=1", "declaration_changed"],
  ["const f=1; module.exports={run:f}", "const f=2; module.exports={run:f}", "entry_changed"],
  ["export default {run:1}", "export default {run:1,...other}", "unverified"],
  ["export namespace run {}", "namespace run {}", "declaration_changed"],
  ["let run;run=1", "let run;run=2", "declaration_changed"],
  ["const run=(()=>1) as A", "const run=(()=>1) as B", "declaration_changed"],
  [
    "function run(n:number):number;function run(n:number){return n}",
    "function run(n:number):number;function run(n:number){return n+1}",
    "declaration_changed",
  ],
  [
    "import {run} from './a'; export {run}",
    "export {run}; import {run} from './b'",
    "entry_changed",
  ],
  ["export function run(){return 1}", "export function run(){return 2}", "implementation_changed"],
  ["export function run(){}", "export function run(n:number){}", "signature_changed"],
  ["export const run=(n:number)=>n", "export const run=(n:number)=>n+1", "implementation_changed"],
  ["export const run=500", "export const run=750", "initializer_changed"],
  ["export function run(){}", "export {run} from './m'", "entry_changed"],
  ["export {run} from './a'", "export {run} from './b'", "entry_changed"],
  ["export {run,x} from './a'", "export {run,y} from './a'", "unchanged"],
  ["export const run=1", "const run=1", "declaration_changed"],
  ["export function run(){}", "import {run} from './m';run()", "reference_only"],
  ["export function run(){}", "export * from './m'", "unverified"],
  ["export function run(){}", "", "removed"],
  ["", "export function run(){}", "added"],
] as const)("classifies %s → %s", async (a, b, change) => {
  const inspect = createSymbolInspector();
  const snapshot = async (source: string) => ({
    source,
    evidence: await inspect("a.ts", source, "run"),
  });
  expect(compareSymbol("app", "a.ts", "run", await snapshot(a), await snapshot(b)).change).toBe(
    change,
  );
});

it("compares only changed anchored files, keeps file and dependent impact, and respects targetRef", async () => {
  const { wiki, file, sceneId, scene, commit } = await settlementFixture();
  const source = await fs.readFile(file, "utf8");
  scene.frontmatter.repositories[0]!.paths = ["elsewhere"];
  await fs.writeFile(file, `// unrelated\n${source}`);
  const other = commit();
  await fs.writeFile(file, source.replace("500", "750"));
  const next = commit();
  await fs.writeFile(
    file,
    source.replace("captureCents: number", "captureCents: number, flag?: boolean"),
  );
  const before = await analyzeDiffImpact(wiki, { targetRef: other });
  const onlyFile = before.impactedScenes.find((row) => row.sceneId === sceneId)!;
  expect(onlyFile.reviewPriority).toBe("file");
  expect(onlyFile.symbolImpacts.map((i) => i.change)).toEqual(["unchanged", "unchanged"]);
  expect(onlyFile.symbolImpacts[1]).toMatchObject({ baselineLine: 8, targetLine: 9 });
  const after = await analyzeDiffImpact(wiki, { targetRef: next });
  const hit = after.impactedScenes.find((row) => row.sceneId === sceneId)!;
  expect(hit.reviewPriority).toBe("symbol");
  expect(hit.symbolImpacts).toMatchObject([
    {
      symbol: "SETTLEMENT_CAPTURE_CONFIG",
      change: "initializer_changed",
      baselineLine: 1,
      targetLine: 1,
    },
    { symbol: "captureSettlement", change: "unchanged" },
  ]);
  expect(hit.directDependents).toContain("payments-core/refund-processing");
  expect(scenesByReviewPriority(after)[0]?.reviewPriority).toBe("verify");
});

it("uses the baseline owning the path and deduplicates matching symbols", async () => {
  const { wiki, file, sceneId, scene, commit } = await settlementFixture();
  const first = scene.frontmatter.repositories[0]!;
  first.paths = ["src/unrelated"];
  const code = await fs.readFile(file, "utf8");
  await fs.writeFile(file, code.replace("500", "550"));
  const chosen = commit();
  scene.frontmatter.repositories.push({ ...first, commitId: chosen, paths: ["src/settlement"] });
  scene.frontmatter.anchors!.push({ ...scene.frontmatter.anchors![0]! });
  await fs.writeFile(file, code);
  commit();
  const result = await analyzeDiffImpact(wiki);
  const hit = result.impactedScenes.find((s) => s.sceneId === sceneId)!;
  expect(hit.symbolImpacts).toHaveLength(2);
  expect(hit.symbolImpacts[0]).toMatchObject({
    baselineCommitId: chosen,
    change: "initializer_changed",
  });
  await fs.rename(file, file + ".moved");
  commit();
  const moved = (await analyzeDiffImpact(wiki)).impactedScenes.find((s) => s.sceneId === sceneId)!;
  expect(moved.symbolImpacts.map((i) => i.change)).toEqual(["removed", "removed"]);
  expect(moved.reviewPriority).toBe("verify");
});
