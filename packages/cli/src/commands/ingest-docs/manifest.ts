import { isSafeContainedRelativePath, SHA256_HEX_REGEX, toPosixPath } from "@open-livex-wiki/core";

export interface IngestManifestFigure {
  mediaPath?: string;
  mediaSha256?: string;
  handle?: string;
  assetId: string;
  caption?: string;
  sectionTitle?: string;
  pageRange?: [number, number];
  scopeNote?: string;
}

export interface IngestManifestSection {
  body?: string;
  title: string;
  pageRange?: [number, number];
  summary?: string;
  figures?: IngestManifestFigure[];
  tables?: IngestManifestFigure[];
}

export interface IngestManifestDocument {
  intro?: string;
  file: string;
  sceneId?: string;
  title?: string;
  summary?: string;
  aliases?: string[];
  pageCount?: number;
  sections?: IngestManifestSection[];
}

export interface IngestManifest {
  source?: string;
  localPath?: string;
  documents: IngestManifestDocument[];
}

export class IngestError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optString(obj: Record<string, unknown>, key: string, where: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) {
    return undefined;
  }
  if (typeof v !== "string") {
    throw new IngestError(`${where}.${key} must be a string`);
  }
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optPageRange(
  obj: Record<string, unknown>,
  key: string,
  where: string,
): [number, number] | undefined {
  const v = obj[key];
  if (v === undefined || v === null) {
    return undefined;
  }
  if (
    !Array.isArray(v) ||
    v.length !== 2 ||
    !v.every((n) => Number.isInteger(n) && (n as number) > 0) ||
    (v[0] as number) > (v[1] as number)
  ) {
    throw new IngestError(
      `${where}.${key} must be [start, end] positive integers with start <= end`,
    );
  }
  return [v[0] as number, v[1] as number];
}

function parseAssets(raw: unknown, where: string): IngestManifestFigure[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new IngestError(`${where} must be an array`);
  return raw.map((item, index) => {
    const path = `${where}[${index}]`;
    if (!isRecord(item)) throw new IngestError(`${path} must be an object`);
    const assetId = optString(item, "assetId", path);
    if (!assetId) throw new IngestError(`${path}.assetId is required`);
    const asset: IngestManifestFigure = { assetId };
    if (item.mediaPath !== undefined) {
      if (
        typeof item.mediaPath !== "string" ||
        item.mediaPath.includes("\\") ||
        !isSafeContainedRelativePath(item.mediaPath)
      )
        throw new IngestError(`${path}.mediaPath must be a safe contained relative POSIX path`);
      asset.mediaPath = item.mediaPath;
    }
    if (item.mediaSha256 !== undefined) {
      if (typeof item.mediaSha256 !== "string" || !SHA256_HEX_REGEX.test(item.mediaSha256))
        throw new IngestError(
          `${path}.mediaSha256 must be a 64-character hexadecimal SHA-256 digest`,
        );
      asset.mediaSha256 = item.mediaSha256.toLowerCase();
    }
    for (const key of ["caption", "handle", "sectionTitle", "scopeNote"] as const) {
      const value = optString(item, key, path);
      if (value) asset[key] = value;
      else if (key === "caption" && item.caption !== undefined)
        throw new IngestError(`${path}.caption must be a non-empty string`);
    }
    const pages = optPageRange(item, "pageRange", path);
    if (pages) asset.pageRange = pages;
    return asset;
  });
}

export function* sectionAssets(section: IngestManifestSection) {
  for (const figure of section.figures ?? []) yield { kind: "figure" as const, asset: figure };
  for (const table of section.tables ?? []) yield { kind: "table" as const, asset: table };
}

/** Parses and structurally validates an ingest manifest / bookmark outline JSON document. */
export function parseIngestManifest(raw: unknown): IngestManifest {
  const root: Record<string, unknown> = Array.isArray(raw)
    ? { documents: raw }
    : isRecord(raw)
      ? raw
      : {};
  if (!Array.isArray(root.documents)) {
    throw new IngestError(
      'Manifest must be an object with a "documents" array (or a top-level array of documents)',
    );
  }
  const documents = root.documents.map((rawDoc, di): IngestManifestDocument => {
    const where = `documents[${di}]`;
    if (!isRecord(rawDoc)) {
      throw new IngestError(`${where} must be an object`);
    }
    const file = optString(rawDoc, "file", where);
    if (!file) {
      throw new IngestError(`${where}.file is required`);
    }
    const aliasesRaw = rawDoc.aliases;
    if (
      aliasesRaw !== undefined &&
      (!Array.isArray(aliasesRaw) || !aliasesRaw.every((a) => typeof a === "string"))
    ) {
      throw new IngestError(`${where}.aliases must be an array of strings`);
    }
    const pageCountRaw = rawDoc.pageCount;
    if (
      pageCountRaw !== undefined &&
      (!Number.isInteger(pageCountRaw) || (pageCountRaw as number) < 1)
    ) {
      throw new IngestError(`${where}.pageCount must be a positive integer`);
    }
    const sectionsRaw = rawDoc.sections;
    if (sectionsRaw !== undefined && !Array.isArray(sectionsRaw)) {
      throw new IngestError(`${where}.sections must be an array`);
    }
    const sections = (sectionsRaw ?? []).map((rawSec, si): IngestManifestSection => {
      const sw = `${where}.sections[${si}]`;
      if (!isRecord(rawSec)) {
        throw new IngestError(`${sw} must be an object`);
      }
      const title = optString(rawSec, "title", sw);
      if (!title) {
        throw new IngestError(`${sw}.title is required`);
      }
      const figures = parseAssets(rawSec.figures, `${sw}.figures`);
      const tables = parseAssets(rawSec.tables, `${sw}.tables`);
      return {
        title,
        ...(optPageRange(rawSec, "pageRange", sw)
          ? { pageRange: optPageRange(rawSec, "pageRange", sw) }
          : {}),
        ...(optString(rawSec, "summary", sw) ? { summary: optString(rawSec, "summary", sw) } : {}),
        ...(tables.length ? { tables } : {}),
        ...(figures.length > 0 ? { figures } : {}),
      };
    });
    return {
      file: toPosixPath(file),
      ...(optString(rawDoc, "sceneId", where)
        ? { sceneId: optString(rawDoc, "sceneId", where) }
        : {}),
      ...(optString(rawDoc, "title", where) ? { title: optString(rawDoc, "title", where) } : {}),
      ...(optString(rawDoc, "summary", where)
        ? { summary: optString(rawDoc, "summary", where) }
        : {}),
      ...(aliasesRaw
        ? { aliases: (aliasesRaw as string[]).map((a) => a.trim()).filter(Boolean) }
        : {}),
      ...(pageCountRaw !== undefined ? { pageCount: pageCountRaw as number } : {}),
      ...(sections.length > 0 ? { sections } : {}),
    };
  });

  return {
    ...(optString(root, "source", "manifest")
      ? { source: optString(root, "source", "manifest") }
      : {}),
    ...(optString(root, "localPath", "manifest")
      ? { localPath: optString(root, "localPath", "manifest") }
      : {}),
    documents,
  };
}
