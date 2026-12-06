import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  openWikiQueryHandle,
  SqlQueryError,
  type WikiQueryHandle,
  type LoadedWiki,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { wrapUntrustedWikiContent } from "./content-safety.js";
import { FULL_SQL_SCHEMA_HINT, type McpToolRegistrationPlan } from "./profiles.js";
import { READ_ONLY_ANNOTATIONS, textResult } from "./tool-result.js";

export function createSqlCache() {
  let current: WikiQueryHandle | undefined;
  let forceRebuild = false;
  return {
    clear(force = false) {
      current?.close();
      current = undefined;
      forceRebuild ||= force;
    },
    get(wiki: LoadedWiki): WikiQueryHandle {
      if (!current) {
        try {
          current = openWikiQueryHandle(wiki, { forceRebuild });
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              "code" in error &&
              ["EACCES", "EPERM", "EROFS"].includes(String(error.code))
            )
          )
            throw error;
          current = openWikiQueryHandle(wiki, { inMemory: true });
        }
        forceRebuild = false;
      }
      return current;
    },
  };
}

export function registerSqlTool(
  server: McpServer,
  resolveHandle: () => Promise<WikiQueryHandle>,
  plan?: McpToolRegistrationPlan,
) {
  const compact = plan?.compact ?? false;
  const schemaHint = plan?.sqlSchemaHint ?? FULL_SQL_SCHEMA_HINT;
  server.registerTool(
    "query_wiki_sql",
    {
      title: "Query wiki SQL",
      description: compact
        ? "Run one read-only SELECT/WITH over the wiki SQLite index for aggregation, joins, CJK search, or recursive relations."
        : "Aggregate or join evidence with one read-only SELECT or WITH. Pass { ref: page_id, quote } or { sceneId: scene_id, page: page_no, quote } to verify_citations.",
      inputSchema: {
        sql: z.string().min(1).describe(schemaHint),
        params: z
          .array(z.union([z.string(), z.number(), z.null()]))
          .max(50)
          .optional(),
        maxRows: z.number().int().min(1).max(1000).optional(),
      },
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async ({ sql, params, maxRows }) => {
      try {
        const handle = await resolveHandle();
        const result = handle.query(sql, params, { maxRows });
        return textResult(
          wrapUntrustedWikiContent(
            JSON.stringify({ storageMode: handle.inMemory ? "memory" : "disk", ...result }),
          ),
        );
      } catch (error) {
        return textResult(
          wrapUntrustedWikiContent(
            `${error instanceof SqlQueryError ? error.code : "SQL_ERROR"}: ${error instanceof Error ? error.message : String(error)}`,
          ),
          true,
        );
      }
    },
  );
}
