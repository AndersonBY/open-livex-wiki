export const WIKI_SQL_SCHEMA_VERSION = "2";

export const ddl = `CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE scenes(scene_id TEXT PRIMARY KEY, domain_id TEXT NOT NULL, schema_type TEXT NOT NULL,
 title TEXT NOT NULL, summary TEXT NOT NULL, aliases_json TEXT NOT NULL, maintainers_json TEXT NOT NULL,
 confidence REAL, source_path TEXT, source_sha256 TEXT, page_count INTEGER NOT NULL DEFAULT 0,
 has_table INTEGER NOT NULL DEFAULT 0, pending_count INTEGER NOT NULL DEFAULT 0, body_markdown TEXT NOT NULL);
CREATE TABLE pages(id INTEGER PRIMARY KEY AUTOINCREMENT, page_id TEXT NOT NULL UNIQUE,
 scene_id TEXT NOT NULL, domain_id TEXT NOT NULL, source_file TEXT NOT NULL, page_no INTEGER NOT NULL,
 raw_text TEXT NOT NULL, char_len INTEGER NOT NULL, UNIQUE(scene_id,page_no));
CREATE INDEX pages_domain ON pages(domain_id);
CREATE INDEX pages_source ON pages(source_file);
CREATE VIRTUAL TABLE pages_fts USING fts5(scene_id UNINDEXED, source_file UNINDEXED, page_no UNINDEXED,
 raw_text, content='pages', content_rowid='id', tokenize='trigram');
CREATE TABLE table_rows(id INTEGER PRIMARY KEY AUTOINCREMENT, scene_id TEXT NOT NULL, source_file TEXT NOT NULL,
 row_no INTEGER NOT NULL, raw_line TEXT NOT NULL, row_json TEXT NOT NULL, UNIQUE(scene_id,row_no));
CREATE INDEX rows_source ON table_rows(source_file,row_no);
CREATE TABLE assets(id INTEGER PRIMARY KEY AUTOINCREMENT, scene_id TEXT NOT NULL, anchor_id TEXT NOT NULL,
 kind TEXT NOT NULL, source_file TEXT, page_start INTEGER, page_end INTEGER, caption TEXT, scope_note TEXT,
 media_sha256 TEXT, cache_path TEXT, cache_integrity TEXT NOT NULL CHECK(cache_integrity IN ('ok','mismatch','missing','none')));
CREATE INDEX assets_scene ON assets(scene_id);
CREATE INDEX assets_kind ON assets(kind);
CREATE INDEX assets_page ON assets(source_file,page_start);
CREATE TABLE relations(id INTEGER PRIMARY KEY AUTOINCREMENT, from_scene TEXT NOT NULL, to_scene TEXT NOT NULL,
 edge_type TEXT NOT NULL CHECK(edge_type IN ('depends_on','reference_code')), ref_code TEXT);
CREATE INDEX relations_from ON relations(from_scene);
CREATE INDEX relations_to ON relations(to_scene);
CREATE INDEX relations_code ON relations(ref_code);`;

export function getWikiQuerySchemaDoc() {
  return `# Wiki SQL (schema ${WIKI_SQL_SCHEMA_VERSION})
Derived from Git Markdown; delete .olw/query.sqlite to rebuild. Requires node:sqlite with setAuthorizer and FTS5.
One SELECT or WITH statement; bind strings, finite numbers or null with ?. Use unique column aliases.
Physical page and data row numbers start at 1. Short LIKE terms scan; 3+ consecutive characters use trigrams.
Only complete rows are returned. Use substr(raw_text, start, length) to page through long evidence.

\`\`\`sql
SELECT scene_id, page_no FROM pages_fts WHERE raw_text LIKE '%表一%';
SELECT source_file, page_no FROM pages_fts WHERE pages_fts MATCH '"临时展览"';
SELECT source_file, sum(json_extract(row_json, '$.amount')) FROM table_rows GROUP BY source_file;
WITH RECURSIVE walk(id) AS (SELECT ? UNION SELECT to_scene FROM relations JOIN walk ON from_scene=walk.id)
SELECT * FROM walk;
\`\`\`

\`\`\`sql\n${ddl}\n\`\`\``;
}
