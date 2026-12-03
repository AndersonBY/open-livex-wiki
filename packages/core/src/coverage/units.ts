// One left-to-right scan consumes the longest unit at each position in either language.
const units: Record<string, string> = {
  mwh: "mwh|megawatt[- ]hours?|兆瓦时",
  kwh: "kwh|kilowatt[- ]hours?|千瓦时",
  gwh: "gwh|gigawatt[- ]hours?|吉瓦时",
  twh: "twh|terawatt[- ]hours?|太瓦时",
  wh: "wh|watt[- ]hours?|瓦时",
  mw: "mw|megawatts?|兆瓦",
  kw: "kw|kilowatts?|千瓦",
  gw: "gw|gigawatts?|吉瓦",
  tw: "tw|terawatts?|太瓦",
  percentage_points: "percentage[- ]points?|pct\\.?\\s*pts?\\.?|pp|百分点",
  percent: "%|percent(?:age)?(?!\\s*[- ]?points?)|pct\\.?(?!\\s*pts?)|百分比",
  usd: "usd|us\\$|美元",
  eur: "eur|€|欧元",
  cny: "cny|rmb|人民币",
  tonne: "tonnes?|metric tons?|吨",
  km: "km|kilometers?|kilometres?|公里|千米",
  kg: "kg|kilograms?|千克|公斤",
  hz: "hz",
  khz: "khz",
  mhz: "mhz",
  ghz: "ghz",
  gbp: "gbp|£|英镑",
  jpy: "jpy|¥|日元",
  m3: "m3|cubic[- ](?:metre|meter)s?|cu\\.?\\s*m|立方米",
  m2: "m2|square[- ](?:metre|meter)s?|sq\\.?\\s*m|平方米",
  liter: "lit(?:re|er)s?|公升",
  second: "seconds?|secs?|秒",
  minute: "minutes?|mins?|分钟",
  hour: "hours?|hrs?|小时",
  day: "days?",
  trip: "trips?|人次|趟次|乘次",
};

const concepts: Record<string, string> = {
  net_generation: "net generation|净发电量|净发电",
  nameplate_rating:
    "nameplate rating|nameplate capacity|installed capacity|rated capacity|装机容量|装机额定值|额定容量",
  annual_output: "annual output|annual generation|全年发电量|年发电量|年产量",
  revenue: "revenue|营收|营业收入",
  cost: "cost|成本|费用",
  emissions: "emissions|排放量|排放",
  throughput: "throughput|吞吐量",
  ridership: "ridership|客流量|客运量",
  budget: "budget|预算",
};

function vocabularyPattern(entries: Record<string, string>) {
  return Object.entries(entries)
    .map(([key, values]) => {
      const [latin, ...forms] = values.split(/\|(?=\p{Script=Han})/u);
      forms.unshift(`(?<![a-z0-9])(?:${latin})(?![a-z0-9])`);
      return `(?<${key}>${forms.join("|")})`;
    })
    .join("|");
}

const negation = String.raw`(?:\b(?:not|excluding|except|without|rather\s+than|instead\s+of)\s+(?:in\s+)?|(?:而不是|而非|不是|不含|非)\s*)`;
const unitPattern = vocabularyPattern(units);
const metricPattern = vocabularyPattern(concepts);
const unitRegex = new RegExp(`(?<negated>${negation})?(?:${unitPattern})`, "gi");
const metricRegex = new RegExp(metricPattern, "gi");
const excludedMetricRegex = new RegExp(`${negation}(?:${metricPattern})`, "gi");

function keys(text: string, regex: RegExp): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(regex))
    for (const [key, value] of Object.entries(match.groups!))
      if (value !== undefined) found.add(key);
  return [...found];
}

function normalizeUnitText(text: string): string {
  return text
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (digit) => String("⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(digit)))
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, "-")
    .replace(/[⁄∕]/g, "/");
}

