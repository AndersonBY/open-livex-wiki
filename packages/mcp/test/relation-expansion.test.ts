import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { createWikiMcpServer } from "../src/index.js";

it("expands discovery and coverage over the MCP transport with bounded depth and seed count", async () => {
  const wikiDir = fileURLToPath(new URL("../../../examples/demo-wiki/", import.meta.url));
  const server = createWikiMcpServer({ wikiDir }),
    client = new Client({ name: "relation-test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(left), server.connect(right)]);
  try {
    for (const name of ["discover_scenes", "evaluate_route_coverage"]) {
      const query = { domainId: "demo-growth", query: "QRA-2025" };
      const plain = await client.callTool({ name, arguments: query });
      const expanded = await client.callTool({
        name,
        arguments: { ...query, expandRelations: true, relationDepth: 1, relationSeedTopK: 1 },
      });
      expect(expanded.isError).toBeFalsy();
      const count = name === "discover_scenes" ? "Scenes matched: " : "matchedScenes=";
      expect(JSON.stringify(plain.content)).toContain(`${count}1`);
      expect(JSON.stringify(expanded.content)).toContain(`${count}2`);
      expect(JSON.stringify(expanded.content)).toContain("demo-growth/daily-check-in");
      for (const invalid of [{ relationDepth: 5 }, { relationSeedTopK: 6 }]) {
        expect((await client.callTool({ name, arguments: { ...query, ...invalid } })).isError).toBe(
          true,
        );
      }
    }
  } finally {
    await client.close();
    await server.close();
  }
});
