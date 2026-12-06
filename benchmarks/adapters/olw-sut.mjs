import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import {
  discoverDomains,
  discoverScenes,
  getRelations,
  loadWiki,
  openWikiQueryHandle,
} from "../../packages/core/dist/index.js";
import { runAgentLoop } from "./lib/openai-chat.mjs";

async function readStdin() {
  let data = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    data += chunk;
  }
  return data;
}

function resolveContainedRepoFile(reposRoot, repoFile) {
  const clean = String(repoFile ?? "").replaceAll("\\", "/").replace(/^\/+/, "");
  const resolved = path.resolve(reposRoot, clean);
  const rel = path.relative(reposRoot, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes sandbox repos root: ${repoFile}`);
  }
  return resolved;
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "discover_catalog",
      description:
        "Discover domains and scenes in the OLW knowledge base. Call with empty query to see the full catalog or short 1-3 word keywords.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_scene",
      description:
        "Read one or more scenes by canonical `<domainId>/<sceneId>` ID, returning structured frontmatter, anchors, dependencies, and body markdown.",
      parameters: {
        type: "object",
        properties: {
          sceneIds: { type: "array", items: { type: "string" } },
        },
        required: ["sceneIds"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_relations",
      description:
        "Traverse upstream dependencies or downstream dependents for a `<domainId>/<sceneId>` scene up to depth 4.",
      parameters: {
        type: "object",
        properties: {
          sceneId: { type: "string" },
          direction: { type: "string", enum: ["both", "deps", "dependents"] },
          depth: { type: "integer", minimum: 1, maximum: 4 },
        },
        required: ["sceneId"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_wiki_sql",
      description:
        "Execute a read-only SELECT or WITH RECURSIVE SQL query against OLW's derived SQLite tables: scenes, pages, pages_fts, table_rows, assets, relations.",
      parameters: {
        type: "object",
        properties: {
          sql: { type: "string" },
        },
        required: ["sql"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_repo_file",
      description:
        "Read a live source file inside the linked sandbox repositories using `<repoName>/<posixPath>` (e.g. `shared-contracts/src/errors/codes.ts`).",
      parameters: {
        type: "object",
        properties: {
          repoFile: { type: "string" },
        },
        required: ["repoFile"],
      },
    },
  },
];

const SYSTEM_PROMPT = [
  "You are a software engineering agent equipped with an Open LiveX Wiki (OLW) knowledge base plus targeted live repo file verification.",
  "Protocol:",
  "1. Start with `discover_catalog` (or `query_wiki_sql` / `get_relations`) to pinpoint exact scenes and dependencies in 1-2 hops.",
  "2. Batch `read_scene` calls for only the 1-3 relevant scenes; use `get_relations(direction='dependents', depth=3)` for blast-radius questions.",
  "3. Only call `read_repo_file` on exact anchored paths when live source verification (e.g. counting exact keys) is required.",
  "4. NEVER adopt items listed under `## 4. Pending Confirmations` as confirmed policies; if a requested policy is unverified/pending or a subsystem does not exist, abstain honestly with `null` values and `decision: \"escalate_to_agent\"`.",
  "5. Return ONLY a single valid JSON object matching the exact keys requested in the user prompt (no markdown fences).",
].join("\n");

async function main() {
  const req = JSON.parse(await readStdin());
  const wikiDir = req.wikiDir;
  if (!wikiDir) {
    throw new Error("olw-sut requires wikiDir in request payload.");
  }
  const reposRoot = path.resolve(wikiDir, "..", "repos");
  const wiki = await loadWiki(wikiDir, { strict: false });
  const sqlHandle = openWikiQueryHandle(wiki, { inMemory: true });

  try {
    const out = await runAgentLoop({
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: req.task.prompt ?? req.task.title ?? req.task.id,
      tools: TOOLS,
      model: req.model,
      maxTurns: 8,
      executeTool: async (name, args) => {
        if (name === "discover_catalog") {
          const domains = discoverDomains(wiki, { query: args.query });
          const scenes = discoverScenes(wiki, { query: args.query });
          return {
            domains: domains.map((d) => `${d.domainId}: ${d.title}`),
            scenes: scenes.map((s) => `${s.id} (${s.kind}) — ${s.summary}`),
          };
        }
        if (name === "read_scene") {
          const ids = Array.isArray(args.sceneIds) ? args.sceneIds : [];
          return ids
            .map((id) => {
              const s = wiki.scenes.get(id);
              if (!s) return `[${id}] Scene not found`;
              const anchors = (s.frontmatter.anchors ?? [])
                .map((a) => `${a.repo?.split("/").pop() ?? a.source ?? ""}/${a.file}${a.symbol ? `#${a.symbol}` : ""}`)
                .join(", ");
              const deps = s.frontmatter.dependsOn.join(", ") || "none";
              const pending = s.pendingItems.length > 0 ? `\nPending (UNVERIFIED): ${s.pendingItems.join(" | ")}` : "";
              return `=== ${s.id} (${s.kind}) ===\nDependsOn: ${deps}\nAnchors: ${anchors}${pending}\n\n${s.content.trim()}`;
            })
            .join("\n\n");
        }
        if (name === "get_relations") {
          const rel = getRelations(wiki, String(args.sceneId ?? ""), {
            direction: args.direction ?? "both",
            depth: args.depth ?? 3,
          });
          return {
            target: rel.target,
            dependencies: rel.dependencies.map((d) => d.id),
            dependents: rel.dependents.map((d) => d.id),
          };
        }
        if (name === "query_wiki_sql") {
          return sqlHandle.query(String(args.sql ?? ""), []);
        }
        if (name === "read_repo_file") {
          const target = resolveContainedRepoFile(reposRoot, args.repoFile);
          return await fs.readFile(target, "utf8");
        }
        throw new Error(`Unknown tool: ${name}`);
      },
    });
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } finally {
    sqlHandle.close();
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
