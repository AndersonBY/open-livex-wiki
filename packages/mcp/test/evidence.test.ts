import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ingestDocs } from "../../cli/src/commands/ingest-docs.js";
import { createWikiMcpServer } from "../src/index.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { registerReadTools } from "../src/read-tools.js";
import { registerInspectionTools } from "../src/inspection-tools.js";
import { corpus, scene } from "../../core/test/discovery-fixture.js";

it("exposes cross-domain reference tracing and quote verification over MCP", async () => {
  const docs = ["QA-123", "QA-123 QB-456", "QB-456"].map((text, i) =>
    scene("p-001", "Log", text, `area-${i}`),
  );
  docs[0]!.frontmatter.anchors = [{ kind: "document", file: "Log.pdf", pageRange: [1, 1] }];
  for (const [i, doc] of docs.entries()) {
    doc.frontmatter.anchors = [
      ...(doc.frontmatter.anchors ?? []),
      { kind: "figure", file: `plot-${i}.png`, caption: `Chart ${i}` },
    ];
  }
  const report = scene("report", "Report", "A general observation.", "volume");
  report.frontmatter.anchors = [
    { kind: "document", file: "report.txt", pageRange: [1, 9] },
    { kind: "figure", file: "report.txt", handle: "PLOT-2", caption: "Opening", pageRange: [2, 2] },
    { kind: "figure", file: "report.txt", handle: "PLOT-9", caption: "Closing", pageRange: [9, 9] },
  ];
  const w = corpus(...docs, report);
  const server = new McpServer({ name: "test", version: "1" });
  registerReadTools(
    server,
    async () => w,
    () => undefined,
  );
  registerInspectionTools(
    server,
    async () => w,
    () => undefined,
  );
  const client = new Client({ name: "reader", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError).toBeFalsy();
    const [item] = response.content as { type: string; text: string }[];
    return JSON.parse(item!.text);
  }
  try {
    const reversed = docs.toReversed().map((d) => d.id);
    const batch = await client.callTool({ name: "read_scenes", arguments: { sceneIds: reversed } });
    expect(batch.isError).toBeFalsy();
    const lines = (batch.content as { text: string }[]).map((c) => c.text).join("\n");
    for (const [i, doc] of docs.entries()) {
      const handle = `${doc.id}#FIG-1`;
      const read = await client.callTool({ name: "read_scene", arguments: { sceneId: doc.id } });
      const anchorLine = `[${handle}] anchor:plot-${i}.png`;
      expect((read.content as { text: string }[])[0]!.text).toContain(anchorLine);
      expect(lines).toContain(anchorLine);
      expect(
        await call("verify_citations", { citations: [{ handle, quote: `Chart ${i}` }] }),
      ).toMatchObject({ valid: true, coveredSceneIds: [doc.id] });
    }
    expect(
      await call("verify_citations", {
        citations: [{ ref: docs[0]!.id }],
        allowedSceneIds: ["area-0:1"],
        requireQuote: false,
      }),
    ).toMatchObject({ valid: true });
    expect(
      await call("verify_citations", {
        citations: [{ ref: "area-0:1 or area-1:1" }, { ref: docs[0]!.id, handle: "FIG-999" }],
        requireQuote: false,
      }),
    ).toMatchObject({
      results: [{ issues: ["ambiguous_reference"] }, { issues: ["unknown_reference"] }],
    });
    const pages = await call("verify_citations", {
      citations: [
        { ref: "volume:2", quote: "Opening" },
        { ref: "volume:9", handle: "PLOT-2", quote: "Opening" },
        { ref: "volume:2", quote: "Closing" },
        { ref: "volume:2", quote: "general observation" },
      ],
      requiredSceneGroups: [["volume:2"], ["volume:9"]],
    });
    expect(pages).toMatchObject({
      verifiedCount: 1,
      missingRequiredGroups: [["volume:9"]],
      results: [
        { issues: [], pageVerified: true },
        { issues: ["conflicting_reference"] },
        { issues: ["unverified_quote"], pageVerified: false },
        { issues: ["page_unverified"], sceneVerified: true, pageVerified: false },
      ],
    });
    const traced = await call("trace_references", {
      seedSceneIds: [docs[0]!.id],
      domainId: "area-0",
    });
    expect(traced.scenes.map((s: { id: string }) => s.id)).toEqual(docs.map((d) => d.id));
    expect(
      await call("verify_citations", {
        citations: [{ ref: "area-0:1", quote: "QA-123" }],
        allowedSceneIds: [docs[0]!.id],
        requiredSceneGroups: [["area-0:1"]],
      }),
    ).toMatchObject({ valid: true });
    expect(
      await call("verify_citations", {
        citations: [
          { ref: "Log.pdf", quote: "QA-123" },
          { ref: docs[1]!.id, quote: "missing words" },
        ],
        allowedSceneIds: ["area-0:1"],
      }),
    ).toMatchObject({
      valid: false,
      results: [
        { issues: ["filename_only_citation"] },
        { issues: ["undelivered_scene", "unverified_quote"] },
      ],
    });
  } finally {
    await client.close();
    await server.close();
  }
});

it("returns native delimited source rows through full read_scene with details", async () => {
  const wiki = await fs.mkdtemp(path.join(os.tmpdir(), "olw-mcp-rows-"));
  const server = createWikiMcpServer({ wikiDir: wiki });
  const client = new Client({ name: "reader", version: "1" });
  try {
    const docs = path.join(wiki, "inputs");
    await fs.mkdir(docs);
    await fs.writeFile(path.join(wiki, "wiki.config.yaml"), "name: test\ndomainsDir: domains\n");
    const cases = [
      ["issued", "csv", ","],
      ["revised", "tsv", "\t"],
    ] as const;
    for (const [name, ext, sep] of cases)
      await fs.writeFile(
        path.join(docs, `${name}.${ext}`),
        `district${sep}value\n"East Bank"${sep}18\n`,
      );
    await ingestDocs(docs, { wiki, domain: "records" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(left), server.connect(right)]);
    for (const [name, , sep] of cases) {
      const response = await client.callTool({
        name: "read_scene",
        arguments: { sceneId: `records/${name}`, detailLevel: "full", includeDetails: true },
      });
      expect(response.isError).toBeFalsy();
      expect((response.content as { text: string }[])[0]?.text).toContain(
        `district${sep}value\n"East Bank"${sep}18`,
      );
    }
  } finally {
    await client.close();
    await server.close();
    await fs.rm(wiki, { recursive: true, force: true });
  }
});
