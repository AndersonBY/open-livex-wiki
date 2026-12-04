import { type Raster, isRaster } from "./png.js";
import {
  drawImage,
  fillPaths,
  multiplyAffine,
  point,
  type Point,
  type Rgb,
} from "./pdf-surface.js";

export interface PdfViewportLike {
  width: number;
  height: number;
  transform: readonly number[];
}
export interface CompositePdfPageOptions {
  viewport: PdfViewportLike;
  fnArray: readonly number[];
  argsArray: readonly unknown[][];
  ops: Record<string, number>;
  resolveRaster: (ref: unknown) => Promise<Raster | undefined>;
}

function numbers(value: unknown): readonly number[] {
  if (Array.isArray(value) && value.every((n) => typeof n === "number")) return value;
  if (
    value instanceof Float32Array ||
    value instanceof Float64Array ||
    value instanceof Int32Array ||
    value instanceof Uint8Array
  )
    return Array.from(value);
  return [];
}
function color(args: readonly unknown[]): { fillRgb: Rgb; fillAlpha: number } | undefined {
  const first = args[0];
  let coords = typeof first === "number" ? numbers(args) : numbers(first);
  let scale = 1,
    fillAlpha = 1;
  if (typeof first === "string") {
    if (first === "transparent") return { fillRgb: [0, 0, 0], fillAlpha: 0 };
    if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(first)) {
      const hex = first.length === 4 ? first.slice(1).replace(/./g, "$&$&") : first.slice(1);
      coords = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    } else {
      const css = /^rgba?\(([\d.,%\s/+-]+)\)$/i.exec(first);
      if (!css) return;
      const parts = css[1].trim().split(/[\s,/]+/);
      if (parts.length !== 3 && parts.length !== 4) return;
      coords = parts.slice(0, 3).map((s) => Number.parseFloat(s) * (s.endsWith("%") ? 2.55 : 1));
      if (parts[3])
        fillAlpha = Math.max(
          0,
          Math.min(1, Number.parseFloat(parts[3]) / (parts[3].endsWith("%") ? 100 : 1)),
        );
    }
  } else if (coords.length === 4) {
    const [c, m, y, k] = coords.map((n) => Math.max(0, Math.min(1, n)));
    coords = [c, m, y].map((n) => 255 * (1 - n) * (1 - k));
  } else if ((coords.length === 1 || coords.length === 3) && Math.max(...coords) <= 1) scale = 255;
  if (coords.length === 1) coords = [coords[0], coords[0], coords[0]];
  if (coords.length !== 3) return;
  const channel = (n: number) => Math.max(0, Math.min(255, Math.round(n * scale)));
  return { fillRgb: [channel(coords[0]), channel(coords[1]), channel(coords[2])], fillAlpha };
}

