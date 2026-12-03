import { stringifySafeYaml } from "../src/index.js";

export function makeValidSceneMarkdown(
  frontmatter: Record<string, unknown>,
  options: {
    background?: string;
    chainsMarkdown?: string;
    pending?: string;
  } = {},
): string {
  return [
    "---",
    stringifySafeYaml(frontmatter).trimEnd(),
    "---",
    "",
    "## 1. Business Background",
    "",
    options.background ?? `${String(frontmatter.title ?? "Scene")} background.`,
    "",
    "## 2. Change History",
    "",
    "- 2026-12-02: Initial version",
    "",
    "## 3. Chain Details",
    "",
    options.chainsMarkdown ?? "### Main Chain: GET /api/v1/status\n\n- L1 -> L4",
    "",
    "## 4. Pending Confirmations",
    "",
    options.pending ?? "None",
    "",
  ].join("\n");
}

export function makeValidDomainMarkdown(
  domainId: string,
  title: string,
  aliases: string[] = [],
): string {
  return [
    "---",
    "schema: domain-index/v1",
    `domainId: ${domainId}`,
    `title: ${JSON.stringify(title)}`,
    `aliases: ${JSON.stringify(aliases)}`,
    `summary: ${JSON.stringify(`${title} domain summary`)}`,
    'maintainers: ["@core-team"]',
    "---",
    "",
    "## Domain Identity & Boundaries",
    "",
    `Owns ${title}.`,
    "",
  ].join("\n");
}
