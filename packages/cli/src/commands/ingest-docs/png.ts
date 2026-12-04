import { crc32, deflateSync } from "node:zlib";

export interface Raster {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
  kind?: number;
}

export function rasterLayout({ width, height, data, kind }: Raster) {
  const pixels = width * height;
  const packedStride = Math.ceil(width / 8);
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0) || !data.length) return;
  if (kind === 1 && data.length === packedStride * height) return { channels: 1, packed: true };
  if (data.length === pixels * 3) return { channels: 3, packed: false };
  if (data.length === pixels * 4) return { channels: 4, packed: false };
  if (data.length === pixels) return { channels: 1, packed: false };
  if (data.length === packedStride * height) return { channels: 1, packed: true };
}

export function isRaster(value: unknown): value is Raster {
  return (
    typeof value === "object" &&
    value !== null &&
    "width" in value &&
    typeof value.width === "number" &&
    "height" in value &&
    typeof value.height === "number" &&
    "data" in value &&
    (value.data instanceof Uint8Array || value.data instanceof Uint8ClampedArray) &&
    (!("kind" in value) || typeof value.kind === "number") &&
    !!rasterLayout({
      width: value.width,
      height: value.height,
      data: value.data,
      kind: "kind" in value && typeof value.kind === "number" ? value.kind : undefined,
    })
  );
}

function chunk(type: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(type, 4, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

export function encodePng(image: Raster): Buffer {
  const format = rasterLayout(image);
  if (!format) throw new Error("Invalid raster dimensions or pixel buffer length");
  const { width, height, data } = image;
  const { channels, packed } = format;
  const stride = width * channels;
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const offset = y * (stride + 1) + 1;
    if (packed) {
      const start = y * Math.ceil(width / 8);
      for (let x = 0; x < width; x++)
        rows[offset + x] = (data[start + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 255 : 0;
    } else rows.set(data.subarray(y * stride, (y + 1) * stride), offset);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
