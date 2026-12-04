import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { corpus, scene } from "../../core/test/discovery-fixture.js";
import { createWikiMcpServer } from "../src/index.js";
import { extractText } from "./response-text.js";

it("exposes structured coverage and validation errors over the MCP transport", async () => {
  const docs = ["east", "west"].map((side) => {
    const doc = scene(side, "Station");
    doc.frontmatter.sources = [{ source: side, path: side + "/Station.pdf" }];
    return doc;
  });
  const server = createWikiMcpServer({ wikiDir: ".", wiki: corpus(...docs) });
  const client = new Client({ name: "coverage-client", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(left), server.connect(right)]);
  const call = (args: Record<string, unknown>) =>
    client.callTool({ name: "evaluate_route_coverage", arguments: args });
  try {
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
  } finally {
    await client.close();
    await server.close();
  }
});
