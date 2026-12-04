import { z } from "zod";
import type {
  Anchor,
  LoadedWiki,
  RouteCoverageOptions,
  RouteCoverageResult,
  RouteEvidenceRequest,
  SceneDoc,
} from "../types.js";
import { detectRequiredModalities } from "./modalities.js";
import {
  normalizePageIntervals,
  subtractIntervals,
  scenePageCount,
  type PageIntervals,
  type PageInterval,
} from "./pages.js";
import { basename, normalizeFile, sceneSourcePaths, unsafeSourcePath } from "./source-files.js";
import { extractResolvedTargets, type ResolvedCoverageTarget } from "./targets.js";
import { prepareVisualQuery } from "./visuals.js";

export const MAX_ROUTE_EVIDENCE_REQUESTS = 100;
const page = z.number().int().min(1).max(1_000_000);
const range = z
  .tuple([page, page])
  .refine(([start, end]) => start <= end, "Page range start must be <= end");
const rangeObject = z
  .strictObject({ start: page, end: page })
  .refine(({ start, end }) => start <= end, "Page range start must be <= end");
export const RouteEvidenceRequestSchema = z
  .strictObject({
    source: z
      .string()
      .min(1)
      .optional()
      .describe("Exact relative document path or filename mentioned by the user"),
    sceneId: z.string().min(1).optional().describe("Canonical domainId/sceneId from the catalog"),
    target: z.string().min(1).optional().describe("Non-file entity or report edition designator"),
    pages: z
      .array(z.union([page, range, rangeObject]))
      .optional()
      .describe("Physical 1-based page numbers or closed [start, end] or {start, end} ranges"),
    everyPage: z
      .boolean()
      .optional()
      .describe("Require every selected page, or pages 1..pageCount when pages are omitted"),
    modalities: z
      .array(z.enum(["figure", "table", "section", "code"]))
      .optional()
      .describe("Required evidence modalities for this item"),
    visualHint: z
      .string()
      .min(1)
      .optional()
      .describe("Figure, table or section qualifier, such as a chart title or unit"),
  })
  .refine(
    (req) => Boolean(req.sceneId?.trim() || req.source?.trim() || req.target?.trim()),
    "Each request must specify a non-empty source, sceneId, or target",
  );

