import { box, type RuntimeNode } from './model.js';
import { groupAlpha } from './groups.js';
import type { GraphTheme } from './theme.js';

/**
 * One transparent layer for breathing borders. The graph canvas (including text,
 * links and hit testing) can sleep between changes. A main frame always wins:
 * cancel the pending pulse and align to the actual camera after pan/zoom/drag.
 */
export class PulseLayer {
  readonly active: RuntimeNode[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private frame?: number;
  private painted = false;

  stop() {
    clearTimeout(this.timer);
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }

  render(canvas: HTMLCanvasElement, base: CanvasRenderingContext2D, theme: GraphTheme,
    dimmed: ReadonlySet<string>, selected: string | null) {
    this.stop();
    const nodes = this.active;
    if (!nodes.length) {
      // Release the backing store, particularly on high-DPI displays.
      if (this.painted) canvas.width = 0;
      this.painted = false;
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (canvas.width !== base.canvas.width) canvas.width = base.canvas.width;
    if (canvas.height !== base.canvas.height) canvas.height = base.canvas.height;
    const view = base.getTransform();
    const paint = () => {
      ctx.resetTransform();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      this.painted = true;
      ctx.setTransform(view);
      const wave = (1 + Math.sin(Date.now() * Math.PI * 2 / 1800)) / 2;
      ctx.lineWidth = 1.6 + 1.4 * wave;
      for (const n of nodes) {
        const { w, h } = box(n);
        const color = n.spec.status === 'error' ? theme.errorBright : n.spec.presentation?.accent ?? theme.nodeAccentFallback;
        ctx.strokeStyle = selected === n.id ? theme.nodeBorderSelected : color;
        ctx.globalAlpha = groupAlpha(n, dimmed) * (.1 + .8 * wave);
        ctx.beginPath();
        ctx.roundRect(n.x - w/2, n.y - h/2, w, h, n.spec.presentation?.radius ?? 10);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(n.x + w/2 - 13, n.y - h/2 + 31, 3 + wave, 0, 2 * Math.PI);
        ctx.fill();
      }
      // A slow pulse needs at most 30 fps. No React updates or simulation ticks.
      this.timer = setTimeout(() => { this.frame = requestAnimationFrame(paint); }, 1000/30);
    };
    paint();
  }
}
