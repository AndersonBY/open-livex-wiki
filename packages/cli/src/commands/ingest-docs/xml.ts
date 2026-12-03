interface Element {
  name: string;
  attributes: Map<string, string>;
  children: Element[];
  text: string;
}

function decode(text: string) {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return text.replace(
    /&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi,
    (_, key: string) =>
      entities[key] ??
      String.fromCodePoint(
        key.startsWith("#x") ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1)),
      ),
  );
}

export function parseXml(xml: string) {
  const root: Element = { name: "", attributes: new Map(), children: [], text: "" };
  const stack = [root];
  const token =
    /<!--.*?-->|<\?.*?\?>|<!\[CDATA\[(.*?)\]\]>|<\s*(\/?)\s*([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>|([^<]+)/gsy;
  while (token.lastIndex < xml.length) {
    const match = token.exec(xml);
    if (!match) throw new Error("Malformed or unsupported DOCX XML");
    const parent = stack.at(-1)!;
    if (match[1] !== undefined) parent.text += match[1];
    else if (match[5] !== undefined) parent.text += decode(match[5]);
    else if (match[2]) {
      if (parent.name !== match[3]) throw new Error("Mismatched DOCX XML tag");
      stack.pop();
    } else if (match[3]) {
      const attrs = match[4]!;
      const child: Element = { name: match[3], attributes: new Map(), children: [], text: "" };
      for (const attr of attrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        child.attributes.set(attr[1]!, decode(attr[2] ?? attr[3]!));
      parent.children.push(child);
      if (!attrs.endsWith("/")) stack.push(child);
    }
  }
  if (stack.length !== 1) throw new Error("Unclosed DOCX XML tag");
  return root;
}

export function* descendants(root: Element): Generator<Element> {
  for (const child of root.children) {
    yield child;
    yield* descendants(child);
  }
}
