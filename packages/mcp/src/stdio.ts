#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { parseMcpToolProfile } from "./profiles.js";
import { startWikiMcpStdioServer } from "./server.js";

function parseStdioArgs(argv: string[]) {
  let wikiDir: string | undefined;
  let rawProfile: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--wiki" && argv[i + 1]) {
      wikiDir = path.resolve(argv[i + 1]!);
      i += 1;
    } else if (arg?.startsWith("--wiki=")) {
      wikiDir = path.resolve(arg.slice("--wiki=".length));
    } else if (arg === "--profile" && argv[i + 1]) {
      rawProfile = argv[i + 1];
      i += 1;
    } else if (arg?.startsWith("--profile=")) {
      rawProfile = arg.slice("--profile=".length);
    }
  }
  const resolvedWikiDir =
    wikiDir ?? (process.env.OLW_WIKI_DIR ? path.resolve(process.env.OLW_WIKI_DIR) : process.cwd());
  const profile = parseMcpToolProfile(rawProfile ?? process.env.OLW_MCP_PROFILE);
  return { wikiDir: resolvedWikiDir, profile };
}

const { wikiDir, profile } = parseStdioArgs(process.argv.slice(2));
await startWikiMcpStdioServer({ wikiDir, ...(profile ? { profile } : {}) });
