import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseSafeYaml } from "../frontmatter.js";
import { WikiConfigSchema } from "../schemas.js";
import type { LoadWikiOptions, WikiConfig, WikiLoadParseError } from "../types.js";
import { isRealpathStrictlyInside, pathExists } from "./paths.js";

export async function loadWikiConfig(
  resolvedRoot: string,
  rootRealPath: string,
  options: LoadWikiOptions,
  parseErrors: WikiLoadParseError[],
) {
  let config: WikiConfig;
  let configExists = false;
  let configDigest: string | undefined;
  const configPath = path.join(resolvedRoot, "wiki.config.yaml");
  if (await pathExists(configPath)) {
    if (!(await isRealpathStrictlyInside(rootRealPath, configPath))) {
      const msg = `Unsafe wiki.config.yaml: realpath escapes wiki root "${resolvedRoot}" via symlink or junction`;
      if (options.strict) {
        throw new Error(msg);
      }
      parseErrors.push({
        relativePath: "wiki.config.yaml",
        filePath: configPath,
        code: "UNSAFE_SYMLINK_ESCAPE",
        message: msg,
      });
      config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
    } else {
      let isRegularConfig = false;
      try {
        isRegularConfig = (await fs.stat(configPath)).isFile();
      } catch {
        isRegularConfig = false;
      }
      if (isRegularConfig) {
        configExists = true;
        const rawConfig = await fs.readFile(configPath, "utf8");
        configDigest = createHash("sha256").update(rawConfig).digest("hex");
        try {
          const parsedYaml = parseSafeYaml(rawConfig) ?? {};
          const validated = WikiConfigSchema.safeParse(parsedYaml);
          if (!validated.success) {
            const msg = validated.error.issues
              .map((iss) => `${iss.path.join(".") || "wiki.config.yaml"}: ${iss.message}`)
              .join("; ");
            if (options.strict) {
              throw new Error(`Invalid wiki.config.yaml: ${msg}`);
            }
            parseErrors.push({
              relativePath: "wiki.config.yaml",
              filePath: configPath,
              code: "INVALID_WIKI_CONFIG",
              message: msg,
            });
            config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
          } else {
            config = validated.data;
          }
        } catch (err) {
          if (options.strict) {
            throw err;
          }
          parseErrors.push({
            relativePath: "wiki.config.yaml",
            filePath: configPath,
            code: "YAML_PARSE_ERROR",
            message: err instanceof Error ? err.message : String(err),
          });
          config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
        }
      } else {
        config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
      }
    }
  } else {
    config = WikiConfigSchema.parse({ name: path.basename(resolvedRoot) || "wiki" });
  }
  return { config, configExists, configPath, configDigest };
}
