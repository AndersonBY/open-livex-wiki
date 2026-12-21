import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { inspectSceneDrift, loadWiki } from "@open-livex-wiki/core";
import { expect, it, onTestFinished } from "vitest";
import { createWikiMcpServer } from "../src/index.js";
import { extractText } from "./response-text.js";

it("checks committed evidence per request, across reads, discovery and the live route gate", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "olw-drift-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const fixture = path.resolve("benchmarks/fixtures/multi-repo-sandbox");
  const repo = path.join(root, "repos/billing-ledger");
  const wikiDir = path.join(root, "wiki");
  await fs.cp(path.join(fixture, "repos/billing-ledger"), repo, { recursive: true });
  await fs.cp(path.join(fixture, "wiki"), wikiDir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "OLW");
  git("remote", "add", "origin", "https://github.com/acme/billing-ledger.git");
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "snapshot");
  };
  commit();
  const sceneId = "payments-core/settlement-capture";
  const doc = path.join(wikiDir, "domains", sceneId, "index.md");
  await fs.writeFile(
    doc,
    (await fs.readFile(doc, "utf8")).replace("c3d4e5f", git("rev-parse", "HEAD")),
  );
  const wiki = await loadWiki(wikiDir);
  expect(wiki.parseErrors).toEqual([]);
  const server = createWikiMcpServer({ wikiDir, wiki, profile: "full" });
  const client = new Client({ name: "drift", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    const text = extractText(result);
    expect(result.isError, text).not.toBe(true);
    return text;
  }
  const query = { query: "captureSettlement", limit: 1 };
  const route = () => call("evaluate_route_coverage", { query: query.query, topK: 1 });
  expect(await route()).toContain("Decision: fast_path");
  await fs.writeFile(path.join(repo, "README.md"), "unrelated");
  commit();
  const source = path.join(repo, "src/settlement/capture.ts");
  await fs.writeFile(source, (await fs.readFile(source, "utf8")).replace("500", "750"));
  expect(await call("discover_scenes", query)).toContain(
    "no committed drift in scope (worktree unchecked)",
  );
  const scene = wiki.scenes.get(sceneId)!;
  const ref = scene.frontmatter.repositories[0]!;
  const original = ref.paths;
  ref.paths = undefined;
  expect((await inspectSceneDrift(wiki, [sceneId])).get(sceneId)?.[0].changedFiles).toEqual([
    "README.md",
  ]);
  ref.paths = original;
  commit();
  for (const result of [
    await call("discover_scenes", query),
    await call("discover_scenes", { ...query, view: "catalog" }),
    await call("read_scene", { sceneId }),
    await call("read_scenes", { sceneIds: [sceneId] }),
  ]) {
    expect(result).toContain("1 changed, 0 unverified");
    expect(result).toContain("src/settlement/capture.ts");
  }
  const hit = await call("discover_scenes", query);
  expect(hit).toContain("500");
  expect(hit).toContain("0.95");
  expect(await route()).toContain("Decision: escalate_to_agent");
  ref.paths = ["src/other"];
  scene.frontmatter.repositories.push({
    ...ref,
    repo: "acme/offline",
    gitUrl: "https://github.com/acme/offline.git",
  });
  expect(await call("read_scene", { sceneId })).toContain("1 changed, 1 unverified");
  const mixed = await call("evaluate_route_coverage", {
    requests: [{ sceneId }, { sceneId: "payments-core/absent" }],
    topK: 1,
  });
  expect(mixed).toContain("Committed files changed");
  expect(mixed).toContain("absent");
  ref.commitId = "deadbee";
  expect(await call("read_scene", { sceneId })).toContain("baseline unavailable");
  expect(await route()).toContain("Unverified repository");
});
