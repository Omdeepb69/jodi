import { ApiError, api, type InkBatch, type Point, type Stroke } from "./api";

const PER_STROKE = 600;
const PER_BATCH = 60;
const MAX_BATCHES = 60;
export const MAX_POINTS = 8000;
export const MAX_STROKES = 1000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Everything drawn on one drawing, and the line to the server.
 *
 * Ink goes in numbered batches, one at a time. A batch is retried with the same number, so a retry
 * never doubles ink. If one still fails, it and every later batch wait for retry().
 *
 * Undo hides a stroke instead of deleting it: the server already has its ink, and finishing tells it
 * which strokes were undone.
 */
export class Pen {
  strokes: Stroke[] = [];
  points = 0;
  private hidden = new Set<number>();
  private undone: number[] = [];
  private sent: number[] = [];
  private batch = 0;
  private queue: Promise<void> = Promise.resolve();
  private held: InkBatch[] = [];
  private error: unknown = null;

  constructor(readonly drawing: string) {}

  get full() {
    return this.points >= MAX_POINTS || this.strokes.length >= MAX_STROKES;
  }

  begin(point: Point, ink: number, size: number): Stroke {
    const stroke = { i: ink, w: size, p: [point] };
    this.strokes.push(stroke);
    this.points++;
    this.undone = [];
    return stroke;
  }

  add(stroke: Stroke, point: Point) {
    stroke.p.push(point);
    this.points++;
  }

  visible(): Stroke[] {
    return this.strokes.filter((_, i) => !this.hidden.has(i));
  }

  removed(): number[] {
    return [...this.hidden].sort((a, b) => a - b);
  }

  canUndo() {
    return this.strokes.some((_, i) => !this.hidden.has(i));
  }

  canRedo() {
    return this.undone.length > 0;
  }

  undo() {
    for (let i = this.strokes.length - 1; i >= 0; i--) {
      if (!this.hidden.has(i)) {
        this.hidden.add(i);
        this.undone.push(i);
        return;
      }
    }
  }

  redo() {
    const i = this.undone.pop();
    if (i !== undefined) this.hidden.delete(i);
  }

  visiblePoints(): number {
    return this.visible().reduce((sum, stroke) => sum + stroke.p.length, 0);
  }

  flush(): Promise<void> {
    const strokes: InkBatch["strokes"] = [];
    this.strokes.forEach((stroke, s) => {
      const from = this.sent[s] ?? 0;
      if (strokes.length >= PER_BATCH || from >= stroke.p.length) return;
      const points = stroke.p.slice(from, from + PER_STROKE);
      strokes.push({ s, i: stroke.i, w: stroke.w, p: points });
      this.sent[s] = from + points.length;
    });
    if (strokes.length && this.batch < MAX_BATCHES) this.enqueue({ batch: this.batch++, strokes });
    return this.queue.then(() => {
      if (this.error) throw this.error;
    });
  }

  retry() {
    if (!this.error) return;
    const again = this.held;
    this.held = [];
    this.error = null;
    for (const body of again) this.enqueue(body);
  }

  private enqueue(body: InkBatch) {
    this.queue = this.queue.then(async () => {
      if (this.error) {
        this.held.push(body);
        return;
      }
      try {
        await this.send(body);
      } catch (error) {
        this.error = error;
        this.held.push(body);
      }
    });
  }

  private async send(body: InkBatch) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await api.ink(this.drawing, body);
      } catch (error) {
        const final = error instanceof ApiError && error.status < 500 && error.status !== 429;
        if (final || attempt >= 4) throw error;
        await wait(500 * 2 ** attempt);
      }
    }
  }
}
