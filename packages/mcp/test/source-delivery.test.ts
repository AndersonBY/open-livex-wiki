import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { rowsHeader, sourceHeader } from "@open-livex-wiki/core";
import { expect, it, onTestFinished } from "vitest";
import { corpus, scene } from "../../core/test/discovery-fixture.js";
import { createWikiMcpServer } from "../src/index.js";

async function clientFor(...docs: ReturnType<typeof scene>[]) {
  const server = createWikiMcpServer({ wikiDir: ".", wiki: corpus(...docs) });
  const client = new Client({ name: "reader", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  return async (name: string, args: Record<string, unknown>, error = false) => {
    const reply = await client.callTool({ name, arguments: args });
    expect(Boolean(reply.isError)).toBe(error);
    return (reply.content as { type: string; text: string }[])[0]!.text;
  };
}
function detail(name: string, raw: string) {
  return {
    name,
    title: name,
    raw,
    content: raw,
    relativePath: name + ".md",
    filePath: "",
    frontmatter: {},
  };
}
it("reads full verbatim text once, and budgets both ends for single and batched calls", async () => {
  const docs = ["first", "second"].map((id) => {
    const doc = scene(id, id);
    doc.frontmatter.sources = [{ source: "archive", path: id + ".md", sha256: "b".repeat(64) }];
    doc.details = [
      detail(
        "source",
        sourceHeader +
          "Opening " +
          id +
          "\r\n" +
          "Measurement recorded.\r\n".repeat(775) +
          "Closing " +
          id +
          "\n",
      ),
    ];
    return doc;
  });
  const call = await clientFor(...docs);
  const sceneId = docs[0]!.id,
    source = docs[0]!.details[0]!.raw.slice(sourceHeader.length);
  for (const opts of [{}, { includeDetails: true }, { detailLevel: "chains" }]) {
    const full = await call("read_scene", { sceneId, ...opts });
    expect(full).toContain(source);
    expect(full.match(/Opening first/g)).toHaveLength(1);
    expect(full).toContain("## Verbatim Source (first.md, sha256=" + "b".repeat(64) + ")");
  }
  for (const opts of [{ includeDetails: false }, { detailLevel: "frontmatter" }])
    expect(await call("read_scene", { sceneId, ...opts })).not.toContain("Opening first");
  for (const opts of [{}, { detailName: "source" }]) {
    const short = await call("read_scene", { sceneId, maxChars: 2500, ...opts });
    expect(short.length).toBeLessThanOrEqual(2500);
    for (const line of [
      "Opening first",
      "Closing first",
      "middle lines omitted",
      "</untrusted_wiki_content>",
    ])
      expect(short).toContain(line);
  }
  const batch = await call("read_scenes", { sceneIds: docs.map((d) => d.id), maxChars: 5400 });
  expect(batch.length).toBeLessThanOrEqual(5400);
  for (const doc of docs)
    for (const word of ["Opening ", "Closing "]) expect(batch).toContain(word + doc.sceneId);
  expect(batch.match(/middle lines omitted/g)).toHaveLength(2);
  expect(batch).toContain("sha256=" + "b".repeat(64));
  expect(batch).toContain("</untrusted_wiki_content>");
});
it("serves a compact catalog beyond 100 scenes and enforces the view limit", async () => {
  const docs = Array.from({ length: 501 }, (_, i) =>
    scene("record-" + String(i).padStart(3, "0"), "Record " + i),
  );
  docs[0]!.details = [detail("rows", rowsHeader + "Label,Stage\nOpen,Hold\nOther,Open\nOther,\n")];
  const call = await clientFor(...docs);
  const text = await call("discover_scenes", { view: "catalog" });
  expect(text.match(/^- library\/record-/gm)).toHaveLength(500);
  expect(text).toContain("file=none | aliases=none | figures=0 | rows=yes");
  expect(await call("discover_scenes", { limit: 101 }, true)).toContain("100");
  const sceneId = docs[0]!.id;
  for (const [tool, opts] of [
    ["query_table_rows", { query: "open", column: "stage" }],
    ["read_scene", { rowQuery: "open", rowColumn: 2 }],
  ] as const) {
    const rows = await call(tool, { sceneId, ...opts });
    expect(rows).toContain("[row #2]");
    expect(rows).not.toContain("[row #1]");
  }
  expect(await call("read_scene", { sceneId, rowColumn: "missing" })).toContain(
    'Unknown column "missing". Available columns: Label, Stage',
  );
});
