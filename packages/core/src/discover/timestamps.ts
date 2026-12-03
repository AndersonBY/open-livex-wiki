// Keep the timestamp surface separate from its qualifier for the lexical query group.
// Look ahead for a suffix so the same UTC label can also precede the next timestamp.
const timestamp =
  /\b(?:(utc|gmt|local)[ \t]+)?((\d{4})-(\d{2})-(\d{2})[T \t]+(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+\-\u2212]\d{2}:?\d{2})?)(?![\w:]|\.\d|[+\-\u2212]\d)(?=([ \t]+(?:utc|gmt)\b)?)/gi;

export const containsDate = (text: string) => /\d{4}-\d{2}-\d{2}/.test(text);

export function explicitInstants(text: string): { surface: string; key: string }[] {
  const results: { surface: string; key: string }[] = [];
  if (!containsDate(text)) return results;
  for (const [, prefix, surface, y, m, d, h, min, sec, fraction, zone, suffix] of text.matchAll(
    timestamp,
  )) {
    if (!zone && (prefix?.toLowerCase() === "local" || !(prefix || suffix))) continue;
    const year = Number(y),
      month = Number(m),
      day = Number(d);
    const hour = Number(h),
      minute = Number(min),
      second = Number(sec ?? 0);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60)
      continue;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCDate() !== day) continue;
    let offset = 0;
    if (zone && zone.toLowerCase() !== "z") {
      const hours = Number(zone.slice(1, 3)),
        minutes = Number(zone.slice(-2));
      if (hours > 23 || minutes > 59) continue;
      offset = (zone[0] === "+" ? 1 : -1) * (hours * 60 + minutes);
    }
    date.setUTCMinutes(hour * 60 + minute - offset);
    const utcMinute = date.toISOString().slice(0, -8).toLowerCase();
    const frac = fraction?.replace(/0+$/, "");
    const seconds =
      second || frac ? `:${String(second).padStart(2, "0")}${frac ? `.${frac}` : ""}` : "";
    results.push({
      surface: surface!
        .toLowerCase()
        .replace(/[ \t]+/g, " ")
        .replace("\u2212", "-"),
      key: `utc@${utcMinute}${seconds}z`,
    });
  }
  return results;
}
