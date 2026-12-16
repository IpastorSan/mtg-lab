'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';

import { sprite } from '@/components/codex/embers';
import { chime } from '@/lib/codex/chime';
import { burst, opacity, stepBurst } from '@/lib/codex/embers';
import {
  finishCurrent,
  getServerStage,
  getStage,
  MILESTONE_MS,
  subscribeToStage,
} from '@/lib/codex/milestone';

/**
 * The one big effect (game-ui-plan.md § Design system changes, `Milestone`):
 * a banner stamped with the seal drops over the page while a burst of embers
 * flies out from behind it, the chime plays if sound is on, and it fades. It
 * draws whatever `celebrate` put on the stage (`lib/codex/milestone.ts`), one
 * at a time, and never takes a click: the page under it stays usable.
 *
 * The live region is always in the page, so a milestone is announced whether
 * it is drawn or not — under reduced motion it is only announced.
 */
export function MilestoneStage() {
  const stage = useSyncExternalStore(subscribeToStage, getStage, getServerStage);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { current, serial } = stage;
  const showing = current !== null;

  useEffect(() => {
    if (!showing) return;
    chime();
    const timer = window.setTimeout(finishCurrent, MILESTONE_MS);

    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) {
      return () => {
        window.clearTimeout(timer);
      };
    }
    const ratio = Math.min(window.devicePixelRatio, 2);
    canvas.width = Math.round(window.innerWidth * ratio);
    canvas.height = Math.round(window.innerHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const rgb = getComputedStyle(document.documentElement).getPropertyValue('--ember').trim();
    const mote = sprite(rgb);
    let particles = burst(window.innerWidth / 2, window.innerHeight * 0.3, Math.random);
    let last = 0;
    let frame = requestAnimationFrame(function draw(now) {
      particles = stepBurst(particles, last === 0 ? 0 : (now - last) / 1000);
      last = now;
      context.clearRect(0, 0, window.innerWidth, window.innerHeight);
      for (const particle of particles) {
        const size = particle.radius * 7;
        context.globalAlpha = opacity(particle);
        context.drawImage(mote, particle.x - size / 2, particle.y - size / 2, size, size);
      }
      context.globalAlpha = 1;
      frame = particles.length > 0 ? requestAnimationFrame(draw) : 0;
    });
    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      context.clearRect(0, 0, window.innerWidth, window.innerHeight);
    };
  }, [showing, serial]);

  return (
    <>
      <p role="status" aria-live="polite" className="sr-only" data-testid="milestone-announcer">
        {stage.announcement}
      </p>
      {current !== null && (
        <div
          aria-hidden
          className="milestone-stage"
          data-testid="milestone"
          data-kind={current.kind}
        >
          <canvas ref={canvasRef} className="milestone-burst" />
          <div key={serial} className="milestone-banner frame frame-panel">
            <span className="seal milestone-seal" />
            <span className="eyebrow">Milestone</span>
            <span className="font-display milestone-title">{current.title}</span>
            <span className="milestone-detail">{current.detail}</span>
          </div>
        </div>
      )}
    </>
  );
}
