import { loadWiki, querySceneTableRows } from "@open-livex-wiki/core";
import { type Command, InvalidArgumentError } from "commander";
import { type CliContext, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

function integer(raw: string, min: number) {
  const n = Number(raw);
  if (!raw.trim() || !Number.isSafeInteger(n) || n < min)
    throw new InvalidArgumentError("Expected an integer >= " + min);
  return n;
}
function range(raw: string): [number, number] {
  const parts = raw.split(":");
  if (parts.length !== 2) throw new InvalidArgumentError("Expected start:end");
  const start = integer(parts[0], 1);
  return [start, integer(parts[1], start)];
}
export function registerRowsCommand(program: Command, ctx: CliContext) {
  program
    .command("rows <sceneId>")
    .description("Query verbatim CSV or TSV records")
    .option("--column <nameOrIndex>", "Column header name or 1-based index")
    .option("--query <q>", "Search record text")
    .option("--range <start:end>", "Inclusive data row range", range)
    .option("--limit <n>", "Maximum records", (s) => integer(s, 1))
    .option("--context <n>", "Adjacent records on each side", (s) => integer(s, 0))
    .option("-w, --wiki <dir>", "Wiki directory")
    .option("--json", "Output JSON")
    .action(
      async (
        sceneId: string,
        opts: {
          wiki?: string;
          query?: string;
          column?: string;
          range?: [number, number];
          context?: number;
          limit?: number;
          json?: boolean;
        },
      ) => {
        const { wikiDir } = await resolveCliWikiAndRepos({ wiki: opts.wiki });
        const scene = (await loadWiki(wikiDir)).scenes.get(sceneId);
        if (!scene) throw new Error("Scene not found: " + sceneId);
        const result = querySceneTableRows(scene, {
          query: opts.query,
          column: opts.column,
          rowRange: opts.range,
          contextRows: opts.context,
          limit: opts.limit,
        });
        if (!result) throw new Error("No generated rows detail in " + sceneId);
        if (opts.json) writeJson(ctx.io, result);
        else
          writeLine(
            ctx.io,
            [
              `${result.matchedCount} matched of ${result.totalRows} rows`,
              ...(result.unknownColumn !== undefined
                ? [
                    'Unknown column "' +
                      result.unknownColumn +
                      '". Available columns: ' +
                      result.headers.join(", "),
                  ]
                : []),
              result.headers.join(result.delimiter),
              ...result.matches.map((r) => `[row #${r.rowNumber}] ${r.rawLine}`),
            ].join("\n"),
          );
      },
    );
}
