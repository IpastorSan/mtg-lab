'use client';

import { useEffect, useRef } from 'react';

import { opacity, REDUCED_MOTION, step, type Particle } from '@/lib/codex/embers';
import { subscribeToTheme } from '@/lib/theme';

/** Thirty frames a second is plenty for motes this slow, and half the work. */
const FRAME_MS = 1000 / 30;

/** The sprite's radius in px: one soft glow, drawn once per colour and stamped. */
const SPRITE = 16;

/**
 * One glowing mote on an offscreen canvas. Stamping a sprite with `drawImage`
 * costs a fraction of a `shadowBlur` per particle per frame, which is what
 * keeps the canvas off the main thread's books.
 */
function sprite(rgb: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = SPRITE * 2;
  canvas.height = SPRITE * 2;
  const context = canvas.getContext('2d');
  if (context) {
    const glow = context.createRadialGradient(SPRITE, SPRITE, 0, SPRITE, SPRITE, SPRITE);
    glow.addColorStop(0, `rgb(${rgb} / 1)`);
    glow.addColorStop(0.18, `rgb(${rgb} / 0.85)`);
    glow.addColorStop(0.45, `rgb(${rgb} / 0.2)`);
    glow.addColorStop(1, `rgb(${rgb} / 0)`);
    context.fillStyle = glow;
    context.fillRect(0, 0, SPRITE * 2, SPRITE * 2);
  }
  return canvas;
}

/** The land's mote: the sprite in its current `--ember` colour. */
export function emberSprite(): HTMLCanvasElement {
  return sprite(getComputedStyle(document.documentElement).getPropertyValue('--ember').trim());
}

/** Size a full-window canvas to the screen, at most two device pixels per CSS pixel. */
export function fitCanvas(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D): void {
  const ratio = Math.min(window.devicePixelRatio, 2);
  canvas.width = Math.round(window.innerWidth * ratio);
  canvas.height = Math.round(window.innerHeight * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
}

/** Clear the window and stamp each particle's mote, `scale` times its radius, faded by `alpha`. */
export function drawMotes(
  context: CanvasRenderingContext2D,
  mote: HTMLCanvasElement,
  particles: readonly Particle[],
  scale: number,
  alpha: number,
): void {
  context.clearRect(0, 0, window.innerWidth, window.innerHeight);
  for (const particle of particles) {
    const size = particle.radius * scale;
    context.globalAlpha = opacity(particle) * alpha;
    context.drawImage(mote, particle.x - size / 2, particle.y - size / 2, size, size);
  }
  context.globalAlpha = 1;
}

/**
 * The one particle canvas: a few motes drifting up over the backdrop, in the
 * land's `--ember` colour (embers on Mountain, witchlight on Swamp, fireflies in
 * the Forest). The limits are in `lib/codex/embers.ts`; this component only
 * draws, and it keeps three promises the research asked for:
 *
 * - it never starts under `prefers-reduced-motion`, and stops the moment the
 *   preference turns on (CSS cannot reach a script's loop, so it listens);
 * - it pauses while the tab is hidden, rather than burning frames nobody sees;
 * - it re-reads the colour when the land changes (`subscribeToTheme`), so a
 *   switch retints it with no re-render and no style read per frame.
 */
export function Embers() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const motion = window.matchMedia(REDUCED_MOTION);
    let particles: Particle[] = [];
    let frame = 0;
    let last = 0;
    let mote: HTMLCanvasElement | null = null;
    const readColor = () => {
      mote = emberSprite();
    };

    function resize() {
      if (canvas && context) fitCanvas(canvas, context);
    }

    function draw(now: number) {
      frame = requestAnimationFrame(draw);
      if (!context || !mote || (last !== 0 && now - last < FRAME_MS)) return;
      const width = window.innerWidth;
      const height = window.innerHeight;
      particles = step(particles, last === 0 ? 0 : (now - last) / 1000, width, height, Math.random);
      last = now;

      drawMotes(context, mote, particles, 6, 0.7);
    }

    function start() {
      if (frame !== 0 || motion.matches || document.hidden) return;
      last = 0;
      frame = requestAnimationFrame(draw);
    }

    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }

    function update() {
      if (motion.matches || document.hidden) {
        stop();
        if (motion.matches) context?.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0);
      } else {
        start();
      }
    }

    resize();
    readColor();
    start();
    const unsubscribe = subscribeToTheme(readColor);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', update);
    motion.addEventListener('change', update);
    return () => {
      stop();
      unsubscribe();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', update);
      motion.removeEventListener('change', update);
    };
  }, []);

  return <canvas ref={canvasRef} aria-hidden className="embers" data-testid="embers" />;
}
