import path from "node:path";
import process from "node:process";
import { startWikiMcpStdioServer } from "@open-livex-wiki/mcp";

export interface McpCommandOptions {
  wiki?: string;
}

export async function runMcpCommand(options: McpCommandOptions): Promise<void> {
  const rawDir = options.wiki?.trim() || process.env.OLW_WIKI_DIR?.trim() || process.cwd();
  const wikiDir = path.resolve(rawDir);
  await startWikiMcpStdioServer({ wikiDir });
}
