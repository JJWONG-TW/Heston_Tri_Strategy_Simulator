import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { FluidGlassRenderer, type ProtectedZones } from './renderer';

export interface FluidGlassBackgroundProps {
  /** Number of equal-width vertical reeded-glass strips. */
  strips?: number;
  /** Target frame rate of the animation. */
  fps?: number;
  /** Element whose area is kept dark (top-left logo). Defaults to a 260×72 block at 24px/24px. */
  logoRef?: RefObject<HTMLElement | null>;
  /** Element whose area and everything below it is kept dark (bottom copy). Defaults to the bottom 140px. */
  footerRef?: RefObject<HTMLElement | null>;
  /** Shown before WebGL starts, and permanently when WebGL is unavailable. */
  fallbackColor?: string;
  /** Fixes the strip offsets and the flow's starting state. Random per mount by default. */
  seed?: number;
  /** Run on software WebGL (e.g. SwiftShader). Off by default: those devices get the flat colour. */
  allowSoftwareRendering?: boolean;
  className?: string;
  style?: CSSProperties;
}

type Mode = 'pending' | 'webgl' | 'fallback';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
/** rAF timestamps jitter; accept a frame this many ms early. */
const FRAME_TOLERANCE_MS = 2;
/** Longest step the flow may take between two frames (tab switches, stalls). */
const MAX_STEP_S = 0.1;

export function FluidGlassBackground({
  strips = 12,
  fps = 30,
  logoRef,
  footerRef,
  fallbackColor = '#0a2150',
  seed,
  allowSoftwareRendering = false,
  className,
  style,
}: FluidGlassBackgroundProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>('pending');
  const [reducedMotion, setReducedMotion] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(REDUCED_MOTION_QUERY).matches,
  );
  const [randomSeed] = useState(() => (Math.random() * 0x100000000) >>> 0);
  const effectiveSeed = seed ?? randomSeed;

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const renderer = FluidGlassRenderer.create(canvas, {
      strips,
      seed: effectiveSeed,
      allowSoftwareRendering,
    });
    if (!renderer) {
      setMode('fallback');
      return;
    }

    const motionQuery = window.matchMedia?.(REDUCED_MOTION_QUERY);
    let reduced = motionQuery?.matches ?? false;
    let raf = 0;
    let animTime = 0; // seconds of flow; only advances while frames are drawn
    let lastDraw = -1; // rAF timestamp of the previous drawn frame
    let nextDue = 0; // rAF timestamp the next frame is due
    let lost = false;
    let shown = false;
    const frameMs = 1000 / fps;

    const measureZones = (): ProtectedZones => {
      const base = wrap.getBoundingClientRect();
      let logo: ProtectedZones['logo'] = { x: 24, y: 24, width: 260, height: 72 };
      let footerTop: ProtectedZones['footerTop'] = base.height - 140;
      if (logoRef) {
        const el = logoRef.current;
        if (el) {
          const r = el.getBoundingClientRect();
          logo = { x: r.left - base.left, y: r.top - base.top, width: r.width, height: r.height };
        } else logo = null;
      }
      if (footerRef) {
        const el = footerRef.current;
        footerTop = el ? el.getBoundingClientRect().top - base.top : null;
      }
      return { logo, footerTop };
    };

    const draw = () => {
      if (lost) return;
      renderer.render(animTime);
      if (!shown) {
        shown = true;
        setMode('webgl');
      }
    };

    // Resizing clears the drawing buffer, so redraw immediately (also covers reduced motion).
    const sync = () => {
      const r = wrap.getBoundingClientRect();
      renderer.resize(r.width, r.height, window.devicePixelRatio);
      renderer.setZones(measureZones());
      draw();
    };

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (now < nextDue - FRAME_TOLERANCE_MS) return;
      if (lastDraw >= 0) animTime += Math.min((now - lastDraw) / 1000, MAX_STEP_S);
      lastDraw = now;
      // Fixed cadence, independent of the display's refresh rate (60/75/120/144 Hz …).
      nextDue = now - nextDue > frameMs ? now + frameMs : nextDue + frameMs;
      draw();
    };

    const start = () => {
      if (raf || reduced || lost) return;
      lastDraw = -1;
      nextDue = 0;
      raf = requestAnimationFrame(tick);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };

    const onMotionChange = () => {
      reduced = !!motionQuery?.matches;
      setReducedMotion(reduced);
      if (reduced) {
        stop();
        draw(); // freeze on the current state instead of jumping
      } else start();
    };

    const onContextLost = (e: Event) => {
      e.preventDefault(); // allow a restore
      lost = true;
      shown = false;
      stop();
      setMode('fallback');
    };
    const onContextRestored = () => {
      try {
        renderer.initResources();
        lost = false;
        sync();
        start();
      } catch (err) {
        console.warn('[FluidGlassBackground] context restore failed, keeping flat colour.', err);
      }
    };

    const resizeObserver = new ResizeObserver(sync);
    resizeObserver.observe(wrap);
    if (logoRef?.current) resizeObserver.observe(logoRef.current);
    if (footerRef?.current) resizeObserver.observe(footerRef.current);
    window.addEventListener('resize', sync); // devicePixelRatio changes (zoom, moving screens)
    motionQuery?.addEventListener('change', onMotionChange);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
    document.fonts?.ready.then(() => !lost && sync());

    setReducedMotion(reduced);
    sync();
    start();

    return () => {
      lost = true; // blocks late callbacks (fonts.ready) after unmount
      stop();
      resizeObserver.disconnect();
      window.removeEventListener('resize', sync);
      motionQuery?.removeEventListener('change', onMotionChange);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.dispose();
    };
  }, [strips, fps, effectiveSeed, allowSoftwareRendering, logoRef, footerRef]);

  return (
    <div
      ref={wrapRef}
      className={className}
      aria-hidden="true"
      data-mode={mode}
      data-motion={reducedMotion ? 'reduced' : 'animated'}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        backgroundColor: fallbackColor,
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          display: 'block',
          opacity: mode === 'webgl' ? 1 : 0,
          transition: reducedMotion ? 'none' : 'opacity 900ms ease-out',
        }}
      />
    </div>
  );
}
