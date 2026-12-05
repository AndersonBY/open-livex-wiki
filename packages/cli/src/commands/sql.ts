import {
  getWikiQuerySchemaDoc,
  loadWiki,
  openWikiQueryHandle,
  SqlQueryError,
  validateSqlParams,
} from "@open-livex-wiki/core";
import type { Command } from "commander";
import { type CliContext, writeErrorLine, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";

interface Options {
  wiki?: string;
  param?: string[];
  paramsJson?: string;
  maxRows?: string;
  rebuild?: boolean;
  inMemory?: boolean;
  buildOnly?: boolean;
  schema?: boolean;
  json?: boolean;
}
export function registerSqlCommand(program: Command, ctx: CliContext) {
  program
    .command("sql [query]")
    .description("Query the derived read-only SQLite index")
    .option("-w, --wiki <dir>", "Wiki directory")
    .option(
      "--param <value>",
      "Bind a positional string (repeatable)",
      (value: string, prior: string[] = []) => [...prior, value],
    )
    .option("--params-json <json>", "Bind a JSON array of strings, numbers and nulls")
    .option("--max-rows <n>", "Maximum result rows (1–1000)")
    .option("--rebuild", "Force rebuild")
    .option("--in-memory", "Do not write a disk cache")
    .option("--build-only", "Build and report index statistics")
    .option("--schema", "Show SQL schema and examples")
    .option("--json", "Output JSON")
    .action(async (query: string | undefined, opts: Options) => {
      try {
        if (opts.schema) {
          const schema = getWikiQuerySchemaDoc();
          return opts.json ? writeJson(ctx.io, { schema }) : writeLine(ctx.io, schema);
        }
        if (!opts.buildOnly && !query)
          throw new SqlQueryError("INVALID_ARGUMENT", "Provide a SQL query or --build-only");
        if (opts.param && opts.paramsJson !== undefined)
          throw new SqlQueryError("INVALID_ARGUMENT", "Use --param or --params-json, not both");
        const params: unknown =
          opts.paramsJson === undefined ? (opts.param ?? []) : JSON.parse(opts.paramsJson);
        validateSqlParams(params);
        const { wikiDir } = await resolveCliWikiAndRepos({ wiki: opts.wiki });
        const handle = openWikiQueryHandle(await loadWiki(wikiDir), {
          inMemory: opts.inMemory,
          forceRebuild: opts.rebuild,
        });
        try {
          const { dbPath, fingerprint, rebuilt, stats } = handle;
          if (opts.buildOnly)
            return opts.json
              ? writeJson(ctx.io, { dbPath, fingerprint, rebuilt, stats })
              : writeLine(
                  ctx.io,
                  `${dbPath}: ${stats.scenes} scenes, ${stats.pages} pages, ${stats.tableRows} data rows`,
                );
          const result = handle.query(query!, params, {
            maxRows: opts.maxRows === undefined ? undefined : Number(opts.maxRows),
          });
          if (opts.json) writeJson(ctx.io, result);
          else {
            writeLine(ctx.io, result.columns.join("\t"));
            for (const row of result.rows)
              writeLine(ctx.io, result.columns.map((key) => JSON.stringify(row[key])).join("\t"));
            if (result.truncated) writeLine(ctx.io, `Truncated: ${result.truncatedReason}`);
          }
        } finally {
          handle.close();
        }
      } catch (error) {
        ctx.exitCode = 1;
        const code =
          error instanceof SqlQueryError
            ? error.code
            : error instanceof SyntaxError
              ? "INVALID_ARGUMENT"
              : "SQL_ERROR";
        const message = error instanceof Error ? error.message : String(error);
        if (opts.json) writeJson(ctx.io, { error: { code, message } });
        else writeErrorLine(ctx.io, `${code}: ${message}`);
      }
    });
}
