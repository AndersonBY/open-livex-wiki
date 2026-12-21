import { settlementFixture } from "./settlement-fixture.js";
import fs from "node:fs/promises";

import path from "node:path";
import { expect, it } from "vitest";
import { analyzeDiffImpact, validateWiki } from "../src/index.js";
import { createSymbolInspector } from "../src/validator/code-symbols.js";

it.each([
  ["main.ts", "export function run(){}", "run", "defined"],
  ["main.ts", "export {run} from './other'", "run", "reexported"],
  ["main.ts", "export {run as start} from './other'", "start", "reexported"],
  ["main.ts", "import {run} from './other'; export {run}", "run", "reexported"],
  ["main.ts", "import {run} from './other';run()", "run", "referenced_only"],
  ["main.ts", "import {run} from './other'; const x={run}", "run", "referenced_only"],
  ["main.ts", "export * from './other'", "run", "unverified"],
  ["main.ts", "// run\n console.log('run')", "run", "missing"],
  ["main.ts", "class A { start(){this.run()} } class B {run(){}}", "A.run", "missing"],
  ["main.ts", "class A { static run(){} }", "A#run", "defined"],
  ["main.ts", "export const flags={run:true} as const", "flags.run", "defined"],
  ["main.ts", "export interface A {run():void}", "A.run", "defined"],
  ["main.tsx", "export const App=()=> <div/>", "App", "defined"],
  ["main.cjs", "module.exports.run=function(){}", "run", "reexported"],
  ["main.js", "export function run(", "run", "unverified"],
  ["main.js", "function f(run){ obj.run() }", "run", "missing"],
  ["main.ts", "enum Flags { RUN }", "Flags.RUN", "defined"],
  ["main.ts", "namespace Api {}", "Api", "defined"],
  ["main.js", "export default { run() {} }", "run", "reexported"],
  ["main.cjs", "module.exports = function run(){}", "run", "defined"],
  ["main.cjs", "module.exports = require('./api')", "run", "unverified"],
  ["main.cjs", "const {run}=require('./api'); run()", "run", "referenced_only"],
  ["main.ts", "const run = 3; export = {run}", "run", "defined"],
  ["main.js", "A.prototype.run = () => 0", "A.prototype.run", "defined"],
  ["main.go", "func run() {}", "run", "lexical"],
] as const)("inspects %s %s (%s)", async (file, content, name, status) => {
  expect((await createSymbolInspector()(file, content, name)).status).toBe(status);
});

it("uses the requested Git snapshot even when the worktree still exports a migrated function", async () => {
  const { wiki, repo, sceneId, base, file, commit } = await settlementFixture();
  const code = await fs.readFile(file, "utf8");
  const header = code.slice(0, code.indexOf("export function"));
  await fs.writeFile(path.join(repo, "src/settlement/processor.ts"), code);
  await fs.writeFile(
    file,
    `${header}import {captureSettlement} from './processor';export function execute(n:number){return captureSettlement(n)}`,
  );
  const moved = commit();
  const broken = async (targetRef: string) =>
    (await analyzeDiffImpact(wiki, { targetRef })).brokenAnchors.filter(
      (b) => b.sceneId === sceneId,
    );
  const issues = async () =>
    (await validateWiki(wiki, { checkAnchors: true, strict: true })).issues.filter(
      (i) => i.entityId === sceneId && i.field === "anchors",
    );
  expect(await issues()).toMatchObject([{ code: "ANCHOR_REFERENCE_ONLY", severity: "error" }]);
  await fs.writeFile(file, `${header}export {captureSettlement} from './processor'`);
  expect(await issues()).toEqual([]);
  expect(await broken(moved)).toMatchObject([{ reason: "symbol_reference_only" }]);
  expect(await broken(base)).toEqual([]);
  await fs.writeFile(file, `${header}export * from './processor'`);
  expect(await issues()).toMatchObject([{ code: "ANCHOR_SYMBOL_UNVERIFIED", severity: "warning" }]);
  expect(await broken(commit())).toMatchObject([{ reason: "symbol_unverified" }]);
});
