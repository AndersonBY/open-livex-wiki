import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  delimitedRecords,
  querySceneTableRows,
  sceneTableSource,
  type LoadedWiki,
  type SceneDoc,
  type QuerySceneTableRowsOptions,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { wrapUntrustedWikiContent } from "./content-safety.js";
import { READ_ONLY_ANNOTATIONS, textResult } from "./tool-result.js";

export const columnSchema = z
  .union([z.string().min(1), z.number().int().positive()])
  .optional()
  .describe("Optional case-insensitive column header name or 1-based column index");
export const rowRangeSchema = z
  .tuple([z.number().int().positive(), z.number().int().positive()])
  .refine(([a, b]) => a <= b, "Expected an ascending inclusive row range");
export function filteredRows(scene: SceneDoc, options: QuerySceneTableRowsOptions) {
  const result = querySceneTableRows(scene, options);
  const source = sceneTableSource(scene);
  if (!result || !source) return;
  const header = delimitedRecords(source.text, source.delimiter).next();
  return [
    `Scene: ${scene.id} | totalRows: ${result.totalRows} | matchedCount: ${result.matchedCount} | truncated: ${result.truncated}`,
    ...(scene.hasPendingConfirmations
      ? ["WARNING: This scene has active Pending Confirmations."]
      : []),
    wrapUntrustedWikiContent(
      [
        ...(result.unknownColumn !== undefined
          ? [
              'Unknown column "' +
                result.unknownColumn +
                '". Available columns: ' +
                result.headers.join(", "),
            ]
          : []),
        header.done ? "" : header.value.rawLine,
        ...result.matches.map((row) => `[row #${row.rowNumber}] ${row.rawLine}`),
      ].join("\n"),
    ),
  ].join("\n");
}

export function registerTableTools(server: McpServer, resolveWiki: () => Promise<LoadedWiki>) {
  server.registerTool(
    "query_table_rows",
    {
      title: "Query table rows",
      description:
        "Read verbatim CSV or TSV records by text or inclusive one-based data row range.",
      inputSchema: {
        sceneId: z.string().min(1),
        column: columnSchema,
        query: z.string().optional(),
        rowRange: rowRangeSchema.optional(),
        limit: z.number().int().positive().optional(),
        contextRows: z.number().int().nonnegative().optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ sceneId, ...options }) => {
      const scene = (await resolveWiki()).scenes.get(sceneId.trim());
      const output = scene && filteredRows(scene, options);
      return output === undefined
        ? textResult("No generated rows detail found for this scene.", true)
        : textResult(output);
    },
  );
}