const denominatorAliases = {
  h: "h hr hrs hour hours 小时",
  s: "s sec secs second seconds 秒",
  min: "min mins minute minutes 分钟",
  d: "d day days 天",
  yr: "yr yrs year years 年",
  capita: "person persons people capita 人",
  visit: "visit visits 人次",
  resident: "resident residents 居民",
  trip: "trip trips 趟次 乘次",
  unit: "unit units",
  km: "km",
  m2: "m2",
  m3: "m3",
  kg: "kg",
  tonne: "tonne tonnes",
};
const denominators = new Map(
  Object.entries(denominatorAliases).flatMap(([key, forms]) =>
    forms.split(" ").map((form) => [form, key] as const),
  ),
);

function normalizeRateDenominator(raw: string): string {
  const lower = raw.toLowerCase();
  return (
    denominators.get(lower) ??
    (/^[a-z]{3,}s$/.test(lower) && !/(?:ss|us)$/.test(lower) ? lower.slice(0, -1) : lower)
  );
}

const denominatorSymbol =
  /^(?:h|hrs?|mins?|s|secs?|d|yrs?|km|m[23]|kg|[kmgt]?wh?|[kmg]?hz|usd|eur|cny|gbp|jpy)$/i;

function rateSuffix(text: string): RegExpExecArray | null {
  const per = /^[ \t]+per[ \t]+(?:(?:a|an|each)[ \t]+)?([a-z][a-z0-9-]{0,18})(?![\w-])/i.exec(text);
  if (per && (per[1] === per[1]!.toLowerCase() || denominatorSymbol.test(per[1]!))) return per;
  const slash = /^[ \t]*\/[ \t]*([A-Za-z0-9\u4e00-\u9fff]{1,18})(?![A-Za-z0-9_])/.exec(text);
  if (slash && (!/\s/.test(slash[0]) || denominators.has(normalizeRateDenominator(slash[1]!))))
    return slash;
  return /^[ \t]*每[ \t]*(人次|居民|人|户|小时|分钟|秒|天|年|公里|千米|平方米|立方米)/.exec(text);
}

function* scanUnits(text: string) {
  const scanner = new RegExp(unitRegex);
  for (let match = scanner.exec(text); match; match = scanner.exec(text)) {
    const base = Object.keys(units).find((key) => match.groups![key] !== undefined)!;
    const suffix = rateSuffix(text.slice(scanner.lastIndex));
    scanner.lastIndex += suffix?.[0].length ?? 0;
    yield {
      key: suffix ? `${base}/${normalizeRateDenominator(suffix[1]!)}` : base,
      start: match.index,
      end: scanner.lastIndex,
      excluded: !!match.groups!.negated,
    };
  }
}

export function extractCanonicalUnits(text: string): string[] {
  return [...new Set(Array.from(scanUnits(normalizeUnitText(text)), (unit) => unit.key))];
}

export function stripUnitTerms(input: string): string {
  const text = normalizeUnitText(input);
  let cleaned = "";
  let end = 0;
  for (const unit of scanUnits(text)) {
    cleaned += `${text.slice(end, unit.start)} `;
    end = unit.end;
  }
  return cleaned + text.slice(end);
}

export function parseUnitConstraints(texts: readonly string[]) {
  const positive = new Set<string>();
  const excludedUnits = new Set<string>();
  const cleanedTexts = texts.map((input) => {
    const text = normalizeUnitText(input);
    let cleaned = "";
    let end = 0;
    for (const unit of scanUnits(text)) {
      if (!unit.excluded) {
        positive.add(unit.key);
        continue;
      }
      excludedUnits.add(unit.key);
      cleaned += `${text.slice(end, unit.start)} `;
      end = unit.end;
    }
    return (cleaned + text.slice(end)).replace(excludedMetricRegex, " ");
  });
  const requiredUnits = [...positive].filter((unit) => !excludedUnits.has(unit));
  return { requiredUnits, excludedUnits: [...excludedUnits], cleanedTexts };
}

export function extractMetricConcepts(text: string): string[] {
  return keys(text.replace(excludedMetricRegex, " "), metricRegex);
}

export function stripMetricTerms(text: string): string {
  return text.replace(metricRegex, " ");
}
