import { readFile } from "node:fs/promises";
import { type Command, Option, InvalidArgumentError } from "commander";
import {
  auditReferenceProvenance,
  loadWiki,
  traceReferences,
  verifyEvidenceCitations,
  type EvidenceCitationInput,
  type ReferenceScopeMode,
} from "@open-livex-wiki/core";
import { type CliContext, writeJson, writeLine } from "../io.js";
import { resolveCliWikiAndRepos } from "../repo-utils.js";
import { migrateReferences } from "./ingest-docs/reference-sync.js";

interface CommonOptions {
  wiki?: string;
  scope: ReferenceScopeMode;
  json?: boolean;
}
async function load(wiki?: string, strict = false) {
  const { wikiDir } = await resolveCliWikiAndRepos({ wiki });
  return loadWiki(wikiDir, { strict });
}
function positiveInt(raw: string) {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new InvalidArgumentError("Expected a positive integer.");
  return n;
}
async function readCitations(raw: string): Promise<EvidenceCitationInput[]> {
  const text = /^[\s]*[[{]/.test(raw) ? raw : await readFile(raw, "utf8");
  const parsed: unknown = JSON.parse(text);
  const list =
    parsed && typeof parsed === "object" && "evidence" in parsed ? parsed.evidence : parsed;
  if (
    !Array.isArray(list) ||
    !list.every(
      (x: unknown) =>
        x &&
        typeof x === "object" &&
        !Array.isArray(x) &&
        Object.entries(x).every(
          ([key, v]) =>
            !["ref", "sceneId", "handle", "quote"].includes(key) || typeof v === "string",
        ),
    )
  )
    throw new Error("Expected a citation array or an object with an evidence array of citations.");
  return list;
}

export function registerReferenceCommands(program: Command, ctx: CliContext) {
  const refs = program
    .command("refs")
    .description("Inspect, migrate, and trace document references");
  const common = (cmd: Command) =>
    cmd.option("-w, --wiki <dir>", "Wiki directory").option("--json", "Output JSON");
  const scoped = (cmd: Command) =>
    common(cmd).addOption(
      new Option("--scope <mode>", "Reference namespace policy")
        .choices(["auto", "series-year", "global"])
        .default("auto"),
    );
  scoped(refs.command("audit").description("Audit provenance of stored dependencies")).action(
    async (opts: CommonOptions) => {
      const result = auditReferenceProvenance(await load(opts.wiki), { scopeMode: opts.scope });
      if (opts.json) writeJson(ctx.io, result);
      else
        for (const [key, count] of Object.entries(result.summary))
          writeLine(ctx.io, `${key} ${count}`);
    },
  );
  scoped(
    refs.command("migrate").description("Reconstruct generated dependencies (dry run by default)"),
  )
    .option("--apply", "Write planned changes")
    .option("--prune-unattributed", "Remove legacy edges without current reference evidence")
    .action(async (opts: CommonOptions & { pruneUnattributed?: boolean; apply?: boolean }) => {
      const result = await migrateReferences(
        await load(opts.wiki, true),
        opts.scope,
        !!opts.pruneUnattributed,
        !!opts.apply,
      );
      if (opts.json) writeJson(ctx.io, result);
      else {
        writeLine(
          ctx.io,
          `${result.applied ? "Applied" : "Planned"} updates: ${result.updates.length}`,
        );
        for (const u of result.updates)
          writeLine(
            ctx.io,
            u.id +
              " -> " +
              u.dependsOn.join(", ") +
              " (automatic: " +
              u.autoDependsOn.join(", ") +
              ")",
          );
      }
    });
  scoped(refs.command("trace").description("Trace shared reference codes across documents"))
    .option("--query <q>", "Seed discovery query")
    .option("--queries <queries...>", "Seed discovery subqueries")
    .option("--code <codes...>", "Reference codes")
    .option("--seed <sceneIds...>", "Starting scenes")
    .option("-d, --domain <domainId>", "Domain for seed discovery")
    .option("--steps <n>", "Maximum hops", positiveInt)
    .option("--limit <n>", "Maximum scenes", positiveInt)
    .action(
      async (
        opts: CommonOptions & {
          query?: string;
          queries?: string[];
          code?: string[];
          seed?: string[];
          domain?: string;
          steps?: number;
          limit?: number;
        },
      ) => {
        const result = traceReferences(await load(opts.wiki), {
          query: opts.query,
          queries: opts.queries,
          codes: opts.code,
          seedSceneIds: opts.seed,
          domainId: opts.domain,
          maxSteps: opts.steps,
          limit: opts.limit,
          scopeMode: opts.scope,
        });
        if (opts.json) writeJson(ctx.io, result);
        else for (const scene of result.scenes) writeLine(ctx.io, `${scene.id}  ${scene.title}`);
      },
    );

  common(
    program
      .command("verify-citations")
      .description("Check delivered evidence references and verbatim quotes"),
  )
    .requiredOption("-c, --citations <jsonOrPath>", "Citation JSON or JSON file")
    .option("--allowed <refs...>", "Delivered scene or page IDs")
    .option("--no-normalize-whitespace", "Match whitespace exactly")
    .action(
      async (opts: {
        wiki?: string;
        json?: boolean;
        citations: string;
        allowed?: string[];
        normalizeWhitespace: boolean;
      }) => {
        const result = verifyEvidenceCitations(
          await load(opts.wiki),
          await readCitations(opts.citations),
          { allowedSceneIds: opts.allowed, normalizeWhitespace: opts.normalizeWhitespace },
        );
        if (opts.json) writeJson(ctx.io, result);
        else {
          writeLine(ctx.io, `${result.verifiedCount}/${result.totalCitations} citations verified`);
          for (const r of result.results)
            if (!r.valid) writeLine(ctx.io, `[${r.index}] ${r.issues.join(", ")}`);
        }
        if (!result.valid) ctx.exitCode = 1;
      },
    );
}
