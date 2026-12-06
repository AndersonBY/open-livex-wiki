import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { runAgentLoop } from "./lib/openai-chat.mjs";

async function readStdin() {
  let data = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    data += chunk;
  }
  return data;
}

async function walkFiles(rootDir, prefix = "") {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  const results = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkFiles(full, rel)));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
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
      name: "list_repo_files",
      description:
        "List all source files across the multi-repository workspace (optional `repo` filter such as `edge-gateway`, `billing-ledger`, or `shared-contracts`).",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_repo_text",
      description:
        "Case-insensitive substring search across all source files in the repositories, returning matching `<repo>/<file>:<line>: <text>` lines.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          repo: { type: "string" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_repo_file",
      description:
        "Read the contents of a source file using `<repoName>/<posixPath>` (e.g. `edge-gateway/src/routes/checkout-authorize.ts`).",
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
  "You are a coding agent exploring a multi-repository workspace using ONLY file listing, text search, and file reading tools (no external wiki).",
  "Protocol:",
  "1. Explore the repositories carefully using `list_repo_files`, `search_repo_text`, and `read_repo_file`.",
  "2. If a requested feature, policy, or subsystem does not exist in code, abstain honestly with `null` values and `decision: \"escalate_to_agent\"`.",
  "3. Return ONLY a single valid JSON object matching the exact keys requested in the user prompt (no markdown fences).",
].join("\n");

async function main() {
  const req = JSON.parse(await readStdin());
  const reposRoot = req.wikiDir
    ? path.resolve(req.wikiDir, "..", "repos")
    : path.resolve(process.cwd(), "benchmarks", "fixtures", "multi-repo-sandbox", "repos");

  const out = await runAgentLoop({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt: req.task.prompt ?? req.task.title ?? req.task.id,
    tools: TOOLS,
    model: req.model,
    maxTurns: 8,
    executeTool: async (name, args) => {
      if (name === "list_repo_files") {
        const base = args.repo ? resolveContainedRepoFile(reposRoot, args.repo) : reposRoot;
        const prefix = args.repo ? String(args.repo).replaceAll("\\", "/") : "";
        return await walkFiles(base, prefix);
      }
      if (name === "search_repo_text") {
        const needle = String(args.query ?? "").toLowerCase();
        if (!needle) return [];
        const base = args.repo ? resolveContainedRepoFile(reposRoot, args.repo) : reposRoot;
        const prefix = args.repo ? String(args.repo).replaceAll("\\", "/") : "";
        const files = await walkFiles(base, prefix);
        const matches = [];
        for (const rel of files) {
          const content = await fs.readFile(path.join(reposRoot, rel), "utf8");
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(needle)) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim()}`);
              if (matches.length >= 80) return matches;
            }
          }
        }
        return matches;
      }
      if (name === "read_repo_file") {
        const target = resolveContainedRepoFile(reposRoot, args.repoFile);
        return await fs.readFile(target, "utf8");
      }
      throw new Error(`Unknown tool: ${name}`);
    },
  });
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
