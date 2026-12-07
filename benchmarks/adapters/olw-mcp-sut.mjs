import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  CODE_EDIT_SYSTEM_ADDENDUM,
  CODE_EDIT_TOOLS,
  createEditSession,
  WIKI_EDIT_SYSTEM_ADDENDUM,
  WIKI_EDIT_TOOLS,
} from "./lib/code-edit-harness.mjs";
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

function extractMcpResult(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const texts = [];
  const images = [];
  for (const block of blocks) {
    if (block?.type === "text") {
      texts.push(String(block.text ?? ""));
    } else if (block?.type === "image" && typeof block.data === "string") {
      images.push({
        mimeType: String(block.mimeType ?? "image/png"),
        data: block.data,
      });
    } else {
      texts.push(JSON.stringify(block));
    }
  }
  const text = texts.join("\n");
  if (images.length > 0) {
    return { __olwMultimodal: true, text, images };
  }
  return text;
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
        offsetChars: { type: "integer" },
        maxChars: { type: "integer" },
      },
      required: ["repoFile"],
    },
  },
};

const SEARCH_REPO_TEXT_TOOL = {
  type: "function",
  function: {
    name: "search_repo_text",
    description:
      "Case-insensitive substring search inside a specific repository or across linked repositories (use ONLY after OLW discovery/relations if double-checking callers).",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        repo: { type: "string" },
      },
      required: ["query"],
    },
  },
};

async function walkRepoFiles(rootDir, prefix = "") {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  const results = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".olw") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkRepoFiles(full, rel)));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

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
  const corpusRoot = path.resolve(wikiDir, "..", "corpus");
  const hasCorpusDir = await dirExists(corpusRoot);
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
      ...(hasCorpusDir ? { OLW_SOURCES_DIR: corpusRoot } : {}),
    },
    stderr: "pipe",
  });

  const client = new Client(
    { name: "olw-eval-mcp-sut", version: "1.0.0" },
    { capabilities: {} },
  );

  const isEditTask = req.task?.grader?.type === "workspace_test";
  const isWikiMaintTask = Boolean(isEditTask && req.task?.grader?.wikiMaintenance);
  const editSession =
    isEditTask && hasRepos
      ? await createEditSession(reposRoot, isWikiMaintTask ? wikiDir : null)
      : null;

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
            "- When citing verbatim quotes, verify them with `verify_citations` if available, using exact `pageId` (`<domain>/<scene>#p<page>`) and exact verbatim substrings; when citing pixel-only text/charts read via `render_pdf_page`, include `mediaSha256` set to the returned `visualAnchorMediaSha256` (or `mediaSha256`).",
          ]),
      ...(isEditTask ? ["", CODE_EDIT_SYSTEM_ADDENDUM] : []),
      ...(isWikiMaintTask ? ["", WIKI_EDIT_SYSTEM_ADDENDUM] : []),
      "- Output ONLY a single valid JSON object matching the exact top-level keys requested in the user prompt (no markdown fences and no extra unrequested top-level keys; optional `mediaSha256` inside `citations[]` is allowed for rendered visual PDF pages).",
    ].join("\n");

    const allTools = hasRepos
      ? [
          ...mcpTools,
          READ_REPO_FILE_TOOL,
          ...(isEditTask ? [SEARCH_REPO_TEXT_TOOL, ...CODE_EDIT_TOOLS] : []),
          ...(isWikiMaintTask ? WIKI_EDIT_TOOLS : []),
        ]
      : mcpTools;

    const out = await runAgentLoop({
      systemPrompt,
      userPrompt: req.task.prompt ?? req.task.title ?? req.task.id,
      tools: allTools,
      model: req.model,
      maxTurns: isWikiMaintTask ? 18 : isEditTask ? 16 : 12,
      executeTool: async (name, args) => {
        if (hasRepos && name === "read_repo_file") {
          if (editSession) {
            return await editSession.readFile(args.repoFile, args.offsetChars, args.maxChars);
          }
          const target = resolveContainedRepoFile(reposRoot, args.repoFile);
          return await fs.readFile(target, "utf8");
        }
        if (editSession && name === "search_repo_text") {
          const needle = String(args.query ?? "").toLowerCase();
          if (!needle) return [];
          const base = args.repo
            ? resolveContainedRepoFile(editSession.workDir, args.repo)
            : editSession.workDir;
          const prefix = args.repo ? String(args.repo).replaceAll("\\", "/") : "";
          const files = await walkRepoFiles(base, prefix);
          const matches = [];
          for (const rel of files) {
            const content = await fs.readFile(path.join(editSession.workDir, rel), "utf8");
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
        if (editSession && name === "edit_repo_file") {
          return await editSession.editFile(args.repoFile, args.target, args.replacement);
        }
        if (editSession && name === "run_repo_tests") {
          return await editSession.runTests();
        }
        if (editSession && isWikiMaintTask && name === "read_wiki_file") {
          return await editSession.readWikiFile(args.wikiFile);
        }
        if (editSession && isWikiMaintTask && name === "edit_wiki_file") {
          return await editSession.editWikiFile(args.wikiFile, args.target, args.replacement);
        }
        if (editSession && isWikiMaintTask && name === "validate_wiki_local") {
          return await editSession.validateWikiLocal();
        }
        if (mcpToolNames.has(name)) {
          const res = await client.callTool({ name, arguments: args ?? {} });
          const extracted = extractMcpResult(res);
          if (res?.isError) {
            const errText = typeof extracted === "string" ? extracted : extracted.text;
            throw new Error(errText || `MCP tool ${name} failed`);
          }
          return extracted;
        }
        throw new Error(`Unknown tool: ${name}`);
      },
    });

    const finalOut = editSession
      ? {
          ...out,
          patchFiles: await editSession.collectPatchFiles(),
          ...(isWikiMaintTask ? { wikiPatchFiles: await editSession.collectWikiPatchFiles() } : {}),
        }
      : out;
    const sandboxRootPosix = path.resolve(wikiDir, "..").replaceAll("\\", "/");
    const sanitized = JSON.parse(
      JSON.stringify(finalOut).replaceAll(sandboxRootPosix, "<sandbox>"),
    );
    process.stdout.write(`${JSON.stringify(sanitized)}\n`);
  } finally {
    await editSession?.cleanup();
    await client.close();
  }
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
