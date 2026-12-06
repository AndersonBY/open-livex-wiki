import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { runAgentLoop } from "./lib/openai-chat.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");
const mcpPkgDir = path.join(repoRoot, "packages", "mcp");
const cliBin = path.join(repoRoot, "packages", "cli", "dist", "bin.js");

const reqFromMcp = createRequire(path.join(mcpPkgDir, "package.json"));
const { Client } = reqFromMcp("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = reqFromMcp("@modelcontextprotocol/sdk/client/stdio.js");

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

function extractMcpText(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  return blocks
    .map((block) => (block?.type === "text" ? String(block.text ?? "") : JSON.stringify(block)))
    .join("\n");
}

const READ_REPO_FILE_TOOL = {
  type: "function",
  function: {
    name: "read_repo_file",
    description:
      "Read a live source file inside the linked sandbox repositories using `<repoName>/<posixPath>` (e.g. `billing-ledger/src/holds/reserve-hold.ts`) to verify current HEAD code or inspect changed files.",
    parameters: {
      type: "object",
      properties: {
        repoFile: { type: "string" },
      },
      required: ["repoFile"],
    },
  },
};

async function dirExists(dirPath) {
  try {
    return (await fs.stat(dirPath)).isDirectory();
  } catch {
    return false;
  }
}

async function main() {
  const req = JSON.parse(await readStdin());
  const wikiDir = req.wikiDir;
  if (!wikiDir) {
    throw new Error("olw-mcp-sut requires wikiDir in request payload.");
  }
  const reposRoot = path.resolve(wikiDir, "..", "repos");
  const hasRepos = await dirExists(reposRoot);
  const mcpArgs = [cliBin, "mcp", "--wiki", wikiDir];
  const profile = process.env.OLW_MCP_PROFILE?.trim();
  if (profile) {
    mcpArgs.push("--profile", profile);
  }

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: mcpArgs,
    env: {
      ...process.env,
      OLW_WIKI_DIR: wikiDir,
      ...(hasRepos ? { OLW_REPOS_DIR: reposRoot } : {}),
    },
    stderr: "pipe",
  });

  const client = new Client(
    { name: "olw-eval-mcp-sut", version: "1.0.0" },
    { capabilities: {} },
  );

  await client.connect(transport);

  try {
    const listed = await client.listTools();
    const mcpTools = (listed.tools ?? []).map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description ?? "",
        parameters: t.inputSchema ?? { type: "object", properties: {} },
      },
    }));
    const mcpToolNames = new Set(mcpTools.map((t) => t.function.name));

    const serverInstructions =
      typeof client.getInstructions === "function" ? client.getInstructions() : "";

    const systemPrompt = [
      serverInstructions || "You are connected to the Open LiveX Wiki MCP server.",
      "",
      "Additional Evaluation Harness Rules:",
      ...(hasRepos
        ? [
            "- You also have `read_repo_file` to inspect live source files in the linked repositories (`<repoName>/<posixPath>`).",
          ]
        : [
            "- When citing verbatim quotes, verify them with `verify_citations` if available, using exact `pageId` (`<domain>/<scene>#p<page>`) and exact verbatim substrings.",
          ]),
      "- Output ONLY a single valid JSON object matching the exact keys requested in the user prompt (no markdown fences and no extra unrequested keys).",
    ].join("\n");

    const allTools = hasRepos ? [...mcpTools, READ_REPO_FILE_TOOL] : mcpTools;

    const out = await runAgentLoop({
      systemPrompt,
      userPrompt: req.task.prompt ?? req.task.title ?? req.task.id,
      tools: allTools,
      model: req.model,
      maxTurns: 10,
      executeTool: async (name, args) => {
        if (hasRepos && name === "read_repo_file") {
          const target = resolveContainedRepoFile(reposRoot, args.repoFile);
          return await fs.readFile(target, "utf8");
        }
        if (mcpToolNames.has(name)) {
          const res = await client.callTool({ name, arguments: args ?? {} });
          const text = extractMcpText(res);
          if (res?.isError) {
            throw new Error(text || `MCP tool ${name} failed`);
          }
          return text;
        }
        throw new Error(`Unknown tool: ${name}`);
      },
    });

    const sandboxRootPosix = path.resolve(wikiDir, "..").replaceAll("\\", "/");
    const sanitized = JSON.parse(
      JSON.stringify(out).replaceAll(sandboxRootPosix, "<sandbox>"),
    );
    process.stdout.write(`${JSON.stringify(sanitized)}\n`);
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
