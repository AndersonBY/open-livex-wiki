import { extractDesignatorTokens } from "../discover/designators.js";
import type { Anchor, SceneDoc } from "../types.js";
import { documentExtension, normalizeFile } from "./source-files.js";
import type { ResolvedCoverageTarget } from "./targets.js";

export function matchesTarget(
  text: string,
  target: ResolvedCoverageTarget,
  designators?: ReadonlySet<string>,
): boolean {
  const lower = designators ? text : text.toLowerCase();
  if (target.sourceFile) {
    const paths = text.replaceAll("\\", "/");
    return target.literalDesignator!.test(
      normalizeFile(target.label).includes("/") ? paths : paths.replaceAll("/", " "),
    );
  }
  const year = target.sourceYear;
  if (year) return year.prefix.test(lower) && (year.year.test(lower) || lower.includes(year.short));
  if (!target.literalDesignator)
    return target.normalizedTerms.some((term) => term.length >= 2 && lower.includes(term));
  if (target.literalDesignator.test(text)) return true;
  if (!target.designatorVariants.length) return false;
  const keys = designators ?? new Set(extractDesignatorTokens(text));
  return target.designatorVariants.some((key) => keys.has(key));
}

export function sourceIdentity(scene: SceneDoc): string {
  const meta = scene.frontmatter;
  return [
    scene.id,
    scene.sceneId,
    meta.title,
    ...meta.repositories.flatMap((repo) => [repo.repo, repo.gitUrl]),
    ...(meta.sources ?? []).flatMap((source) => [source.source, source.path]),
    ...new Set(
      meta.anchors
        ?.filter((anchor) => anchor.kind === "document" || documentExtension.test(anchor.file))
        .map((anchor) => anchor.file),
    ),
  ].join("\n");
}

export function anchorMatches(anchor: Anchor, target: ResolvedCoverageTarget): boolean {
  return matchesTarget([anchor.sectionTitle, anchor.scopeNote, anchor.symbol].join("\n"), target);
}

export interface SectionScope {
  target: ResolvedCoverageTarget;
  sections: Anchor[];
}

export function aligns(anchor: Anchor, scope: SectionScope): boolean {
  return (
    scope.sections.some(
      (section) =>
        section.pageRange &&
        anchor.pageRange &&
        section.source === anchor.source &&
        section.repo === anchor.repo &&
        (section.file === anchor.file || !/\.(pdf|docx?)$/i.test(anchor.file)) &&
        anchor.pageRange[0] <= section.pageRange[1] + 1 &&
        anchor.pageRange[1] >= section.pageRange[0],
    ) || anchorMatches(anchor, scope.target)
  );
}
