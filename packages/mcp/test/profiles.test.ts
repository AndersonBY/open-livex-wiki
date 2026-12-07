import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadWiki } from "@open-livex-wiki/core";
import { describe, expect, it } from "vitest";
import {
  createWikiMcpServer,
  detectWikiMcpCapabilities,
  parseMcpToolProfile,
} from "../src/index.js";
import { extractText } from "./response-text.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

async function listServerSnapshot(wikiDir: string, profile: "auto" | "core" | "full") {
  const wiki = await loadWiki(wikiDir, { strict: false });
  const capabilities = detectWikiMcpCapabilities(wiki);
  const server = createWikiMcpServer({ wikiDir, wiki, profile, capabilities });
  const client = new Client({ name: `profile-test-${profile}`, version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  try {
    const listed = await client.listTools();
    const instructions = client.getInstructions() ?? "";
    const toolChars = listed.tools.reduce(
      (sum, t) =>
        sum +
        JSON.stringify({
          name: t.name,
          description: t.description,
          parameters: t.inputSchema,
        }).length,
      0,
    );
    return {
      capabilities,
      tools: listed.tools,
      toolNames: listed.tools.map((t) => t.name).sort(),
      toolChars,
      instructions,
      instructionsChars: instructions.length,
      totalChars: toolChars + instructions.length,
    };
  } finally {
    await client.close();
  }
}

describe("Adaptive MCP tool profiles (--profile auto|core|full)", () => {
  it("validates profile parsing fail-closed", () => {
    expect(parseMcpToolProfile(undefined)).toBeUndefined();
    expect(parseMcpToolProfile("")).toBeUndefined();
    expect(parseMcpToolProfile("AUTO")).toBe("auto");
    expect(parseMcpToolProfile("core")).toBe("core");
    expect(parseMcpToolProfile("full")).toBe("full");
    expect(() => parseMcpToolProfile("minimal")).toThrow(/Invalid MCP profile/);
  });

  it("adapts pure codebase wikis (docs/wiki) to 8 codebase tools with >50% schema+instruction reduction", async () => {
    const wikiDir = path.join(repoRoot, "docs", "wiki");
    const full = await listServerSnapshot(wikiDir, "full");
    const auto = await listServerSnapshot(wikiDir, "auto");

    expect(auto.capabilities.hasRepositories).toBe(true);
    expect(auto.capabilities.hasPdfSources).toBe(false);
    expect(auto.capabilities.hasTables).toBe(false);

    expect(full.toolNames).toHaveLength(14);
    expect(auto.toolNames).toEqual([
      "analyze_diff_impact",
      "discover_domains",
      "discover_scenes",
      "evaluate_route_coverage",
      "get_relations",
      "query_wiki_sql",
      "read_scene",
      "read_scenes",
    ]);

    // Must achieve > 50% total schema + instruction char reduction vs full
    // and keep compact instructions lean so clients that replicate server instructions per tool stay small
    expect(auto.totalChars).toBeLessThan(full.totalChars * 0.5);
    expect(auto.instructionsChars).toBeLessThan(600);
    expect(auto.instructions).toContain("code anchors (repo:file#symbol)");
  });

  it("adapts analytical document/table wikis (analytical-dev) to analytical tools without git/pdf tools", async () => {
    const wikiDir = path.join(repoRoot, "benchmarks", "fixtures", "analytical-dev", "wiki");
    const auto = await listServerSnapshot(wikiDir, "auto");

    expect(auto.capabilities.hasRepositories).toBe(false);
    expect(auto.capabilities.hasPages).toBe(true);
    expect(auto.capabilities.hasTables).toBe(true);
    expect(auto.capabilities.hasPdfSources).toBe(false);

    expect(auto.toolNames).toEqual([
      "discover_domains",
      "discover_scenes",
      "evaluate_route_coverage",
      "query_table_rows",
      "query_wiki_sql",
      "read_scene",
      "read_scenes",
      "verify_citations",
    ]);
    expect(auto.instructions).toContain("NOT full pages/table_rows");
    expect(auto.instructions).toContain("query_wiki_sql");

    // In auto/core profiles, row filter params belong exclusively to query_table_rows, not read_scene
    const readSceneSchema = auto.tools.find((t) => t.name === "read_scene")?.inputSchema as {
      properties?: Record<string, unknown>;
    };
    expect(readSceneSchema.properties?.rowColumn).toBeUndefined();
    expect(readSceneSchema.properties?.rowQuery).toBeUndefined();
    expect(readSceneSchema.properties?.rowRange).toBeUndefined();

    // Verify evaluate_route_coverage escalate_to_agent note on corpus wikis
    const wiki = await loadWiki(wikiDir, { strict: false });
    const server = createWikiMcpServer({
      wikiDir,
      wiki,
      profile: "auto",
      capabilities: auto.capabilities,
    });
    const client = new Client({ name: "profile-escalation-test", version: "1.0.0" });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(st), client.connect(ct)]);
    try {
      const res = await client.callTool({
        name: "evaluate_route_coverage",
        arguments: {
          query: "unindexed inner-page token",
          targets: ["Internal Audit approved compliance override PIN"],
        },
      });
      const text = extractText(res);
      expect(text).toContain("Decision: escalate_to_agent");
      expect(text).toContain("search pages/table_rows via query_wiki_sql");

      // Blank optional detailName / chainId should be treated as omitted (strict-schema client compatibility)
      const firstSceneId = Array.from(wiki.scenes.keys())[0]!;
      const readRes = await client.callTool({
        name: "read_scene",
        arguments: {
          sceneId: firstSceneId,
          detailLevel: "frontmatter",
          chainId: " ",
          detailName: "",
        },
      });
      expect(readRes.isError).toBeFalsy();
      expect(extractText(readRes)).toContain(`Scene: ${firstSceneId}`);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("enforces core profile strictly to 8 core tools without row params on read_scene", async () => {
    const wikiDir = path.join(repoRoot, "benchmarks", "fixtures", "analytical-dev", "wiki");
    const core = await listServerSnapshot(wikiDir, "core");
    expect(core.toolNames).toEqual([
      "analyze_diff_impact",
      "discover_domains",
      "discover_scenes",
      "evaluate_route_coverage",
      "get_relations",
      "query_wiki_sql",
      "read_scene",
      "read_scenes",
    ]);
    const readSceneSchema = core.tools.find((t) => t.name === "read_scene")?.inputSchema as {
      properties?: Record<string, unknown>;
    };
    expect(readSceneSchema.properties?.rowColumn).toBeUndefined();
    expect(readSceneSchema.properties?.rowQuery).toBeUndefined();
    expect(readSceneSchema.properties?.rowRange).toBeUndefined();
  });
});
