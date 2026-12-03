import { inflateRawSync } from "node:zlib";

export const DOCUMENT_LIMIT = 64 * 1024 * 1024;

export function readZip(buffer: Buffer) {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50)
    throw new Error("Invalid DOCX ZIP signature");
  let end = buffer.length - 22;
  const minimum = Math.max(0, end - 65535);
  while (
    end >= minimum &&
    !(
      buffer.readUInt32LE(end) === 0x06054b50 &&
      end + 22 + buffer.readUInt16LE(end + 20) === buffer.length
    )
  )
    end--;
  if (end < minimum) throw new Error("Missing ZIP end of central directory");
  let cursor = buffer.readUInt32LE(end + 16);
  const start = cursor;
  const count = buffer.readUInt16LE(end + 10);
  const entries = new Map<
    string,
    { offset: number; method: number; size: number; compressed: number }
  >();
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50)
      throw new Error("Invalid ZIP central directory");
    const length = buffer.readUInt16LE(cursor + 28);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + length);
    const size = buffer.readUInt32LE(cursor + 24);
    total += size;
    if (total > DOCUMENT_LIMIT) throw new Error("DOCX exceeds 64 MiB uncompressed");
    if (entries.has(name)) throw new Error(`Duplicate ZIP entry: ${name}`);
    entries.set(name, {
      size,
      method: buffer.readUInt16LE(cursor + 10),
      offset: buffer.readUInt32LE(cursor + 42),
      compressed: buffer.readUInt32LE(cursor + 20),
    });
    cursor += 46 + length + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
  }
  if (cursor > end) throw new Error("Truncated ZIP directory");
  const cache = new Map<string, Buffer>();
  return {
    has: (name: string) => entries.has(name),
    read(name: string) {
      const cached = cache.get(name);
      if (cached) return cached;
      const entry = entries.get(name);
      if (!entry) throw new Error(`Missing DOCX part: ${name}`);
      const { offset, method, size, compressed } = entry;
      if (
        offset + 30 > start ||
        buffer.readUInt32LE(offset) !== 0x04034b50 ||
        buffer.readUInt16LE(offset + 8) !== method
      )
        throw new Error(`Invalid ZIP local header: ${name}`);
      const body =
        offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
      if (body + compressed > start) throw new Error(`Truncated ZIP entry: ${name}`);
      const bytes = buffer.subarray(body, body + compressed);
      if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP compression: ${method}`);
      const data =
        method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: Math.max(1, size) });
      if (data.length !== size) throw new Error(`Invalid ZIP part size: ${name}`);
      cache.set(name, data);
      return data;
    },
  };
}
