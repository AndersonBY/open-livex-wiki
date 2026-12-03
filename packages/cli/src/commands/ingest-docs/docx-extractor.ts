import { createHash } from "node:crypto";
import path from "node:path";
import { readZip } from "./zip.js";
import { parseXml, descendants } from "./xml.js";

export interface EmbeddedImage {
  pageRange?: [number, number];
  scopeNote?: string;
  fileName: string;
  section: string;
  data: Buffer;
  mediaSha256: string;
}

export function extractDocx(bytes: Buffer) {
  const zip = readZip(bytes);
  const document = parseXml(zip.read("word/document.xml").toString("utf8"));
  const relationships = new Map<string, string>();
  const rels = "word/_rels/document.xml.rels";
  if (zip.has(rels))
    for (const rel of descendants(parseXml(zip.read(rels).toString("utf8")))) {
      const id = rel.attributes.get("Id"),
        target = rel.attributes.get("Target");
      if (id && target && rel.attributes.get("TargetMode") !== "External")
        relationships.set(id, path.posix.resolve("/word", target).slice(1));
    }
  const styles = [...descendants(document)]
    .filter((node) => node.name === "w:pStyle")
    .map((node) => node.attributes.get("w:val")?.toLowerCase().replaceAll(" ", ""));
  const singleHeadingTitle =
    !styles.includes("title") && styles.filter((style) => style === "heading1").length === 1;
  const images: EmbeddedImage[] = [];
  const blocks: string[] = [];
  const tables: { section: string; markdown: string }[] = [];
  let section = "Attachments";
  function walk(node: ReturnType<typeof parseXml>): void {
    if (node.name !== "w:p" && node.name !== "w:tbl") {
      for (const child of node.children) walk(child);
      return;
    }
    const parts = [...descendants(node)];
    if (node.name === "w:p") {
      const text = parts
        .map((part) =>
          part.name === "w:t"
            ? part.text
            : part.name === "w:tab" || part.name === "w:br"
              ? " "
              : "",
        )
        .join("")
        .trim();
      const style = parts
        .find((part) => part.name === "w:pStyle")
        ?.attributes.get("w:val")
        ?.toLowerCase()
        .replaceAll(" ", "");
      const prefix =
        style === "title" || (style === "heading1" && singleHeadingTitle)
          ? "# "
          : style === "heading1"
            ? "## "
            : style === "heading2"
              ? singleHeadingTitle
                ? "## "
                : "### "
              : "";
      if (prefix === "## ") section = text;
      if (text) blocks.push(prefix + text);
    } else {
      const rows = node.children
        .filter((row) => row.name === "w:tr")
        .map((row) =>
          row.children
            .filter((cell) => cell.name === "w:tc")
            .map((cell) =>
              [...descendants(cell)]
                .filter((part) => part.name === "w:t")
                .map((part) => part.text)
                .join("")
                .replaceAll("|", "\\|"),
            ),
        );
      if (rows.length) {
        rows.splice(
          1,
          0,
          rows[0]!.map(() => "---"),
        );
        const markdown = rows.map((row) => `| ${row.join(" | ")} |`).join("\n");
        blocks.push(markdown);
        tables.push({ section, markdown });
      }
    }
    for (const part of parts) {
      const id =
        part.name === "a:blip"
          ? part.attributes.get("r:embed")
          : part.name === "v:imagedata"
            ? part.attributes.get("r:id")
            : undefined;
      if (!id) continue;
      const target = relationships.get(id);
      if (!target) throw new Error(`Missing DOCX image relationship: ${id}`);
      if (!/\.(png|jpe?g|webp|gif|svg|bmp|tiff?)$/i.test(target)) continue;
      const fileName = path.posix.basename(target);
      if (/[\\:<>"|?*]/.test(fileName)) throw new Error(`Unsafe embedded image name: ${fileName}`);
      const data = zip.read(target);
      images.push({
        fileName,
        section,
        data,
        mediaSha256: createHash("sha256").update(data).digest("hex"),
      });
    }
  }
  walk(document);
  return { text: blocks.join("\n\n"), images, tables };
}