export async function compositePdfPageSurface({
  viewport,
  fnArray,
  argsArray,
  ops,
  resolveRaster,
}: CompositePdfPageOptions): Promise<Raster> {
  const width = Math.ceil(viewport.width),
    height = Math.ceil(viewport.height);
  const canvas: Raster = {
    width,
    height,
    kind: 2,
    data: new Uint8Array(width * height * 3).fill(255),
  };
  let state = {
    ctm: multiplyAffine([1, 0, 0, 1, 0, 0], viewport.transform),
    fillRgb: [0, 0, 0] as Rgb,
    fillAlpha: 1,
  };
  const stack: (typeof state)[] = [];
  let paths: Point[][] = [];
  const close = () => {
    const path = paths.at(-1);
    if (path?.length && path.at(-1) !== path[0]) path.push(path[0]);
  };
  const move = (x: number, y: number) => paths.push([point(state.ctm, x, y)]);
  const line = (x: number, y: number) => paths.at(-1)?.push(point(state.ctm, x, y));
  function curve(controls: Point[]) {
    const path = paths.at(-1),
      start = path?.at(-1);
    if (!path || !start) return;
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      let vertices = [start, ...controls];
      while (vertices.length > 1)
        vertices = vertices
          .slice(1)
          .map(([x, y], idx) => [
            vertices[idx][0] * (1 - t) + x * t,
            vertices[idx][1] * (1 - t) + y * t,
          ]);
      path.push(vertices[0]);
    }
  }
  const fills = new Set([
    ops.fill,
    ops.eoFill,
    ops.fillStroke,
    ops.eoFillStroke,
    ops.closeFillStroke,
    ops.closeEOFillStroke,
  ]);
  const evenOdd = new Set([ops.eoFill, ops.eoFillStroke, ops.closeEOFillStroke]);
  function paint(fn: number) {
    if (fills.has(fn)) fillPaths(canvas, paths, state.fillRgb, state.fillAlpha, evenOdd.has(fn));
    paths = [];
  }
  function segment(fn: number, coords: readonly number[], i: number) {
    const x = coords[i],
      y = coords[i + 1];
    if (fn === ops.moveTo) {
      move(x, y);
      return 2;
    }
    if (fn === ops.lineTo) {
      line(x, y);
      return 2;
    }
    if (fn === ops.closePath) {
      close();
      return 0;
    }
    if (fn === ops.rectangle) {
      const w = coords[i + 2],
        h = coords[i + 3];
      move(x, y);
      line(x + w, y);
      line(x + w, y + h);
      line(x, y + h);
      close();
      return 4;
    }
    if (fn === ops.curveTo) {
      curve([
        point(state.ctm, x, y),
        point(state.ctm, coords[i + 2], coords[i + 3]),
        point(state.ctm, coords[i + 4], coords[i + 5]),
      ]);
      return 6;
    }
    if (fn === ops.curveTo2 || fn === ops.curveTo3) {
      const end = point(state.ctm, coords[i + 2], coords[i + 3]),
        p = point(state.ctm, x, y);
      curve(fn === ops.curveTo2 ? [paths.at(-1)?.at(-1) ?? p, p, end] : [p, end, end]);
      return 4;
    }
    throw new Error("Unsupported PDF path segment " + fn);
  }
  const pathOps = new Set([
    ops.moveTo,
    ops.lineTo,
    ops.closePath,
    ops.rectangle,
    ops.curveTo,
    ops.curveTo2,
    ops.curveTo3,
  ]);
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i],
      args = argsArray[i] ?? [];
    if (fn === ops.save) stack.push({ ...state });
    else if (fn === ops.restore) state = stack.pop() ?? state;
    else if (fn === ops.transform) state.ctm = multiplyAffine(state.ctm, numbers(args));
    else if (fn === ops.setFillTransparent) state.fillAlpha = 0;
    else if (
      [
        ops.setFillRGBColor,
        ops.setFillGray,
        ops.setFillCMYKColor,
        ops.setFillColor,
        ops.setFillColorN,
      ].includes(fn)
    ) {
      const next = color(args);
      if (next) Object.assign(state, next);
    } else if (fn === ops.constructPath) {
      if (Array.isArray(args[0])) {
        const coords = numbers(args[1]);
        let cursor = 0;
        for (const op of numbers(args[0])) cursor += segment(op, coords, cursor);
      } else if (typeof args[0] === "number" && Array.isArray(args[1])) {
        const data = numbers(args[1][0]);
        for (let j = 0; j < data.length; ) {
          const code = data[j++];
          if (code === 0 || code === 1) {
            (code === 0 ? move : line)(data[j], data[j + 1]);
            j += 2;
          } else if (code === 2 || code === 3) {
            const controls = [
              point(state.ctm, data[j], data[j + 1]),
              point(state.ctm, data[j + 2], data[j + 3]),
            ];
            j += 4;
            if (code === 2) {
              controls.push(point(state.ctm, data[j], data[j + 1]));
              j += 2;
            }
            curve(controls);
          } else if (code === 4) close();
          else throw new Error("Unsupported PDF drawing operator " + code);
        }
        paint(args[0]);
      }
    } else if (pathOps.has(fn)) segment(fn, numbers(args), 0);
    else if (fills.has(fn) || [ops.stroke, ops.closeStroke, ops.endPath].includes(fn)) paint(fn);
    else if (fn === ops.paintSolidColorImageMask) {
      fillPaths(
        canvas,
        [
          [
            point(state.ctm, 0, 0),
            point(state.ctm, 1, 0),
            point(state.ctm, 1, 1),
            point(state.ctm, 0, 1),
          ],
        ],
        state.fillRgb,
        state.fillAlpha,
        false,
      );
    } else if (
      [
        ops.paintImageXObject,
        ops.paintInlineImageXObject,
        ops.paintImageXObjectRepeat,
        ops.paintImageMaskXObject,
        ops.paintImageMaskXObjectRepeat,
      ].includes(fn)
    ) {
      const mask = fn === ops.paintImageMaskXObject || fn === ops.paintImageMaskXObjectRepeat;
      const ref = args[0];
      const maskRef = mask && ref && typeof ref === "object" && "data" in ref ? ref : undefined;
      const raster = isRaster(ref)
        ? ref
        : ((await resolveRaster(maskRef ? maskRef.data : ref)) ??
          (maskRef && "width" in maskRef ? await resolveRaster(maskRef) : undefined));
      if (!raster) continue;
      const stencil = mask ? { rgb: state.fillRgb, alpha: state.fillAlpha } : undefined;
      if (fn === ops.paintImageXObjectRepeat || fn === ops.paintImageMaskXObjectRepeat) {
        const skewed = mask && args.length === 6;
        const positions = numbers(args[skewed ? 5 : 3]);
        for (let j = 0; j + 1 < positions.length; j += 2) {
          drawImage(
            canvas,
            raster,
            multiplyAffine(state.ctm, [
              Number(args[1]),
              skewed ? Number(args[2]) : 0,
              skewed ? Number(args[3]) : 0,
              Number(args[skewed ? 4 : 2]),
              positions[j],
              positions[j + 1],
            ]),
            stencil,
          );
        }
      } else drawImage(canvas, raster, state.ctm, stencil);
    }
  }
  return canvas;
}
