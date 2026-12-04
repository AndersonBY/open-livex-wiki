import { toPosixPath } from "./utils.js";
import type { LoadedWiki, ChangedWikiFile } from "./types.js";

const GOVERNANCE_CONFIG_FILES = new Set([
  "wiki.config.yaml",
  "AGENTS.md",
  "MAINTENANCE.md",
  "CODEOWNERS",
]);

export function isGovernanceOrWorkflowPath(posixPath: string): boolean {
  return (
    GOVERNANCE_CONFIG_FILES.has(posixPath) ||
    posixPath.startsWith(".github/") ||
    posixPath.startsWith(".agents/")
  );
}

export function classifyChangedFile(
  wiki: LoadedWiki,
  file: ChangedWikiFile,
  authoritativeDomainsDir: string,
  authoritativeInfraDomains: ReadonlySet<string>,
): ChangedWikiFile {
  const domainsPrefix = `${toPosixPath(authoritativeDomainsDir).replace(/\/+$/, "")}/`;
  const normalizedPath = toPosixPath(file.path).replace(/^(?:\.\/|\/)+/, "");
  const normalizedPrev = file.previousPath
    ? toPosixPath(file.previousPath).replace(/^(?:\.\/|\/)+/, "")
    : undefined;

  const baseFile: ChangedWikiFile = {
    ...file,
    path: normalizedPath,
    ...(normalizedPrev ? { previousPath: normalizedPrev } : {}),
  };

  if (!normalizedPath.startsWith(domainsPrefix)) {
    return { ...baseFile, schema: "other" };
  }

  const rest = normalizedPath.slice(domainsPrefix.length);
  const segments = rest.split("/").filter(Boolean);

  // domains/<domainId>/index.md
  if (segments.length === 2 && segments[1] === "index.md") {
    return {
      ...baseFile,
      schema: "domain-index/v1",
      entityId: segments[0],
    };
  }

  // domains/<domainId>/<sceneId>/<file>.md
  if (segments.length === 3 && segments[2]?.endsWith(".md")) {
    const domainSegment = segments[0] ?? "";
    const sceneId = `${domainSegment}/${segments[1]}`;
    const loadedScene = wiki.scenes.get(sceneId);
    if (segments[2] === "index.md") {
      const schema = authoritativeInfraDomains.has(domainSegment)
        ? "infrastructure-index/v1"
        : (loadedScene?.frontmatter.schema ?? "scene-index/v1");
      return {
        ...baseFile,
        schema,
        entityId: sceneId,
      };
    }
    return {
      ...baseFile,
      schema: "detail",
      entityId: sceneId,
    };
  }

  return { ...baseFile, schema: "other" };
}
