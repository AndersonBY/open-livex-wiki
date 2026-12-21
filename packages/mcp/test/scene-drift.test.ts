import { settlementFixture } from "../../core/test/settlement-fixture.js";
import fs from "node:fs/promises";

import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { inspectSceneDrift } from "@open-livex-wiki/core";
import { expect, it, onTestFinished } from "vitest";
import { createWikiMcpServer } from "../src/index.js";
import { extractText } from "./response-text.js";

it("checks committed evidence per request, across reads, discovery and the live route gate", async () => {
  const { wiki, repo, wikiDir, sceneId, commit } = await settlementFixture();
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
  const impact = await call("analyze_diff_impact", {});
  expect(impact).toContain(
    "initializer_changed: acme/billing-ledger:src/settlement/capture.ts#SETTLEMENT_CAPTURE_CONFIG",
  );
  expect(impact).toContain("review: symbol");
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
