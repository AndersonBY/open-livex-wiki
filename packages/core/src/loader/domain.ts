import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { type FrontmatterParseResult, parseFrontmatterMarkdown } from "../frontmatter.js";
import { DomainFrontmatterSchema } from "../schemas.js";
import type { DomainDoc, LoadWikiOptions, WikiLoadParseError } from "../types.js";
import { extractMarkdownHeadings, toPosixPath } from "../utils.js";
import { isRealpathStrictlyInside } from "./paths.js";

export interface ScannedDomainEntry {
  folderDomainId: string;
  domainDirPath: string;
  domainIndexPath: string;
  domainRelPath: string;
  skipped: boolean;
  dirErrors: WikiLoadParseError[];
  domainIndexEntry?: Dirent;
  sortedSceneDirs: Dirent[];
}

interface LoadedDomainIndexTaskResult {
  domainDoc?: Omit<DomainDoc, "sceneIds">;
  errors: WikiLoadParseError[];
}

export async function loadDomainIndex(
  dom: ScannedDomainEntry,
  resolvedRoot: string,
  rootRealPath: string,
  options: LoadWikiOptions,
  infraSet: ReadonlySet<string>,
): Promise<LoadedDomainIndexTaskResult> {
  if (dom.skipped) {
    return { errors: [] };
  }
  const { folderDomainId, domainDirPath, domainIndexPath, domainRelPath, domainIndexEntry } = dom;
  const errors: WikiLoadParseError[] = [];

  if (!domainIndexEntry) {
    const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
    if (options.strict) {
      throw new Error(msg);
    }
    errors.push({
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      entityId: folderDomainId,
      code: "MISSING_DOMAIN_INDEX",
      message: msg,
    });
    return { errors };
  }

  if (domainIndexEntry.isSymbolicLink()) {
    if (!(await isRealpathStrictlyInside(rootRealPath, domainIndexPath))) {
      const msg = `Domain index "${domainRelPath}" escapes wiki root via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      errors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      return { errors };
    }
    try {
      if (!(await fs.stat(domainIndexPath)).isFile()) {
        const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
        if (options.strict) {
          throw new Error(msg);
        }
        errors.push({
          relativePath: domainRelPath,
          filePath: domainIndexPath,
          entityId: folderDomainId,
          code: "MISSING_DOMAIN_INDEX",
          message: msg,
        });
        return { errors };
      }
    } catch {
      const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
      if (options.strict) {
        throw new Error(msg);
      }
      errors.push({
        relativePath: domainRelPath,
        filePath: domainIndexPath,
        entityId: folderDomainId,
        code: "MISSING_DOMAIN_INDEX",
        message: msg,
      });
      return { errors };
    }
  } else if (!domainIndexEntry.isFile()) {
    const msg = `Missing index.md in domain directory ${toPosixPath(path.relative(resolvedRoot, domainDirPath))}`;
    if (options.strict) {
      throw new Error(msg);
    }
    errors.push({
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      entityId: folderDomainId,
      code: "MISSING_DOMAIN_INDEX",
      message: msg,
    });
    return { errors };
  }

  const rawDomain = await fs.readFile(domainIndexPath, "utf8");
  let domainMatter: FrontmatterParseResult;
  try {
    domainMatter = parseFrontmatterMarkdown(rawDomain);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (options.strict) {
      throw new Error(`Failed to parse frontmatter in ${domainRelPath}: ${detail}`);
    }
    errors.push({
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      entityId: folderDomainId,
      code: "FRONTMATTER_PARSE_ERROR",
      message: `Failed to parse frontmatter in ${domainRelPath}: ${detail}`,
    });
    return { errors };
  }

  const domainValidation = DomainFrontmatterSchema.safeParse(domainMatter.data);
  if (!domainValidation.success) {
    const msg = domainValidation.error.issues
      .map((iss) => `${iss.path.join(".") || "frontmatter"}: ${iss.message}`)
      .join("; ");
    if (options.strict) {
      throw new Error(`Invalid frontmatter in ${domainRelPath}: ${msg}`);
    }
    errors.push({
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      entityId: folderDomainId,
      field: domainValidation.error.issues[0]?.path.join("."),
      code: "INVALID_DOMAIN_FRONTMATTER",
      message: msg,
    });
    return { errors };
  }

  if (domainValidation.data.domainId !== folderDomainId) {
    const msg = `Frontmatter domainId "${domainValidation.data.domainId}" does not match folder name "${folderDomainId}"`;
    if (options.strict) {
      throw new Error(`${domainRelPath}: ${msg}`);
    }
    errors.push({
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      entityId: folderDomainId,
      field: "domainId",
      code: "FOLDER_ID_MISMATCH",
      message: msg,
    });
  }

  return {
    domainDoc: {
      domainId: folderDomainId,
      relativePath: domainRelPath,
      filePath: domainIndexPath,
      frontmatter: domainValidation.data,
      content: domainMatter.content,
      raw: rawDomain,
      headings: extractMarkdownHeadings(domainMatter.content).map((h) => h.text),
      isInfrastructureDomain:
        infraSet.has(folderDomainId) || infraSet.has(domainValidation.data.domainId),
    },
    errors,
  };
}
