/**
 * Material 3 Expressive motion: real springs.
 *
 * The values are Jetpack Compose's MotionScheme springs (stiffness, damping
 * ratio; mass 1). `tokens.css` holds the same springs pre-sampled into CSS
 * `linear()` curves (`--m3-spring-*`, with `--m3-spring-*-duration`), which is
 * what CSS transitions should use. Use this module for animations driven from
 * JavaScript: they can start from the current value and velocity, so a
 * gesture or a second change mid-animation continues smoothly instead of
 * restarting.
 *
 * Spatial springs (position, size, shape, rotation) may overshoot; effects
 * springs (colour, opacity) never do.
 */

export type SpringToken =
  | 'spatial-fast'
  | 'spatial-default'
  | 'spatial-slow'
  | 'effects-fast'
  | 'effects-default'
  | 'effects-slow';

export interface SpringSpec {
  stiffness: number;
  dampingRatio: number;
}

export const M3_SPRINGS: Record<SpringToken, SpringSpec> = {
  'spatial-fast': { stiffness: 800, dampingRatio: 0.6 },
  'spatial-default': { stiffness: 380, dampingRatio: 0.8 },
  'spatial-slow': { stiffness: 200, dampingRatio: 0.8 },
  'effects-fast': { stiffness: 3800, dampingRatio: 1 },
  'effects-default': { stiffness: 1600, dampingRatio: 1 },
  'effects-slow': { stiffness: 800, dampingRatio: 1 }
};

export type MotionPersonality = 'playful' | 'calm' | 'snappy' | 'reduced';

let personality: MotionPersonality = 'playful';

/**
 * The theme's motion personality changes every spring at once:
 * playful = the Expressive springs as listed; calm = critically damped, so
 * nothing overshoots; snappy = 30% stiffer; reduced = critically damped and
 * twice as stiff (quick, still motion).
 */
export function setMotionPersonality(next: MotionPersonality): void {
  personality = next;
}

export function getMotionPersonality(): MotionPersonality {
  return personality;
}

/** A spring token adjusted for the current motion personality. */
export function springFor(token: SpringToken): SpringSpec {
  const base = M3_SPRINGS[token];
  switch (personality) {
    case 'calm':
      return { stiffness: base.stiffness, dampingRatio: 1 };
    case 'snappy':
      return { stiffness: base.stiffness * 1.3, dampingRatio: base.dampingRatio };
    case 'reduced':
      return { stiffness: base.stiffness * 2, dampingRatio: 1 };
    default:
      return base;
  }
}

/** Settled when within this distance (of a 0..1 move) and nearly still. */
const REST_DELTA = 0.001;
const REST_SPEED = 0.01;

/**
 * Position of a spring released from 0 at rest towards 1, at time t (s).
 * The closed form the CSS linear() curves are sampled from.
 */
export function springProgress(t: number, { stiffness, dampingRatio }: SpringSpec): number {
  const w = Math.sqrt(stiffness);
  const z = dampingRatio;
  if (z < 1) {
    const wd = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
  }
  return 1 - Math.exp(-w * t) * (1 + w * t);
}

/** Time (ms) a spring takes to settle within 0.2% of its target. */
export function springDurationMs(spec: SpringSpec): number {
  let last = 0;
  for (let t = 0; t < 5; t += 0.0005) {
    if (Math.abs(springProgress(t, spec) - 1) > 0.002) last = t;
  }
  return Math.round(last * 1000);
}

/**
 * The CSS `linear()` easing for a spring (how tokens.css was generated).
 * `windowMs` samples over a fixed length instead of the spring's own settle
 * time: transitions written with a fixed duration then really do run faster
 * for a stiffer spring.
 */
export function springToLinear(spec: SpringSpec, samples = 40, windowMs?: number): string {
  const duration = (windowMs ?? springDurationMs(spec)) / 1000;
  const parts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const v = i === samples ? 1 : springProgress((duration * i) / samples, spec);
    const value = Number(v.toFixed(4)).toString();
    parts.push(i === 0 || i === samples ? value : `${value} ${Number(((100 * i) / samples).toFixed(1))}%`);
  }
  return `linear(${parts.join(', ')})`;
}

export interface SpringHandle {
  /** Retargets the running spring, keeping its current velocity. */
  setTarget(to: number): void;
  stop(): void;
}

/**
 * Animates a number with a spring, calling `onUpdate` every frame. Calling
 * `setTarget` mid-flight keeps the momentum (interruptible, like Compose).
 * With reduced motion the value jumps straight to its target.
 */
export function animateSpring(
  from: number,
  to: number,
  token: SpringToken | SpringSpec,
  onUpdate: (value: number) => void,
  options: { velocity?: number; reducedMotion?: boolean; onRest?: () => void } = {}
): SpringHandle {
  const spec = typeof token === 'string' ? springFor(token) : token;
  const k = spec.stiffness;
  const c = 2 * spec.dampingRatio * Math.sqrt(k);
  let x = from;
  let v = options.velocity ?? 0;
  let target = to;
  let raf = 0;
  let last = 0;

  const finish = () => {
    raf = 0;
    x = target;
    v = 0;
    onUpdate(x);
    options.onRest?.();
  };

  const step = (now: number) => {
    // Fixed small substeps keep stiff springs stable at any frame rate.
    const elapsed = last ? Math.min(0.064, (now - last) / 1000) : 1 / 60;
    last = now;
    const sub = 1 / 240;
    for (let t = 0; t < elapsed; t += sub) {
      const dt = Math.min(sub, elapsed - t);
      const a = -k * (x - target) - c * v;
      v += a * dt;
      x += v * dt;
    }
    const span = Math.max(1e-6, Math.abs(to - from) || 1);
    if (Math.abs(x - target) / span < REST_DELTA && Math.abs(v) / span < REST_SPEED) {
      finish();
      return;
    }
    onUpdate(x);
    raf = requestAnimationFrame(step);
  };

  if (options.reducedMotion || from === to) {
    finish();
  } else {
    raf = requestAnimationFrame(step);
  }

  return {
    setTarget(next: number) {
      target = next;
      if (options.reducedMotion) {
        finish();
      } else if (!raf) {
        last = 0;
        raf = requestAnimationFrame(step);
      }
    },
    stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
  };
}
