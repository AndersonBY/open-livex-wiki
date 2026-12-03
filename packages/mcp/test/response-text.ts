export function extractText(result: { content: unknown }): string {
  const items = result.content as Array<{ type: string; text?: string }>;
  return items
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("\n");
}
