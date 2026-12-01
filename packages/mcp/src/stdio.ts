#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { startWikiMcpStdioServer } from "./server.js";

function parseWikiDirArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--wiki" && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (arg.startsWith("--wiki=")) {
      return path.resolve(arg.slice("--wiki=".length));
    }
  }
  if (process.env.OLW_WIKI_DIR) {
    return path.resolve(process.env.OLW_WIKI_DIR);
  }
  return process.cwd();
}

const wikiDir = parseWikiDirArg(process.argv.slice(2));
await startWikiMcpStdioServer({ wikiDir });
