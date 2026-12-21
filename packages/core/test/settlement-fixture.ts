import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";
import { loadWiki } from "../src/index.js";
export async function settlementFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-bindings-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const fixture = path.resolve("benchmarks/fixtures/multi-repo-sandbox");
  const repo = path.join(root, "repos/billing-ledger");
  const wikiDir = path.join(root, "wiki");
  await fs.cp(path.join(fixture, "repos/billing-ledger"), repo, { recursive: true });
  await fs.cp(path.join(fixture, "wiki"), wikiDir, { recursive: true });
  const git = (args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  git(["init", "-q"]);
  git(["config", "user.name", "OLW"]);
  git(["config", "user.email", "test@example.com"]);
  git(["remote", "add", "origin", "https://github.com/acme/billing-ledger.git"]);
  const commit = () => {
    git(["add", "."]);
    git(["commit", "-qm", "snapshot"]);
    return git(["rev-parse", "HEAD"]);
  };
  const base = commit();
  const sceneId = "payments-core/settlement-capture";
  const doc = path.join(wikiDir, "domains", sceneId, "index.md");
  await fs.writeFile(doc, (await fs.readFile(doc, "utf8")).replace("c3d4e5f", base));
  const wiki = await loadWiki(wikiDir);
  const scene = wiki.scenes.get(sceneId)!;

  const file = path.join(repo, "src/settlement/capture.ts");
  return { wiki, repo, wikiDir, sceneId, scene, base, file, commit };
}
