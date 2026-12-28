import type { Point, Stroke } from "./api";

export const CANVAS = 1000;
export const INKS = ["Blue", "Red", "Ink", "Green", "Marigold", "Pink"] as const;
export const SIZES = ["Fine", "Medium", "Bold"] as const;
const WIDTHS = [0.6, 1, 2];

export type Fit = (point: Point) => [number, number];

export function fitTo(strokes: Stroke[], size: number, margin = 0.08): Fit {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    for (const [x, y] of stroke.p) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX)) return () => [size / 2, size / 2];
  const span = Math.max(maxX - minX, maxY - minY) || 1;
  const scale = (size * (1 - 2 * margin)) / span;
  const offsetX = (size - (maxX - minX) * scale) / 2;
  const offsetY = (size - (maxY - minY) * scale) / 2;
  return ([x, y]) => [(x - minX) * scale + offsetX, (y - minY) * scale + offsetY];
}

export const asDrawn = (size: number): Fit => ([x, y]) => [(x / CANVAS) * size, (y / CANVAS) * size];

export function lastTime(strokes: Stroke[]): number {
  let last = 0;
  for (const stroke of strokes) for (const point of stroke.p) last = Math.max(last, point[2]);
  return last;
}

export function prepare(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const width = Math.round(canvas.clientWidth * ratio);
  if (width && (canvas.width !== width || canvas.height !== width)) {
    canvas.width = width;
    canvas.height = width;
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.lineCap = "round";
  context.lineJoin = "round";
  return context;
}

export function cssColor(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#223";
}

/** The colour of each ink in the current theme. */
export function inkColours(): string[] {
  return INKS.map((_, i) => cssColor(`--ink-${i}`));
}

export function strokeWidth(canvasWidth: number, size: number): number {
  return Math.max(1.5, (canvasWidth / 130) * (WIDTHS[size] ?? 1));
}

/** Paints every point drawn by upTo ms. `colour` forces one colour (the overlay), else each stroke's own ink. */
export function paint(
  context: CanvasRenderingContext2D,
  strokes: Stroke[],
  upTo: number,
  fit: Fit,
  colour?: string,
  colours: string[] = inkColours(),
) {
  const width = context.canvas.width;
  for (const stroke of strokes) {
    const first = stroke.p[0];
    if (!first || first[2] > upTo) continue;
    const ink = colour ?? colours[stroke.i] ?? colours[0] ?? "#223";
    context.strokeStyle = ink;
    context.fillStyle = ink;
    context.lineWidth = strokeWidth(width, stroke.w);
    const [x0, y0] = fit(first);
    const shown = stroke.p.filter((point) => point[2] <= upTo);
    if (shown.length === 1) {
      context.beginPath();
      context.arc(x0, y0, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
      continue;
    }
    context.beginPath();
    context.moveTo(x0, y0);
    for (const point of shown) {
      const [x, y] = fit(point);
      context.lineTo(x, y);
    }
    context.stroke();
  }
}

export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
