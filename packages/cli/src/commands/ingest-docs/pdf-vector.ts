type Bounds = [number, number, number, number];
type Matrix = [number, number, number, number, number, number];

interface GraphicsState {
  ctm: Matrix;
  fillWhite: boolean;
  strokeWhite: boolean;
  lineWidth: number;
}

function rgbWhite(args: unknown[]) {
  const value = args[0];
  if (typeof value === "string")
    return /^(?:#ffffff|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))$/i.test(value);
  const rgb = Array.isArray(value) || value instanceof Uint8Array ? value : args;
  return [1, 255].some((white) => rgb[0] === white && rgb[1] === white && rgb[2] === white);
}

function transform([a, b, c, d, e, f]: Matrix, [x, y, z, w, u, v]: number[]): Matrix {
  return [
    a * x + c * y,
    b * x + d * y,
    a * z + c * w,
    b * z + d * w,
    a * u + c * v + e,
    b * u + d * v + f,
  ];
}

function pageBounds(
  bounds: ArrayLike<number> | undefined,
  state: GraphicsState,
  strokes: boolean,
): Bounds | undefined {
  if (!bounds) return;
  const minX = bounds[0],
    minY = bounds[1],
    maxX = bounds[2],
    maxY = bounds[3];
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX < minX || maxY < minY) return;
  const pad = strokes ? state.lineWidth / 2 : 0;
  const [a, b, c, d, e, f] = state.ctm;
  const xs: number[] = [],
    ys: number[] = [];
  for (const x of [minX - pad, maxX + pad])
    for (const y of [minY - pad, maxY + pad]) {
      xs.push(a * x + c * y + e);
      ys.push(b * x + d * y + f);
    }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function hasMeaningfulVectorGraphic(
  ops: { fnArray: number[]; argsArray: unknown[][] },
  OPS: Record<string, number>,
): boolean {
  let state: GraphicsState = {
    ctm: [1, 0, 0, 1, 0, 0],
    fillWhite: false,
    strokeWhite: false,
    lineWidth: 1,
  };
  const stack: GraphicsState[] = [];
  const fills = new Set([
    OPS.fill,
    OPS.eoFill,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ]);
  const strokes = new Set([
    OPS.stroke,
    OPS.closeStroke,
    OPS.fillStroke,
    OPS.eoFillStroke,
    OPS.closeFillStroke,
    OPS.closeEOFillStroke,
  ]);
  let bounds: Bounds | undefined;
  let small2DCount = 0;
  const union: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  function point(x: number, y: number) {
    bounds = bounds
      ? [
          Math.min(bounds[0], x),
          Math.min(bounds[1], y),
          Math.max(bounds[2], x),
          Math.max(bounds[3], y),
        ]
      : [x, y, x, y];
  }
  for (const [i, fn] of ops.fnArray.entries()) {
    const args = ops.argsArray[i] ?? [];
    const n = args as number[];
    switch (fn) {
      case OPS.save:
        stack.push({ ...state });
        break;
      case OPS.restore:
        state = stack.pop() ?? state;
        break;
      case OPS.transform:
        state.ctm = transform(state.ctm, n);
        break;
      case OPS.setLineWidth:
        state.lineWidth = n[0];
        break;
      case OPS.setFillRGBColor:
        state.fillWhite = rgbWhite(args);
        break;
      case OPS.setStrokeRGBColor:
        state.strokeWhite = rgbWhite(args);
        break;
      case OPS.setFillGray:
        state.fillWhite = n[0] >= 0.99;
        break;
      case OPS.setStrokeGray:
        state.strokeWhite = n[0] >= 0.99;
        break;
      case OPS.setFillCMYKColor:
        state.fillWhite = n.every((v) => v <= 0.01);
        break;
      case OPS.setStrokeCMYKColor:
        state.strokeWhite = n.every((v) => v <= 0.01);
        break;
      case OPS.setFillColorN:
        state.fillWhite = false;
        break;
      case OPS.setStrokeColorN:
        state.strokeWhite = false;
        break;
      case OPS.shadingFill:
        return true;
      case OPS.rectangle:
        point(n[0], n[1]);
        point(n[0] + n[2], n[1] + n[3]);
        break;
      case OPS.moveTo:
      case OPS.lineTo:
      case OPS.curveTo:
      case OPS.curveTo2:
      case OPS.curveTo3:
        for (let j = 0; j < n.length; j += 2) point(n[j], n[j + 1]);
        break;
      default: {
        const bundled = fn === OPS.constructPath,
          paint = bundled ? n[0] : fn;
        const fill = fills.has(paint),
          stroke = strokes.has(paint);
        const activeStroke = stroke && !state.strokeWhite;
        const activeFill = fill && !state.fillWhite;
        if (activeFill || activeStroke) {
          const box = bundled ? (args[2] as ArrayLike<number> | undefined) : bounds;
          const projected = pageBounds(box, state, activeStroke);
          if (projected) {
            const [left, bottom, right, top] = projected;
            const width = right - left,
              height = top - bottom;
            if (width >= 8 && height >= 8 && width * height >= 128) return true;
            if (width >= 2.5 && height >= 2.5) {
              small2DCount++;
              union[0] = Math.min(union[0], left);
              union[1] = Math.min(union[1], bottom);
              union[2] = Math.max(union[2], right);
              union[3] = Math.max(union[3], top);
              const w = union[2] - union[0],
                h = union[3] - union[1];
              if (small2DCount >= 3 && w >= 24 && h >= 16 && w * h >= 600) return true;
            }
          }
        }
        if (bundled || fill || stroke || paint === OPS.endPath) bounds = undefined;
      }
    }
  }
  return false;
}
