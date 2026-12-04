import { type Raster, rasterLayout } from "./png.js";

export type Point = [number, number];
export type Rgb = [number, number, number];
export type Matrix = [number, number, number, number, number, number];

export function multiplyAffine(
  [a, b, c, d, e, f]: Matrix,
  [g, h, i, j, k, l]: readonly number[],
): Matrix {
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

export function point([a, b, c, d, e, f]: Matrix, x: number, y: number): Point {
  return [a * x + c * y + e, b * x + d * y + f];
}

export function fillPaths(
  canvas: Raster,
  paths: Point[][],
  rgb: Rgb,
  alpha: number,
  evenOdd: boolean,
) {
  if (alpha <= 0) return;
  const edges: { x: number; y: number; end: number; slope: number; winding: number }[] = [];
  let first = canvas.height,
    last = 0;
  for (const path of paths) {
    for (let i = 0; i < path.length; i++) {
      const a = path[i],
        b = path[(i + 1) % path.length];
      if (a[1] === b[1]) continue;
      const [low, high] = a[1] < b[1] ? [a, b] : [b, a];
      first = Math.min(first, low[1]);
      last = Math.max(last, high[1]);
      edges.push({
        x: low[0],
        y: low[1],
        end: high[1],
        slope: (high[0] - low[0]) / (high[1] - low[1]),
        winding: a === low ? 1 : -1,
      });
    }
  }
  for (
    let py = Math.max(0, Math.ceil(first - 0.5));
    py < Math.min(canvas.height, last - 0.5);
    py++
  ) {
    const y = py + 0.5;
    const hits = edges
      .filter((e) => e.y <= y && y < e.end)
      .map((e) => ({ x: e.x + (y - e.y) * e.slope, winding: e.winding }))
      .sort((a, b) => a.x - b.x);
    let winding = 0,
      start = 0;
    for (const hit of hits) {
      if (evenOdd ? winding % 2 !== 0 : winding !== 0) {
        const end = Math.min(canvas.width, Math.ceil(hit.x - 0.5));
        for (let x = Math.max(0, Math.ceil(start - 0.5)); x < end; x++) {
          const offset = (py * canvas.width + x) * 3;
          for (let c = 0; c < 3; c++)
            canvas.data[offset + c] = Math.round(
              rgb[c] * alpha + canvas.data[offset + c] * (1 - alpha),
            );
        }
      }
      winding += hit.winding;
      start = hit.x;
    }
  }
}

export function drawImage(
  canvas: Raster,
  image: Raster,
  matrix: Matrix,
  mask?: { rgb: Rgb; alpha: number },
) {
  const format = rasterLayout(image);
  if (!format) throw new Error("Invalid PDF raster");
  const { channels, packed } = format;
  const { width: w, height: h, data } = image;
  const [a, b, c, d, e, f] = matrix,
    det = a * d - b * c;
  if (!det) return;
  const corners = [
    point(matrix, 0, 0),
    point(matrix, 1, 0),
    point(matrix, 1, 1),
    point(matrix, 0, 1),
  ];
  const xs = corners.map((p) => p[0]),
    ys = corners.map((p) => p[1]);
  const left = Math.max(0, Math.floor(Math.min(...xs))),
    right = Math.min(canvas.width, Math.ceil(Math.max(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys))),
    bottom = Math.min(canvas.height, Math.ceil(Math.max(...ys)));
  const stride = Math.ceil(w / 8);
  const stencil = mask && (packed || (channels === 1 && data.length === stride * h));
  for (let py = top; py < bottom; py++)
    for (let px = left; px < right; px++) {
      const dx = px + 0.5 - e,
        dy = py + 0.5 - f;
      const u = (d * dx - c * dy) / det,
        v = (a * dy - b * dx) / det;
      if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
      const fx = Math.min(w - 1, Math.max(0, u * w - 0.5)),
        fy = Math.min(h - 1, Math.max(0, (1 - v) * h - 0.5));
      const x0 = Math.floor(fx),
        y0 = Math.floor(fy),
        tx = fx - x0,
        ty = fy - y0;
      let r = 0,
        g = 0,
        blue = 0,
        alpha = 0;
      for (let j = 0; j < 2; j++)
        for (let i = 0; i < 2; i++) {
          const weight = (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
          if (!weight) continue;
          const x = Math.min(x0 + i, w - 1),
            y = Math.min(y0 + j, h - 1),
            offset = (y * w + x) * channels;
          const gray =
            packed || stencil
              ? ((data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1) * 255
              : data[offset];
          // A PDF stencil paints its zero bits. Interpolate premultiplied samples at edges.
          const opacity = stencil
            ? (1 - gray / 255) * mask.alpha
            : channels === 4
              ? data[offset + 3] / 255
              : 1;
          const k = weight * opacity;
          alpha += k;
          r += k * (stencil ? mask.rgb[0] : gray);
          g += k * (stencil ? mask.rgb[1] : channels === 1 ? gray : data[offset + 1]);
          blue += k * (stencil ? mask.rgb[2] : channels === 1 ? gray : data[offset + 2]);
        }
      const dst = (py * canvas.width + px) * 3;
      canvas.data[dst] = Math.round(r + canvas.data[dst] * (1 - alpha));
      canvas.data[dst + 1] = Math.round(g + canvas.data[dst + 1] * (1 - alpha));
      canvas.data[dst + 2] = Math.round(blue + canvas.data[dst + 2] * (1 - alpha));
    }
}
