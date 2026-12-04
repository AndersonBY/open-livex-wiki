import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, onTestFinished } from "vitest";
import { cachedMediaWiki } from "../../core/test/cached-media-fixture.js";
import { corpus, scene } from "../../core/test/discovery-fixture.js";
import { createWikiMcpServer, type WikiMcpServerOptions } from "../src/index.js";
import { extractText } from "./response-text.js";

async function connect(options: WikiMcpServerOptions) {
  const server = createWikiMcpServer(options);
  const client = new Client({ name: "coverage-client", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(left), server.connect(right)]);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

it("publishes tuple-free input schemas for every listed tool", async () => {
  const client = await connect({ wikiDir: ".", wiki: corpus() });
  function inspect(node: unknown, location: string) {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "items") expect(Array.isArray(value), location + ".items").toBe(false);
      inspect(value, location + "." + key);
    }
  }
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(["evaluate_route_coverage", "query_table_rows", "read_scene"]),
  );
  for (const tool of tools) inspect(tool, tool.name);
});

it("checks range quantifiers and batch limits over the transport", async () => {
  const { root, sceneId } = await cachedMediaWiki();
  const client = await connect({ wikiDir: root });
  const call = (requests: unknown[]) =>
    client.callTool({ name: "evaluate_route_coverage", arguments: { requests } });
  const item = { sceneId, modalities: ["figure"], pages: [{ start: 1, end: 3 }] };
  expect(extractText(await call([{ ...item, everyPage: true }]))).toContain("missing=[figure]");
  expect(extractText(await call(Array(25).fill({ ...item, everyPage: false })))).toContain(
    "satisfied=[figure] missing=[]",
  );
  for (const requests of [
    Array(101).fill(item),
    [{ ...item, pages: [{ start: 5, end: 1 }] }],
    [{ ...item, pages: [[1, 3]] }],
  ])
    expect((await call(requests)).isError).toBe(true);
});

it("accepts both inclusive row range forms in both table readers", async () => {
  const { root, directory, sceneId } = await cachedMediaWiki();
  await fs.writeFile(
    path.join(directory, "rows.md"),
    "# Verbatim Source Rows\n<!-- olw-generated-rows: v1 -->\n\nname,qty\nalpha,1\nbeta,2\ngamma,3",
  );
  const client = await connect({ wikiDir: root });
  for (const name of ["query_table_rows", "read_scene"]) {
    const call = (rowRange: unknown) => client.callTool({ name, arguments: { sceneId, rowRange } });
    for (const range of [[1, 2], { start: 1, end: 2 }]) {
      const result = extractText(await call(range));
      expect(result).toContain("[row #1] alpha,1");
      expect(result).toContain("[row #2] beta,2");
      expect(result).not.toContain("gamma,3");
    }
    for (const range of [[2, 1], [1, 2, 3], { start: 2, end: 1 }])
      expect((await call(range)).isError).toBe(true);
  }
});

it.each(["domains/library/survey/plot.PNG", "shared/plot.png"])(
  "refreshes cached coverage when %s is overwritten, restored or deleted",
  async (mediaPath) => {
    const { root, file, png } = await cachedMediaWiki(true, mediaPath);
    const client = await connect({ wikiDir: root });
    const check = async () =>
      extractText(
        await client.callTool({
          name: "evaluate_route_coverage",
          arguments: { query: "Find the figure in Survey.pdf" },
        }),
      );
    expect(await check()).toContain("Decision: fast_path");
    await fs.writeFile(file, "overwritten");
    expect(await check()).toContain("satisfied=[] missing=[figure]");
    await fs.writeFile(file, png);
    expect(await check()).toContain("Decision: fast_path");
    await fs.unlink(file);
    expect(await check()).toContain("satisfied=[] missing=[figure]");
  },
);

it("exposes structured coverage and validation errors over the MCP transport", async () => {
  const docs = ["east", "west"].map((side) => {
    const doc = scene(side, "Station");
    doc.frontmatter.sources = [{ source: side, path: side + "/Station.pdf" }];
    return doc;
  });
  const client = await connect({ wikiDir: ".", wiki: corpus(...docs) });
  const call = (args: Record<string, unknown>) =>
    client.callTool({ name: "evaluate_route_coverage", arguments: args });
  const result = await call({ requests: [{ source: "Station.pdf" }] });
  expect(result.isError).toBeFalsy();
  expect(extractText(result)).toContain("Resolution Mode: structured_requests");
  expect(extractText(result)).toContain(
    "Ambiguous Sources:\n  - Station.pdf: east/Station.pdf, west/Station.pdf",
  );
  expect(extractText(await call({ requests: [{ sceneId: docs[0]!.id }] }))).toContain(
    "Decision: fast_path",
  );
  const missing = await call({});
  expect(missing.isError).toBe(true);
  expect(extractText(missing)).toContain("Provide either query or a non-empty requests array.");
  for (const item of [{}, { source: "s", pages: [[5, 1]] }])
    expect((await call({ requests: [item] })).isError).toBe(true);
});
