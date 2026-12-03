import { extractCanonicalUnits } from "./units.js";

export interface VisualFacets {
  statuses: string[];
  inclusions: string[];
  periods: string[];
  statistics: string[];
  directions: string[];
}

export const facetCategories = [
  "statuses",
  "inclusions",
  "periods",
  "statistics",
  "directions",
] as const;
type Category = (typeof facetCategories)[number];

const scopeStopwords = new Set(["the", "all", "any", "in", "figure", "chart", "table"]);
const basis =
  /\b(excluding\b\s*|net\s+of\b\s*|ex-\s*|including\b\s*|incl\b\.?\s*|gross\s+of\b\s*)([a-z][a-z0-9-]{1,15})\b|(未税|税前|含税|税后)|(不含|剔除|扣除|包含|含)\s*([\u4e00-\u9fffA-Za-z0-9]{1,8})/gi;
export const percentilePattern =
  /\b(\d{1,2})(?:st|nd|rd|th)[- ]percentile\b|\bp(\d{2})\b|(\d{1,2})\s*分位/gi;
const directionAliases: Record<string, string> = {
  northern: "north",
  southern: "south",
  eastern: "east",
  western: "west",
  weekdays: "weekday",
  weekends: "weekend",
};

// Use the same matches for the structured requirements and for removing their prose spans.
export function parseVisualFacets(text: string, forAnchor = false) {
  const facets: VisualFacets = {
    statuses: [],
    inclusions: [],
    periods: [],
    statistics: [],
    directions: [],
  };
  let remainder = text;
  function take(
    category: Category,
    pattern: RegExp,
    value: string | ((m: RegExpMatchArray) => string | undefined),
  ) {
    let stripped = "";
    let end = 0;
    for (const match of remainder.matchAll(pattern)) {
      const key = typeof value === "string" ? value : value(match);
      if (!key) continue;
      if (!facets[category].includes(key)) facets[category].push(key);
      // Directional words also identify the geographic or segment scope after a visual marker.
      stripped +=
        remainder.slice(end, match.index) + (category === "directions" ? ` ${key} ` : " ");
      end = match.index + match[0].length;
    }
    if (end) remainder = stripped + remainder.slice(end);
  }
  take(
    "statuses",
    /\b(?:audited\s+actuals?|actuals?|audited|realized)\b|审定实绩|审计实绩|实绩|实际值|决算/gi,
    "actual",
  );
  take(
    "statuses",
    /\b(?:budget\s+forecasts?|forecasts?|budgeted|projected|projections?|estimates?|estimated|provisional)\b|预算预测|预测值?|估算|预计/gi,
    "forecast",
  );
  take("statuses", /\binitial\b|初版|初始/gi, "initial");
  take("statuses", /\brevised\b|修订/gi, "revised");
  take(
    "directions",
    /[东西南北]区/g,
    (m) =>
      ({ 东区: "east", 西区: "west", 北区: "north", 南区: "south" })[
        m[0] as "东区" | "西区" | "北区" | "南区"
      ],
  );
  take("inclusions", basis, (m) => {
    if (m[3]) return /未税|税前/.test(m[3]) ? "exclude:tax" : "include:tax";
    let object = (m[2] ?? m[5])!.toLowerCase();
    if (object === "税") object = "tax";
    if (scopeStopwords.has(object) || extractCanonicalUnits(object).length) return undefined;
    const exclude = /^(?:ex|net|不含|剔除|扣除)/i.test((m[1] ?? m[4])!);
    return `${exclude ? "exclude" : "include"}:${object}`;
  });
  // For an ignored basis object, retain the object for the unit or stopword scanner.
  remainder = remainder.replace(basis, "$2$5");
  take("periods", /\bq([1-4])\b|(?:第\s*)?([一二三四1-4])\s*季度/gi, (m) => {
    const n = (m[1] ?? m[2])!;
    return `q${"一二三四".includes(n) ? "一二三四".indexOf(n) + 1 : n}`;
  });
  take(
    "periods",
    /\bh([12])\b|\b([12])h\b|(上半年|下半年)/gi,
    (m) => `h${m[1] ?? m[2] ?? (m[3] === "上半年" ? 1 : 2)}`,
  );
  take("periods", /\bmonthly\b|月度|按月/gi, "monthly");
  take("periods", /\bquarterly\b|按季/gi, "quarterly");
  take(
    "periods",
    forAnchor
      ? /\b(?:full[- ]year|whole[- ]year|annual)\b|全年|年度/gi
      : /\b(?:full[- ]year|whole[- ]year)\b/gi,
    "full_year",
  );
  take("statistics", percentilePattern, (m) => `p${(m[1] ?? m[2] ?? m[3])!.padStart(2, "0")}`);
  take("statistics", /\bmedian\b|中位数/gi, "median");
  take("statistics", /\b(?:arithmetic\s+)?mean\b|\baverage\b|均值|平均数/gi, "mean");
  take(
    "directions",
    /\b(?:north(?:ern)?|south(?:ern)?|east(?:ern)?|west(?:ern)?|central|domestic|international|urban|rural|inbound|outbound|weekdays?|weekends?)\b/gi,
    (m) => directionAliases[m[0].toLowerCase()] ?? m[0].toLowerCase(),
  );
  return { facets, remainder };
}

export function extractVisualFacets(text: string, forAnchor = false): VisualFacets {
  return parseVisualFacets(text, forAnchor).facets;
}

export function hasAnyFacet(facets: VisualFacets): boolean {
  return facetCategories.some((category) => facets[category].length > 0);
}

export function describeFacet(category: Category, value: string): string {
  switch (category) {
    case "statuses":
      return `status ${value}`;
    case "inclusions":
      return `basis ${value.replace("exclude:", "excluding ").replace("include:", "including ")}`;
    case "periods":
      return `period ${/^[qh]\d$/.test(value) ? value.toUpperCase() : value.replace("_", " ")}`;
    case "statistics":
      return `statistic ${value}`;
    case "directions":
      return `scope ${value}`;
  }
}