function sourceCatalog(scenes: readonly SceneDoc[]) {
  const catalog = new Map<string, { display: string; scenes: Set<SceneDoc> }>();
  for (const scene of scenes) {
    for (const path of sceneSourcePaths(scene)) {
      const key = normalizeFile(path);
      let entry = catalog.get(key);
      if (!entry) {
        entry = {
          display: path.trim().replaceAll("\\", "/").replace(/^\.\//, ""),
          scenes: new Set(),
        };
        catalog.set(key, entry);
      }
      entry.scenes.add(scene);
    }
  }
  return catalog;
}

function bindSource(raw: string, catalog: ReturnType<typeof sourceCatalog>) {
  const file = normalizeFile(raw);
  const keys =
    !file || unsafeSourcePath.test(file)
      ? []
      : catalog.has(file)
        ? [file]
        : [...catalog.keys()].filter((key) =>
            file.includes("/") ? key.endsWith("/" + file) : basename(key) === file,
          );
  const entry = keys.length === 1 ? catalog.get(keys[0]!) : undefined;
  return {
    path: entry && keys[0],
    scenes: [...(entry?.scenes ?? [])],
    ambiguous: keys.length > 1 ? keys.map((key) => catalog.get(key)!.display).sort() : undefined,
  };
}

function requestPages(req: RouteEvidenceRequest) {
  const pages: PageInterval[] = [];
  const requiredPages: PageInterval[] = [];
  for (const p of req.pages ?? []) {
    const interval: PageInterval =
      typeof p === "number" ? [p, p] : "start" in p ? [p.start, p.end] : p;
    pages.push(interval);
    if (req.everyPage ?? typeof p === "number") requiredPages.push(interval);
  }
  return {
    pages: normalizePageIntervals(pages),
    requiredPages: normalizePageIntervals(requiredPages),
    allPagesRequired: req.everyPage === true && !pages.length,
  };
}

export function prepareRequests(
  wiki: LoadedWiki,
  options: RouteCoverageOptions,
  input: readonly RouteEvidenceRequest[],
) {
  const requests = RouteEvidenceRequestSchema.array().max(MAX_ROUTE_EVIDENCE_REQUESTS).parse(input);
  const catalog = sourceCatalog(
    requests.some((r) => r.source && !r.sceneId?.trim())
      ? [...wiki.scenes.values()].filter(
          (s) => !options.domainId || s.domainId === options.domainId,
        )
      : [],
  );
  return requests.map((req) => {
    const sceneId = req.sceneId?.trim();
    const source = req.source?.trim() ? req.source : undefined;
    const label = sceneId || source || req.target!.trim();
    const scene = sceneId ? wiki.scenes.get(sceneId) : undefined;
    const direct =
      scene && (!options.domainId || scene.domainId === options.domainId) ? [scene] : [];
    const file = source ? bindSource(source, sceneId ? sourceCatalog(direct) : catalog) : undefined;
    const hint = req.visualHint?.trim();
    const visual = prepareVisualQuery(hint ? [hint] : [], []);
    if (hint) {
      visual.strict = true;
      if (!visual.hasVisualIntent) {
        visual.scopeTokens = [hint];
        visual.hasVisualIntent = true;
      }
    }
    const modalities = [
      ...new Set([
        ...(options.requireModality ?? []),
        ...(req.modalities ?? []),
        ...visual.names.map((name) => name.kind),
        ...(!req.modalities?.length && !options.requireModality?.length && options.query
          ? detectRequiredModalities([options.query])
          : []),
      ]),
    ];
    const target: ResolvedCoverageTarget =
      sceneId || file
        ? {
            label,
            normalizedTerms: [],
            designatorVariants: [],
            sourceFile: !!file,
            exactSourcePath: !!file,
            resolvedSourcePath: file?.path,
          }
        : extractResolvedTargets(
            wiki,
            [],
            [label],
            modalities.some((m) => m === "figure" || m === "table"),
            options.domainId,
          )[0]!;
    return {
      target,
      scenes: sceneId ? direct : file?.scenes,
      source,
      file,
      visual,
      hint,
      modalities,
      pages: requestPages(req),
      query: [req.source, sceneId, req.target, req.visualHint].filter(Boolean).join(" "),
    };
  });
}

export type PreparedRequest = ReturnType<typeof prepareRequests>[number];

export function matchesSectionHint(anchor: Anchor, hint?: string) {
  return (
    !hint ||
    [anchor.sectionTitle, anchor.caption, anchor.scopeNote, anchor.symbol].some((field) =>
      field?.toLowerCase().includes(hint.toLowerCase()),
    )
  );
}

export function coversRequiredPages(
  request: PreparedRequest,
  scenePages: PageIntervals,
  witnesses: Anchor[],
) {
  const required = request.pages.allPagesRequired ? scenePages : request.pages.requiredPages;
  return (
    witnesses.length > 0 &&
    (!request.pages.allPagesRequired || required.length > 0) &&
    !subtractIntervals(
      required,
      normalizePageIntervals(witnesses.flatMap((a) => (a.pageRange ? [a.pageRange] : []))),
    ).length
  );
}

export function requestPagesAvailable(
  request: PreparedRequest,
  scene: SceneDoc,
  selected: PageIntervals,
) {
  const count = scenePageCount(scene, request.target);
  if (!count || !selected.length) return false;
  const required = request.pages.allPagesRequired ? selected : request.pages.requiredPages;
  return required.length
    ? required.every(([, end]) => end <= count)
    : selected.some(([start]) => start <= count);
}

export function combineRequestResults(
  results: RouteCoverageResult[],
  topK: number,
): RouteCoverageResult {
  const union = (items: string[]) => [...new Set(items)];
  const coveredTargets = results.flatMap((r) => r.coveredTargets);
  const missingTargets = results.flatMap((r) => r.missingTargets);
  const ambiguousSources = Object.fromEntries(
    results.flatMap((r) => Object.entries(r.ambiguousSources ?? {})),
  );
  const requiredModalities = union(results.flatMap((r) => r.requiredModalities));
  const missingModalities = union(results.flatMap((r) => r.missingModalities));
  const reasons = union(
    results.filter((r) => r.decision === "escalate_to_agent").flatMap((r) => r.reasons),
  );
  const decision = reasons.length ? "escalate_to_agent" : "fast_path";
  if (!reasons.length)
    reasons.push(
      `Fast-path verified: ${coveredTargets.length}/${results.length} requests covered.`,
    );
  return {
    resolutionMode: "structured_requests",
    decision,
    reasons,
    coveredTargets,
    missingTargets,
    coverageRatio: Number((coveredTargets.length / results.length).toFixed(4)),
    ...(Object.keys(ambiguousSources).length && { ambiguousSources }),
    ...(results.some((r) => r.requiresLivePixelInspection) && {
      requiresLivePixelInspection: true,
    }),
    requiredModalities,
    missingModalities,
    satisfiedModalities: requiredModalities.filter((m) => !missingModalities.includes(m)),
    lowConfidenceScenes: union(results.flatMap((r) => r.lowConfidenceScenes)),
    pendingConfirmationScenes: union(results.flatMap((r) => r.pendingConfirmationScenes)),
    matchedScenes: [
      ...new Map(results.flatMap((r) => r.matchedScenes.map((s) => [s.id, s] as const))).values(),
    ].slice(0, topK),
    evidenceHandles: [
      ...new Map(
        results.flatMap((r) => r.evidenceHandles.map((h) => [h.handle, h] as const)),
      ).values(),
    ],
  };
}
