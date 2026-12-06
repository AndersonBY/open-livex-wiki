import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  openWikiQueryHandle,
  SqlQueryError,
  type WikiQueryHandle,
  type LoadedWiki,
} from "@open-livex-wiki/core";
import { z } from "zod";
import { wrapUntrustedWikiContent } from "./content-safety.js";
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

export function registerSqlTool(server: McpServer, resolveHandle: () => Promise<WikiQueryHandle>) {
  server.registerTool(
    "query_wiki_sql",
    {
      title: "Query wiki SQL",
      description:
        "Aggregate or join evidence with one read-only SELECT or WITH. Pass { ref: page_id, quote } or { sceneId: scene_id, page: page_no, quote } to verify_citations.",
      inputSchema: {
        sql: z
          .string()
          .min(1)
          .describe(
            "Schema: scenes(scene_id,domain_id,schema_type,title,summary,source_path,page_count,has_table,pending_count,body_markdown); pages(page_id,scene_id,domain_id,source_file,page_no,raw_text,char_len); pages_fts(scene_id,source_file,page_no,raw_text); table_rows(scene_id,source_file,row_no,raw_line,row_json); assets(scene_id,anchor_id,kind,source_file,page_start,page_end,caption,scope_note,cache_integrity); relations(from_scene,to_scene,edge_type,ref_code). Use pages_fts.raw_text LIKE '%term%' for short CJK terms, json_extract(row_json,'$.col') for CSV/TSV, and WITH RECURSIVE over relations(from_scene,to_scene) for multi-hop tracing.",
          ),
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
