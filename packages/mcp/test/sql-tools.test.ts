import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openWikiQueryHandle, loadWiki, rowsHeader } from "@open-livex-wiki/core";
import { expect, it } from "vitest";
import { scene } from "../../core/test/discovery-fixture.js";
import {
  makeValidSceneMarkdown,
  makeValidDomainMarkdown,
} from "../../core/test/upgrade-fixture.js";
import { createWikiMcpServer } from "../src/index.js";
import { extractText } from "./response-text.js";

function checkSchema(value: unknown) {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    expect(key).not.toBe("prefixItems");
    if (key === "items") expect(Array.isArray(child)).toBe(false);
    checkSchema(child);
  }
}
function firstRow(message: string) {
  return JSON.parse(
    message.split("<untrusted_wiki_content>\n")[1]!.split("\n</untrusted_wiki_content>")[0]!,
  ).rows[0];
}

it("verifies SQL table rows against their own physical page over MCP", async () => {
  const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-mcp-sql-"));
  const server = createWikiMcpServer({ wikiDir });
  const client = new Client({ name: "sql-client", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  const tables = [
    [
      "n14",
      "N14.csv",
      "year,region,metric,status,value,note",
      "2025,Northbay,Visits,actual,480,original",
    ],
    ["r82", "R82.tsv", "region\tvisits", "Southbay\t180"],
  ] as const;
  try {
    const domain = path.join(wikiDir, "domains", "docs");
    await fs.mkdir(domain, { recursive: true });
    await fs.writeFile(path.join(wikiDir, "wiki.config.yaml"), "name: docs\n");
    await fs.writeFile(path.join(domain, "index.md"), makeValidDomainMarkdown("docs", "Docs"));
    for (const [id, file, header, line] of tables) {
      const dir = path.join(domain, id);
      await fs.mkdir(dir);
      await fs.writeFile(
        path.join(dir, "index.md"),
        makeValidSceneMarkdown({
          ...scene(id, file).frontmatter,
          sources: [{ source: "docs", path: file }],
        }),
      );
      await fs.writeFile(path.join(dir, "rows.md"), `${rowsHeader}${header}\r\n${line}\r\n`);
    }
    await Promise.all([server.connect(remote), client.connect(local)]);
    for (const [id, file, , line] of tables) {
      const query = await client.callTool({
        name: "query_wiki_sql",
        arguments: {
          sql: "SELECT page_id, scene_id, raw_line FROM table_rows JOIN pages USING (scene_id) WHERE table_rows.source_file = ?",
          params: [file],
        },
      });
      expect(query.isError).not.toBe(true);
      const {
        page_id: ref,
        scene_id: sceneId,
        raw_line: quote,
      }: { page_id: string; scene_id: string; raw_line: string } = firstRow(extractText(query));
      expect([ref, sceneId, quote]).toEqual([`docs/${id}#p1`, `docs/${id}`, line]);
      const checked = await client.callTool({
        name: "verify_citations",
        arguments: {
          citations: [
            { ref, quote },
            { sceneId, page: 1, quote },
            { ref: `${sceneId}#p2`, quote },
            { sceneId, page: 2, quote },
            { ref, quote: id === "r82" ? tables[0][3] : tables[1][3] },
            { ref, quote: quote.replace("80", "81") },
          ],
        },
      });
      const pass = {
        valid: true,
        pageVerified: true,
        exactMatch: true,
        matchedLocation: { kind: "row", rowNumber: 1 },
      };
      const fail = { valid: false, pageVerified: false, issues: ["page_unverified"] };
      expect(JSON.parse(extractText(checked))).toMatchObject({
        verifiedCount: 2,
        results: [pass, pass, fail, fail, fail, fail],
      });
    }
  } finally {
    await client.close();
    await server.close();
    await fs.rm(wikiDir, { recursive: true, force: true });
  }
});

it("serves a warm guarded handle, invalidates on edits or demand, and lists only tuple-free tools", async () => {
  const wikiDir = await fs.mkdtemp(path.join(os.tmpdir(), "olw-mcp-sql-"));
  await fs.cp("templates/wiki-starter", wikiDir, { recursive: true });
  const server = createWikiMcpServer({ wikiDir }),
    client = new Client({ name: "sql-client", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(remote), client.connect(local)]);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(14);
    for (const tool of tools) checkSchema(tool.inputSchema);
    const query = (sql: string) => client.callTool({ name: "query_wiki_sql", arguments: { sql } });
    const built = () => query("select value from meta where key='built_at'").then(extractText);
    const first = await built();
    expect(first).toContain('"storageMode":"disk"');
    const stamp = (message: string) => firstRow(message).value;
    const row = firstRow(
      extractText(
        await query(
          "SELECT page_id, scene_id, page_no, raw_text FROM pages WHERE scene_id = 'core-business/getting-started'",
        ),
      ),
    );
    const quote = row.raw_text
      .split("\n")
      .find((line: string) => line.startsWith("Template business scene"));
    expect(quote).toBeTruthy();
    const checked = await client.callTool({
      name: "verify_citations",
      arguments: {
        citations: [
          { ref: row.page_id, quote },
          { sceneId: row.scene_id, page: row.page_no, quote },
          { sceneId: row.scene_id, page: row.page_no + 1, quote },
        ],
      },
    });
    expect(JSON.parse(extractText(checked))).toMatchObject({
      verifiedCount: 2,
      results: [
        { valid: true, pageVerified: true },
        { valid: true, pageVerified: true },
        { valid: false, issues: ["page_unverified"] },
      ],
    });
    expect(stamp(await built())).toBe(stamp(first));
    expect(server.getCacheStats().loadCount).toBe(1);
    const escaped = extractText(await query("select '</untrusted_wiki_content>' AS cell"));
    expect(escaped).toContain("&lt;/untrusted_wiki_content&gt;");
    const error = await query("WITH one AS (SELECT 1) DELETE FROM pages");
    expect(error.isError).toBe(true);
    expect(extractText(error)).toContain("READ_ONLY_VIOLATION");
    const sceneFile = path.join(wikiDir, "domains/core-business/getting-started/index.md");
    await fs.appendFile(sceneFile, "\nSQL refresh sentinel\n");
    expect(
      extractText(
        await query(
          "select count(*) AS hits from scenes where body_markdown like '%SQL refresh sentinel%'",
        ),
      ),
    ).toContain('"hits":1');
    const changed = stamp(await built());
    expect(changed).not.toBe(stamp(first));
    server.invalidateCache();
    expect(stamp(await built())).not.toBe(changed);
    if (process.platform === "win32" || process.getuid?.() !== 0) {
      server.invalidateCache();
      const cacheDir = path.join(wikiDir, ".olw");
      const reader = openWikiQueryHandle(await loadWiki(wikiDir));
      try {
        if (process.platform !== "win32") await fs.chmod(cacheDir, 0o555);
        const memory = await built();
        expect(memory).toContain('"storageMode":"memory"');
        expect(stamp(await built())).toBe(stamp(memory));
      } finally {
        reader.close();
        if (process.platform !== "win32") await fs.chmod(cacheDir, 0o755);
      }
    }
  } finally {
    await client.close();
    await server.close();
    await fs.rm(wikiDir, { recursive: true, force: true });
  }
});
