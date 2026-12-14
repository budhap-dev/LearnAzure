import type { DiagramNode, DiagramSpec, FlowStep } from '../components/Diagram';

/** Grid geometry shared by the static diagram and the animated flows drawn over it. */
export const CELL_W = 182;
export const CELL_H = 152;
export const BOX_W = 124;
export const BOX_H = 104;
export const PAD = 24;

export function center(n: DiagramNode) {
  return { cx: PAD + n.x * CELL_W + CELL_W / 2, cy: PAD + n.y * CELL_H + CELL_H / 2 };
}

/** Point on the border of node `n`'s box, in the direction of (tx, ty). */
export function anchor(n: DiagramNode, tx: number, ty: number) {
  const { cx, cy } = center(n);
  const dx = tx - cx;
  const dy = ty - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const hw = BOX_W / 2 + 4;
  const hh = BOX_H / 2 + 4;
  const scale = Math.min(hw / Math.abs(dx || 1e-6), hh / Math.abs(dy || 1e-6));
  return { x: cx + dx * scale, y: cy + dy * scale };
}

/** Rough width of a pill holding `text` at the 10.5px bold edge-label font. */
export function pillWidth(text: string): number {
  return text.length * 6.4 + 16;
}

/** Parses a ```diagram block, or says what is wrong with it. */
export function parseDiagram(source: string): DiagramSpec | { error: string } {
  try {
    const spec = JSON.parse(source) as DiagramSpec;
    if (!Array.isArray(spec.nodes) || spec.nodes.length === 0) return { error: 'A diagram needs at least one node.' };
    return spec;
  } catch (e) {
    return { error: `Diagram JSON is invalid: ${(e as Error).message}` };
  }
}

// ---------- Animated flows ----------

/** Time a packet takes to cross one edge, at 1x speed. */
export const HOP_MS = 1300;
/** Extra hold after the last step of a flow, before the next flow starts. */
export const END_HOLD_MS = 1600;

/** The node ids a step's packet passes through, from "a>b>c". Empty when the step has no route. */
export function hops(step: FlowStep): string[] {
  return step.along ? step.along.split('>').map((s) => s.trim()) : [];
}

/** How long the packet is moving in this step. */
export function travelMs(step: FlowStep): number {
  return Math.max(0, hops(step).length - 1) * HOP_MS;
}

/** Travel time plus enough time to read the caption: about 4 words a second, never under 2.6s. */
export function stepMs(step: FlowStep, isLast: boolean): number {
  const words = step.say.trim().split(/\s+/).length;
  return travelMs(step) + Math.max(2600, words * 260) + (isLast ? END_HOLD_MS : 0);
}

/** What the diagram looks like at a step: which nodes are hidden and which subtitles are replaced. */
export interface FlowState {
  hidden: Set<string>;
  subs: Record<string, string>;
}

/** Replays `show`, `hide` and `subs` from the start of the flow up to and including step `index`. */
export function flowState(spec: DiagramSpec, steps: FlowStep[], index: number): FlowState {
  const hidden = new Set(spec.nodes.filter((n) => n.hidden).map((n) => n.id));
  const subs: Record<string, string> = {};
  for (const step of steps.slice(0, index + 1)) {
    for (const id of step.show ?? []) hidden.delete(id);
    for (const id of step.hide ?? []) hidden.add(id);
    Object.assign(subs, step.subs ?? {});
  }
  return { hidden, subs };
}

/** The polyline a packet follows: one segment per hop, between the two boxes' borders. */
export function route(spec: DiagramSpec, step: FlowStep): { x: number; y: number }[][] {
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const ids = hops(step);
  const segments: { x: number; y: number }[][] = [];
  for (let i = 0; i < ids.length - 1; i++) {
    const a = byId.get(ids[i]);
    const b = byId.get(ids[i + 1]);
    if (!a || !b) continue;
    const ca = center(a);
    const cb = center(b);
    segments.push([anchor(a, cb.cx, cb.cy), anchor(b, ca.cx, ca.cy)]);
  }
  return segments;
}

/** Index of the edge joining a and b in either direction, or -1. */
export function edgeIndex(spec: DiagramSpec, a: string, b: string): number {
  return (spec.edges ?? []).findIndex((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}

/** Position along a route at `progress` (0-1), each hop taking an equal share of the time. */
export function pointOnRoute(segments: { x: number; y: number }[][], progress: number) {
  if (segments.length === 0) return null;
  const p = Math.min(1, Math.max(0, progress)) * segments.length;
  const i = Math.min(segments.length - 1, Math.floor(p));
  const local = ease(p - i);
  const [a, b] = segments[i];
  return { x: a.x + (b.x - a.x) * local, y: a.y + (b.y - a.y) * local };
}

function ease(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}
