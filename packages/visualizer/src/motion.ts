import type { GraphMotion, Activity } from './types.js';
import type { RuntimeGraph, RuntimeNode } from './model.js';

export type Transition = { start: number; duration: number };
export type Entry = Transition & { dx?: number; dy?: number };
export type Exit = { node: RuntimeNode; fade: Transition };

const duration = (ms: number | undefined, fallback: number) =>
  ms !== undefined && Number.isFinite(ms) ? Math.min(10_000, Math.max(0, ms)) : fallback;

export function timings(options?: GraphMotion) {
  return {
    enterMs: duration(options?.enterMs, 300), edgeMs: duration(options?.edgeMs, 250),
    exitMs: duration(options?.exitMs, 300), successMs: duration(options?.successMs, 500),
    errorMs: duration(options?.errorMs, 400),
  };
}
export type MotionUpdate = ReturnType<typeof timings> & { now: number; exits: Exit[] };

export const endsAt = (t?: Transition) => t ? t.start + t.duration : 0;
export const progress = (t: Transition | undefined, now: number) =>
  !t || now >= endsAt(t) ? 1 : Math.max(0, (now - t.start) / t.duration);
export const easeOut = (t: number) => 1 - (1 - t) ** 3;

// Producer clocks can be ahead of the browser. Never keep painting indefinitely
// for a future timestamp, or for a node update that doesn't draw a travelling dot.
function activityEnd(a: Activity | undefined, now: number, edge: boolean) {
  if (!a) return 0;
  const end = (at: number | undefined, ms: number) => at !== undefined && at <= now + ms ? at + ms : 0;
  return Math.max(end(a.enteredAt, 450), end(a.removedAt, 1000), end(a.completedAt, 1000),
    edge && a.highlighted ? end(a.updatedAt, 850) : 0);
}

export function repaintUntil(graph: RuntimeGraph, exits: readonly Exit[], now: number): number {
  let until = 0;
  for (const n of graph.nodes) until = Math.max(until, endsAt(n.entry), endsAt(n.flash), activityEnd(n.spec.activity, now, false));
  for (const l of graph.links) until = Math.max(until, endsAt(l.entry), activityEnd(l.spec.activity, now, true));
  for (const e of exits) until = Math.max(until, endsAt(e.fade));
  return until;
}
