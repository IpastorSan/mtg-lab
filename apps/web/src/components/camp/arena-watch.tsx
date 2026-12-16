'use client';

import { useEffect } from 'react';

import { arenaMilestones, MILESTONES_KEY, parseSeen, type ArenaFacts } from '@/lib/camp/milestones';
import { celebrate } from '@/lib/codex/milestone';
import { readStored, writeStored } from '@/lib/storage';

/**
 * Watches the Arena's facts for the two milestones they can hold — a run
 * finished, a new pilot on top of the ladder — against what this browser saw
 * last (`arenaMilestones`). What it saw is written before anything is
 * celebrated, so a reload mid-flourish never plays it twice. Draws nothing.
 */
export function ArenaWatch({ facts }: { facts: ArenaFacts }) {
  useEffect(() => {
    const { milestones, next } = arenaMilestones(parseSeen(readStored(MILESTONES_KEY)), facts);
    writeStored(MILESTONES_KEY, JSON.stringify(next));
    for (const milestone of milestones) celebrate(milestone);
  }, [facts]);
  return null;
}
