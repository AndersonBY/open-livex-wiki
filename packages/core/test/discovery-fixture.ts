import { type LoadedWiki, type SceneDoc, WikiConfigSchema } from "../src/index.js";
export function scene(
  sceneId: string,
  title: string,
  content = "",
  domainId = "library",
): SceneDoc {
  const id = `${domainId}/${sceneId}`;
  return {
    id,
    sceneId,
    domainId,
    kind: "scene",
    relativePath: `domains/${id}/index.md`,
    filePath: "",
    content,
    raw: content,
    headings: [],
    chains: [],
    details: [],
    pendingItems: [],
    hasPendingConfirmations: false,
    frontmatter: {
      schema: "scene-index/v1",
      sceneId,
      title,
      aliases: [],
      summary: "Research notes",
      maintainers: ["editor"],
      confidence: 1,
      dependsOn: [],
      repositories: [],
    },
  };
}

export function corpus(...docs: SceneDoc[]): LoadedWiki {
  const wiki: LoadedWiki = {
    rootDir: ".",
    configExists: true,
    config: WikiConfigSchema.parse({ name: "library" }),
    scenes: new Map(docs.map((doc) => [doc.id, doc])),
    domains: new Map(),
    reverseDependencies: new Map(),
    parseErrors: [],
  };
  for (const { domainId, id, frontmatter } of docs) {
    for (const dep of frontmatter.dependsOn)
      wiki.reverseDependencies.set(dep, [...(wiki.reverseDependencies.get(dep) ?? []), id]);
    if (!wiki.domains.has(domainId))
      wiki.domains.set(domainId, {
        domainId,
        relativePath: "",
        filePath: "",
        frontmatter: {
          schema: "domain-index/v1",
          domainId,
          title: domainId,
          aliases: [],
          summary: "domain",
          maintainers: ["editor"],
        },
        content: "",
        raw: "",
        headings: [],
        isInfrastructureDomain: false,
        sceneIds: [],
      });
    wiki.domains.get(domainId)!.sceneIds.push(id);
  }
  return wiki;
}
