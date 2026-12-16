'use client';

import { useEffect, useRef, useSyncExternalStore } from 'react';

import { drawMotes, emberSprite, fitCanvas } from '@/components/codex/embers';
import { chime } from '@/lib/codex/chime';
import { burst, stepBurst } from '@/lib/codex/embers';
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

  // Its turn on stage: the chime, then the next milestone after `MILESTONE_MS`.
  useEffect(() => {
    if (!showing) return;
    chime();
    const timer = window.setTimeout(finishCurrent, MILESTONE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [showing, serial]);

  // The burst: one handful of the land's embers from behind the banner, drawn
  // until the last one fades. Nothing respawns, so the loop always ends.
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!showing || !canvas || !context) return;
    fitCanvas(canvas, context);
    const mote = emberSprite();
    let particles = burst(window.innerWidth / 2, window.innerHeight * 0.3, Math.random);
    let last = 0;
    let frame = requestAnimationFrame(function draw(now) {
      particles = stepBurst(particles, last === 0 ? 0 : (now - last) / 1000);
      last = now;
      drawMotes(context, mote, particles, 7, 1);
      frame = particles.length > 0 ? requestAnimationFrame(draw) : 0;
    });
    return () => {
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
