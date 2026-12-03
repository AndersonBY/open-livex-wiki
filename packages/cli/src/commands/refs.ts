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
const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((s) => typeof s === "string");
async function readCitations(raw: string) {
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
  const allowedSceneIds =
    parsed && typeof parsed === "object" && "allowedSceneIds" in parsed
      ? parsed.allowedSceneIds
      : undefined;
  const requiredSceneGroups =
    parsed && typeof parsed === "object" && "requiredSceneGroups" in parsed
      ? parsed.requiredSceneGroups
      : undefined;
  if (allowedSceneIds !== undefined && !stringList(allowedSceneIds))
    throw new Error("Expected allowedSceneIds to be a string array.");
  if (
    requiredSceneGroups !== undefined &&
    !(Array.isArray(requiredSceneGroups) && requiredSceneGroups.every(stringList))
  )
    throw new Error("Expected requiredSceneGroups to be an array of string arrays.");
  return { evidence: list as EvidenceCitationInput[], allowedSceneIds, requiredSceneGroups };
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
    .option("--preserve-unmarked-derived", "Keep unmarked legacy dependencies as manual")
    .option("--keep-edge <edges...>", "Keep specific directed dependencies as manual")
    .action(
      async (
        opts: CommonOptions & {
          pruneUnattributed?: boolean;
          preserveUnmarkedDerived?: boolean;
          keepEdge?: string[];
          apply?: boolean;
        },
      ) => {
        const result = await migrateReferences(
          await load(opts.wiki, true),
          opts.scope,
          !!opts.pruneUnattributed,
          !!opts.apply,
          { preserveUnmarkedDerived: opts.preserveUnmarkedDerived, keepEdges: opts.keepEdge },
        );
        if (opts.json) writeJson(ctx.io, result);
        else {
          writeLine(
            ctx.io,
            `${result.applied ? "Applied" : "Planned"} updates: ${result.updates.length}`,
          );
          for (const e of result.unattributedDerivedEdges)
            writeLine(ctx.io, `Unmarked derived edge: ${e.from} -> ${e.to}`);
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
      },
    );
  scoped(refs.command("trace").description("Trace shared reference codes across documents"))
    .option("--query <q>", "Seed discovery query")
    .option("--queries <queries...>", "Seed discovery subqueries")
    .option("--code <codes...>", "Reference codes")
    .option("--include-all-terminals", "Include repeated terminal copies")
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
          includeAllTerminals?: boolean;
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
          includeAllTerminals: opts.includeAllTerminals,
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
    .option("--allowed <refs...>", "Delivered scene IDs, page references or handles")
    .option(
      "--required-group <refs>",
      "Required group of comma-separated alternatives (repeatable)",
      (value: string, prior: string[][] = []) => [
        ...prior,
        value.split(",").map((ref) => ref.trim()),
      ],
    )
    .option("--no-normalize-whitespace", "Match whitespace exactly")
    .action(
      async (opts: {
        wiki?: string;
        json?: boolean;
        citations: string;
        allowed?: string[];
        requiredGroup?: string[][];
        normalizeWhitespace: boolean;
      }) => {
        const payload = await readCitations(opts.citations);
        const result = verifyEvidenceCitations(await load(opts.wiki), payload.evidence, {
          allowedSceneIds: opts.allowed ?? payload.allowedSceneIds,
          requiredSceneGroups: opts.requiredGroup ?? payload.requiredSceneGroups,
          normalizeWhitespace: opts.normalizeWhitespace,
        });
        if (opts.json) writeJson(ctx.io, result);
        else {
          writeLine(ctx.io, `${result.verifiedCount}/${result.totalCitations} citations verified`);
          for (const group of result.missingRequiredGroups)
            writeLine(ctx.io, `Missing required group: ${group.join(", ")}`);
          for (const r of result.results)
            if (!r.valid) writeLine(ctx.io, `[${r.index}] ${r.issues.join(", ")}`);
        }
        if (!result.valid) ctx.exitCode = 1;
      },
    );
}
