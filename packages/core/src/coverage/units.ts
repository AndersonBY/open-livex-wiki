import { escapeRegExp } from "../utils/regexp.js";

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
  percent: "%|percent(?:age)?|百分比",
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

function vocabularyPattern(entries: Record<string, string>, literal = false) {
  return Object.entries(entries)
    .map(([key, values]) => {
      const forms = values.split("|").map((value) => {
        if (/\p{Script=Han}/u.test(value)) return value;
        return `(?<![a-z0-9])(?:${literal ? escapeRegExp(value) : value})(?![a-z0-9])`;
      });
      return `(?<${key}>${forms.join("|")})`;
    })
    .join("|");
}

const negation = String.raw`(?:\b(?:not|excluding|except|without|rather\s+than|instead\s+of)\s+(?:in\s+)?|(?:而不是|而非|不是|不含|非)\s*)`;
const unitPattern = vocabularyPattern(units);
const metricPattern = vocabularyPattern(concepts, true);
const unitRegex = new RegExp(unitPattern, "gi");
const excludedRegex = new RegExp(`${negation}(?:${unitPattern})`, "gi");
const metricRegex = new RegExp(metricPattern, "gi");
const excludedMetricRegex = new RegExp(`${negation}(?:${metricPattern})`, "gi");

function keys(text: string, regex: RegExp): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(regex))
    for (const [key, value] of Object.entries(match.groups!))
      if (value !== undefined) found.add(key);
  return [...found];
}

export function extractCanonicalUnits(text: string): string[] {
  return keys(text, unitRegex);
}

export function stripUnitTerms(text: string): string {
  return text.replace(unitRegex, " ");
}

export function parseUnitConstraints(texts: readonly string[]) {
  const excludedUnits = new Set<string>();
  const cleanedTexts = texts.map((text) => {
    for (const key of keys(text, excludedRegex)) excludedUnits.add(key);
    return text.replace(excludedRegex, " ").replace(excludedMetricRegex, " ");
  });
  const requiredUnits = extractCanonicalUnits(cleanedTexts.join("\n")).filter(
    (unit) => !excludedUnits.has(unit),
  );
  return { requiredUnits, excludedUnits: [...excludedUnits], cleanedTexts };
}

export function extractMetricConcepts(text: string): string[] {
  return keys(text.replace(excludedMetricRegex, " "), metricRegex);
}
