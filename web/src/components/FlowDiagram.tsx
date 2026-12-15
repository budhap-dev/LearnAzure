import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Diagram, type DiagramFlow, type DiagramLive, type DiagramSpec, type FlowStep } from './Diagram';
import { BOX_H, BOX_W, center, edgeIndex, flowState, hops, pillWidth, pointOnRoute, route, stepMs, travelMs } from '../lib/diagram';

/**
 * An architecture diagram that tells stories: each flow is a list of steps in which a labelled
 * packet travels along the edges, nodes light up with a badge, and nodes appear, disappear or
 * change their subtitle. Flows play one after another on a loop while the diagram is on screen.
 * With reduced motion the diagram starts paused and steps jump rather than glide.
 */

const SPEEDS = [1, 1.5, 0.5];
/** How long an arrived packet keeps its label before shrinking to a dot, so it stops covering the box. */
const SETTLE_MS = 1400;

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function atNodes(step: FlowStep): string[] {
  if (step.at) return Array.isArray(step.at) ? step.at : [step.at];
  const path = hops(step);
  return path.length ? [path[path.length - 1]] : [];
}

/** The packet to draw this step: its own, or the last one from an earlier step parked where it arrived. */
function packetFor(flow: DiagramFlow, index: number): { step: FlowStep; parked: boolean } | null {
  const step = flow.steps[index];
  if (step.along) return { step, parked: false };
  for (let i = index - 1; i >= 0; i--) {
    const prev = flow.steps[i];
    if (prev.along) return prev.drop ? null : { step: prev, parked: true };
  }
  return null;
}

