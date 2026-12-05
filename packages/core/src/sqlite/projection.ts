import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { rawPageText } from "../citation-page.js";
import { indexAnchorHandles } from "../coverage/anchor-handles.js";
import { wikiReferenceCandidates } from "../reference-groups.js";
import { linkableGroups, referencePairs } from "../reference-linker.js";
import { isMultiPageScene, sourcePagesWithRawMap } from "../source-pages.js";
import { delimitedRecords, sceneTableSource } from "../tabular-query.js";
import type { LoadedWiki, SceneDoc } from "../types.js";
import { toPosixPath } from "../utils/paths.js";
import { singlePageText } from "../verbatim-source.js";
import { ddl, WIKI_SQL_SCHEMA_VERSION } from "./schema.js";

export function snapshotFingerprint(wiki: LoadedWiki) {
  if (wiki.parseErrors.length)
    throw new Error(wiki.parseErrors.map((error) => error.message).join("\n"));
  const hash = createHash("sha256");
  const add = (text: string) => hash.update(`${text.length}:`).update(text);
  add(JSON.stringify([wiki.configDigest, wiki.configExists, wiki.config]));
  for (const id of [...wiki.domains.keys()].sort()) {
    const domain = wiki.domains.get(id)!;
    add(domain.relativePath);
    add(domain.raw);
  }
  for (const id of [...wiki.scenes.keys()].sort()) {
    const scene = wiki.scenes.get(id)!;
    add(scene.relativePath);
    add(scene.raw);
    add(JSON.stringify(scene.cachedMedia ?? []));
    for (const detail of scene.details) {
      add(detail.relativePath);
      add(detail.raw);
    }
  }
  return hash.digest("hex");
}

function physicalPages(scene: SceneDoc) {
  const framed = sourcePagesWithRawMap(scene);
  if (framed) return framed.pages.map((page, index) => rawPageText(page, framed.rawMap?.[index]));
  if (scene.details.some((detail) => detail.name === "pages"))
    throw new Error(`Invalid physical page framing: ${scene.id}`);
  if (isMultiPageScene(scene)) return [];
  return [singlePageText(scene)];
}

export function populate(db: DatabaseSync, wiki: LoadedWiki, fingerprint: string) {
  db.exec(`BEGIN; ${ddl}`);
  const meta = db.prepare("INSERT INTO meta VALUES (?,?)");
  meta.run("schema_version", WIKI_SQL_SCHEMA_VERSION);
  meta.run("wiki_fingerprint", fingerprint);
  meta.run("built_at", new Date().toISOString());
  const scenes = db.prepare("INSERT INTO scenes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  const pages = db.prepare("INSERT INTO pages VALUES (NULL,?,?,?,?,?,?,?)");
  const rows = db.prepare("INSERT INTO table_rows VALUES (NULL,?,?,?,?,?)");
  const assets = db.prepare("INSERT INTO assets VALUES (NULL,?,?,?,?,?,?,?,?,?,?,?)");
  const edges = db.prepare("INSERT INTO relations VALUES (NULL,?,?,?,?)");
  const { handles } = indexAnchorHandles(wiki);
  for (const scene of wiki.scenes.values()) {
    const fm = scene.frontmatter,
      source = fm.sources?.[0],
      file = toPosixPath(source?.path ?? scene.relativePath);
    const texts = physicalPages(scene),
      table = sceneTableSource(scene),
      anchors = fm.anchors ?? [];
    scenes.run(
      scene.id,
      scene.domainId,
      fm.schema,
      fm.title,
      fm.summary,
      JSON.stringify(fm.aliases),
      JSON.stringify(fm.maintainers),
      fm.confidence ?? null,
      source?.path ? file : null,
      source?.sha256 ?? null,
      texts.length,
      Number(Boolean(table) || anchors.some((anchor) => anchor.kind === "table")),
      scene.pendingItems.length,
      scene.content,
    );
    for (const [index, text] of texts.entries())
      pages.run(
        `${scene.id}#p${index + 1}`,
        scene.id,
        scene.domainId,
        file,
        index + 1,
        text,
        Array.from(text).length,
      );
    if (table) {
      const records = delimitedRecords(table.text, table.delimiter),
        header = records.next();
      if (!header.done) {
        let rowNo = 0;
        for (const record of records)
          rows.run(
            scene.id,
            file,
            ++rowNo,
            record.rawLine,
            JSON.stringify(
              Object.fromEntries(
                header.value.cells.map((key, index) => [key, record.cells[index] ?? ""]),
              ),
            ),
          );
      }
    }
    for (const [index, a] of anchors.entries())
      assets.run(
        scene.id,
        a.assetId ?? handles.get(scene.id)![index]!,
        a.kind ?? "anchor",
        toPosixPath(a.file),
        a.pageRange?.[0] ?? null,
        a.pageRange?.[1] ?? null,
        a.caption ?? null,
        a.scopeNote ?? null,
        a.mediaSha256 ?? null,
        a.mediaPath ?? null,
        scene.cachedMedia?.[index]?.integrity ?? "none",
      );
    for (const target of fm.dependsOn) edges.run(scene.id, target, "depends_on", null);
  }
  const { groups } = linkableGroups(wikiReferenceCandidates(wiki));
  for (const [pair, codes] of referencePairs(groups)) {
    const [from, to] = pair.split("\0");
    for (const code of codes) {
      edges.run(from, to, "reference_code", code);
      edges.run(to, from, "reference_code", code);
    }
  }
  db.exec("INSERT INTO pages_fts(pages_fts) VALUES('rebuild'); COMMIT");
}