export function FlowDiagram({ spec }: { spec: DiagramSpec }) {
  const flows = useMemo(() => spec.flows ?? [], [spec.flows]);
  const [pos, setPos] = useState({ flow: 0, step: 0 });
  const [playing, setPlaying] = useState(() => !prefersReducedMotion());
  const [speedIdx, setSpeedIdx] = useState(0);
  const [onScreen, setOnScreen] = useState(false);
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || !document.hidden);
  // With reduced motion the first step starts where its packet arrives, like every later step.
  const [arrived, setArrived] = useState(() => prefersReducedMotion() || travelMs(flows[0].steps[0]) === 0);

  const elapsed = useRef(prefersReducedMotion() ? travelMs(flows[0].steps[0]) : 0);
  const figureRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** Pixels per drawing unit while the view follows a packet whose route is wider than the screen, else 0. */
  const followScale = useRef(0);
  const packetRef = useRef<SVGGElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);

  const flow = flows[pos.flow];
  const step = flow.steps[pos.step];
  const isLast = pos.step === flow.steps.length - 1;
  const duration = stepMs(step, isLast);
  const travel = travelMs(step);
  const speed = SPEEDS[speedIdx];

  const packet = useMemo(() => packetFor(flow, pos.step), [flow, pos.step]);
  const segments = useMemo(() => (packet ? route(spec, packet.step) : []), [spec, packet]);

  /** Moves to a step. Paused with reduced motion, the packet jumps straight to where it arrives. */
  const goTo = useCallback(
    (flowIndex: number, stepIndex: number) => {
      const target = flows[flowIndex].steps[stepIndex];
      const jump = !playing && prefersReducedMotion();
      elapsed.current = jump ? travelMs(target) : 0;
      setArrived(jump || travelMs(target) === 0);
      setPos({ flow: flowIndex, step: stepIndex });
    },
    [flows, playing],
  );

  const next = useCallback(() => {
    if (pos.step < flow.steps.length - 1) goTo(pos.flow, pos.step + 1);
    else goTo((pos.flow + 1) % flows.length, 0);
  }, [pos, flow, flows, goTo]);

  const prev = useCallback(() => {
    if (pos.step > 0) goTo(pos.flow, pos.step - 1);
    else {
      const f = (pos.flow - 1 + flows.length) % flows.length;
      goTo(f, flows[f].steps.length - 1);
    }
  }, [pos, flows, goTo]);

  /** Puts the packet and the step progress bar where the clock says they are. */
  const place = useCallback(() => {
    const g = packetRef.current;
    if (g) {
      const progress = !packet || packet.parked || travel === 0 ? 1 : elapsed.current / travel;
      const p = pointOnRoute(segments, progress);
      if (p) g.setAttribute('transform', `translate(${p.x} ${p.y})`);
      const box = scrollRef.current;
      if (p && box && followScale.current && progress < 1) {
        const target = p.x * followScale.current - box.clientWidth / 2;
        box.scrollLeft += (target - box.scrollLeft) * 0.12;
      }
      g.classList.toggle('settled', !!packet?.parked || elapsed.current >= travel + SETTLE_MS);
    }
    if (barRef.current) barRef.current.style.width = `${Math.min(100, (elapsed.current / duration) * 100)}%`;
  }, [packet, segments, travel, duration]);

  useLayoutEffect(place);

  // The clock: runs while playing, or while a packet is still travelling after a manual step,
  // and only while the diagram is on screen and the tab is visible.
  useEffect(() => {
    const running = (playing || !arrived) && onScreen && pageVisible;
    if (!running) return;
    let last = performance.now();
    let raf = 0;
    let arrivedNow = arrived;
    const tick = (now: number) => {
      elapsed.current += (now - last) * speed;
      last = now;
      place();
      if (!arrivedNow && elapsed.current >= travel) {
        arrivedNow = true;
        setArrived(true);
      }
      if (playing && elapsed.current >= duration) {
        next();
        return;
      }
      if (!playing && arrivedNow && elapsed.current >= travel + SETTLE_MS) return;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, arrived, onScreen, pageVisible, speed, travel, duration, place, next]);

  useEffect(() => {
    const el = figureRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setOnScreen(true);
      return;
    }
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const onChange = () => setPageVisible(!document.hidden);
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);

  // On a phone the drawing is wider than the screen: keep the part that is moving in view. A route that
  // fits is centred; a wider one is followed by place() and ends on the node where the packet arrives.
  useEffect(() => {
    const box = scrollRef.current;
    followScale.current = 0;
    if (!box || box.scrollWidth <= box.clientWidth + 4) return;
    const byId = new Map(spec.nodes.map((n) => [n.id, n]));
    const path = hops(step);
    const xsOf = (ids: string[]) => ids.map((id) => byId.get(id)).filter(Boolean).map((n) => center(n!).cx);
    let xs = xsOf(path.length ? path : atNodes(step));
    if (xs.length === 0) return;
    const svg = box.querySelector('svg');
    const scale = svg ? svg.getBoundingClientRect().width / svg.viewBox.baseVal.width : 1;
    if (path.length && (Math.max(...xs) - Math.min(...xs) + BOX_W) * scale > box.clientWidth) {
      if (!arrived) {
        followScale.current = scale;
        return;
      }
      xs = xsOf(path.slice(-1));
    }
    const focus = ((Math.min(...xs) + Math.max(...xs)) / 2) * scale;
    box.scrollTo({ left: focus - box.clientWidth / 2, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [spec, step, arrived]);

  const state = flowState(spec, flow.steps, pos.step);
  const path = hops(step);
  const activeEdges = new Set<number>();
  for (let i = 0; i < path.length - 1; i++) {
    const e = edgeIndex(spec, path[i], path[i + 1]);
    if (e >= 0) activeEdges.add(e);
  }
  const tone = step.tone ?? 'info';
  const live: DiagramLive = {
    hidden: state.hidden,
    subs: state.subs,
    activeNodes: arrived ? new Set(atNodes(step)) : new Set(),
    activeEdges,
    tone,
  };

  // Overlay: the badge (once the packet has arrived) and the packet itself.
  const byId = new Map(spec.nodes.map((n) => [n.id, n]));
  const badgeNode = byId.get(atNodes(step)[0] ?? '');
  const width = Math.max(...spec.nodes.map((n) => center(n).cx)) + 120;
  let badge = null;
  if (step.badge && badgeNode && arrived) {
    const { cx, cy } = center(badgeNode);
    const w = pillWidth(step.badge) + 4;
    const x = Math.min(Math.max(cx, w / 2 + 4), width - w / 2 - 4);
    const y = cy - BOX_H / 2 - 2;
    badge = (
      <g className={`dg-badge tone-${tone}`} key={`${pos.flow}-${pos.step}-badge`} transform={`translate(${x} ${y})`}>
        <rect x={-w / 2} y={-11} width={w} height={22} rx={11} />
        <text y={4} textAnchor="middle">{step.badge}</text>
      </g>
    );
  }
  let packetEl = null;
  // A packet parked at a node that has since been hidden goes with it.
  const parkedAt = packet?.parked ? hops(packet.step).at(-1) : undefined;
  const orphaned = parkedAt !== undefined && state.hidden.has(parkedAt);
  if (packet && segments.length && !orphaned) {
    const label = packet.step.packet;
    const w = label ? pillWidth(label) : 0;
    const dropped = !packet.parked && packet.step.drop && arrived;
    packetEl = (
      <g
        ref={packetRef}
        key={`${pos.flow}-${pos.step}-packet`}
        className={`dg-packet tone-${packet.step.tone ?? 'info'} ${packet.parked ? 'settled' : ''} ${dropped ? 'dropped' : ''}`}
      >
        <g className="dg-packet-body">
          {label && (
            <g className="dg-packet-label">
              <rect x={-w / 2} y={-11} width={w} height={22} rx={11} />
              <text y={4} textAnchor="middle">{label}</text>
            </g>
          )}
          <circle r={7} className={label ? 'dg-packet-dot' : ''} />
        </g>
        {dropped && (
          <g className="dg-drop">
            <circle r={12} />
            <path d="M-5 -5 L5 5 M5 -5 L-5 5" />
          </g>
        )}
      </g>
    );
  }

  const header = (
    <div className="flow-tabs" role="group" aria-label="Choose a flow">
      {flows.map((f, i) => (
        <button
          key={f.name}
          type="button"
          className={`flow-tab ${i === pos.flow ? 'active' : ''}`}
          aria-pressed={i === pos.flow}
          onClick={() => goTo(i, 0)}
        >
          {f.name}
        </button>
      ))}
    </div>
  );

  const footer = (
    <div className="flow-panel">
      <div className="flow-progress" aria-hidden="true"><span ref={barRef} /></div>
      <p className={`flow-say tone-${tone}`} aria-live={playing ? 'off' : 'polite'}>
        <span className="flow-num">{pos.step + 1}/{flow.steps.length}</span>
        <span>{step.say}</span>
      </p>
      <div className="flow-controls">
        <button type="button" className="flow-btn" onClick={prev} aria-label="Previous step">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6 L9 12 L15 18" /></svg>
        </button>
        <button type="button" className="flow-btn flow-play" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? (
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6 V18 M15 6 V18" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5 L19 12 L8 19 Z" className="fill" /></svg>
          )}
        </button>
        <button type="button" className="flow-btn" onClick={next} aria-label="Next step">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6 L15 12 L9 18" /></svg>
        </button>
        <div className="flow-dots" role="group" aria-label="Steps">
          {flow.steps.map((_, i) => (
            <button
              key={i}
              type="button"
              className={`flow-dot ${i === pos.step ? 'active' : ''} ${i < pos.step ? 'done' : ''}`}
              aria-label={`Step ${i + 1}`}
              aria-current={i === pos.step ? 'step' : undefined}
              onClick={() => goTo(pos.flow, i)}
            />
          ))}
        </div>
        <button type="button" className="flow-speed" onClick={() => setSpeedIdx((s) => (s + 1) % SPEEDS.length)} aria-label={`Speed ${speed} times, change`}>
          {speed}×
        </button>
      </div>
      <details className="flow-text">
        <summary>Read every step as text</summary>
        {flows.map((f) => (
          <div key={f.name}>
            <p className="flow-text-name">{f.name}</p>
            <ol>
              {f.steps.map((s, i) => (
                <li key={i}>{s.say}</li>
              ))}
            </ol>
          </div>
        ))}
      </details>
    </div>
  );

  return (
    <Diagram
      spec={spec}
      live={live}
      header={header}
      footer={footer}
      figureRef={figureRef}
      scrollRef={scrollRef}
      overlay={
        <g className="dg-overlay">
          {packetEl}
          {badge}
        </g>
      }
    />
  );
}
