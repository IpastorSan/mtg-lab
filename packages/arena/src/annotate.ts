/**
 * `arena annotate`: a blunder review of a run that has already been played.
 *
 * A game file records answers, not questions — `decisions` is what each seat
 * said, and what it was asked is only known by playing the game again. So this
 * replays every game over one bridge, decision by decision, and at each one that
 * reached a pilot it keeps what the review needs: the seat's view and the
 * request, the board two turn cycles earlier and the events since. Then
 * `@mtg-lab/pilots`' annotator judges a sample of them, and the verdicts are
 * written beside each game (`game-<i>.annotations.json`), as a blunder index per
 * pilot into the run's `summary.json`, and as `annotations.md`.
 *
 * # Which decisions are a pilot's
 *
 * Every TS-arena seat sits behind the autopilot (`agents.ts`), which answers
 * the questions with one answer and yields instant-speed windows until the end
 * step. Those answers are the autopilot's, not the pilot's, and a review of them
 * would grade the wrong player — so a decision is the pilot's only when
 * `autoAnswer(request, view, 'endStep')` declines it, exactly as it did when the
 * game was played. That leaves the decisions with more than one legal answer
 * the pilot itself chose between. `random` is never reviewed unless asked for.
 *
 * # What is withheld
 *
 * The result. The review is built from the seat's own views up to the decision
 * and from events up to it, so nothing after the decision — and nothing the
 * seat could not see, the opponent's draws included — reaches the reviewer.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import type { DecisionRequest, EngineClient, GameEvent, PlayerView } from '@mtg-lab/engine-client';
import {
  type AnnotateOptions,
  type AnnotationInput,
  type ChatClient,
  type DecisionAnnotation,
  type OracleSource,
  type PilotBlunderIndex,
  NO_USAGE,
  OpenRouterError,
  SEVERITIES,
  SeatNames,
  annotateDecision,
  annotatorPrompt,
  autoAnswer,
  blunderIndex,
  describeDecision,
  renderActions,
  renderAnnotation,
} from '@mtg-lab/pilots';

import { gameFilesIn, writeJson } from './paths.js';
import type { GameRecord } from './record.js';
import { readGameRecord } from './replay.js';
import { Semaphore } from './semaphore.js';
import { dollars } from './summary.js';

/** The reviewer `arena annotate` asks unless told otherwise; see `docs/plan.md` for why. */
export const DEFAULT_ANNOTATOR_MODEL = 'openai/gpt-5-nano';

/** How many turns back the earlier board is: two turn cycles of a two-player game. */
export const LOOKBACK_TURNS = 4;

/** The pilots no review is asked for unless named: a coin flip has no blunders to learn from. */
export const UNREVIEWED_PILOTS: ReadonlySet<string> = new Set(['random']);

/** One decision a pilot made, with everything its review is written from. */
export interface DecisionPoint {
  /** Its index in the game file's `decisions`. */
  readonly index: number;
  readonly player: number;
  readonly pilot: string;
  readonly turn: number;
  readonly step: string;
  readonly requestKind: DecisionRequest['kind'];
  readonly input: AnnotationInput;
}

/** A seat's view at the start of a turn, and how many events had happened by then. */
interface TurnStart {
  readonly view: PlayerView;
  readonly events: number;
}

/** Whether a seat's decisions are reviewed: named, or by default anything but `random`. */
export function reviews(pilot: string, pilots: ReadonlySet<string> | undefined): boolean {
  return pilots === undefined ? !UNREVIEWED_PILOTS.has(pilot) : pilots.has(pilot);
}

/**
 * Replay a game and collect the decisions its reviewed pilots made.
 *
 * @throws if the file does not replay: an answer the engine refuses, a seat that
 * answered out of turn, or decisions left over at the end — any of which means
 * the reviews would be of a different game.
 */
export async function pilotDecisions(
  engine: EngineClient,
  record: GameRecord,
  oracle: OracleSource,
  pilots?: ReadonlySet<string>,
): Promise<DecisionPoint[]> {
  const gameId = await engine.newGame({
    decks: record.decks,
    seed: record.seed,
    rules: { turnLimit: record.turnLimit },
  });
  const pilotOf = (player: number): string =>
    record.agents.find((it) => it.player === player)?.name ?? `seat ${String(player)}`;
  const names = new Map<number, SeatNames>();
  const starts = new Map<number, Map<number, TurnStart>>();
  const events: GameEvent[] = [];
  const points: DecisionPoint[] = [];

  try {
    let step = await engine.advance(gameId);
    let index = 0;
    while (step.pending !== null) {
      const request = step.pending;
      const player = request.player;
      events.push(...step.events);
      const recorded = record.decisions[index];
      if (recorded === undefined) {
        throw new Error(`the game asked for decision ${String(index)} and the file has no more`);
      }
      if (recorded.player !== player) {
        throw new Error(
          `decision ${String(index)} is seat ${String(recorded.player)}'s in the file and seat ${String(player)}'s in the replay`,
        );
      }

      const pilot = pilotOf(player);
      if (reviews(pilot, pilots)) {
        const view = await engine.view(gameId, player);
        const seen = names.get(player) ?? new SeatNames();
        names.set(player, seen);
        seen.see(view);
        const turns = starts.get(player) ?? new Map<number, TurnStart>();
        starts.set(player, turns);
        if (!turns.has(view.turn.number))
          turns.set(view.turn.number, { view, events: events.length });

        if (autoAnswer(request, view, 'endStep') === undefined) {
          const earlier = earlierStart(turns, view.turn.number);
          points.push({
            index,
            player,
            pilot,
            turn: view.turn.number,
            step: view.turn.step,
            requestKind: request.kind,
            input: {
              earlier: earlier?.view,
              actions:
                earlier === undefined
                  ? []
                  : renderActions(events.slice(earlier.events), seen, player),
              view,
              request,
              decision: recorded.decision,
              oracle,
            },
          });
        }
      }

      step = await engine.advance(gameId, recorded.decision);
      index += 1;
    }
    if (index !== record.decisions.length) {
      throw new Error(
        `the game ended after ${String(index)} decisions and the file has ${String(record.decisions.length)}`,
      );
    }
  } finally {
    await engine.close(gameId);
  }
  return points;
}

/**
 * The start of the turn {@link LOOKBACK_TURNS} back, or of the earliest turn
 * there is; `undefined` on the first turn, when there is nothing earlier.
 */
function earlierStart(turns: ReadonlyMap<number, TurnStart>, turn: number): TurnStart | undefined {
  const before = [...turns.keys()].filter((number) => number < turn).sort((a, b) => a - b);
  const back = before.filter((number) => number <= turn - LOOKBACK_TURNS).at(-1) ?? before[0];
  return back === undefined ? undefined : turns.get(back);
}

/**
 * At most `count` of `items`, spread evenly from first to last.
 *
 * Deterministic, so rerunning a review reviews the same decisions, and spread so
 * a sample is not all mulligans and opening land drops.
 */
export function spread<T>(items: readonly T[], count: number | undefined): T[] {
  if (count === undefined || items.length <= count) return [...items];
  return Array.from({ length: count }, (_, k) => {
    const item = items[Math.floor(((k + 0.5) * items.length) / count)];
    if (item === undefined) throw new Error('spread fell off the end of its list');
    return item;
  });
}

/** What a review of a whole run came to: written into `summary.json` as `blunders`. */
export interface AnnotationReport {
  readonly model: string;
  /** The rubric's version, as `annotatorPrompt()` stamps it. */
  readonly promptVersion: string;
  /** The cap on decisions per game, when there was one. */
  readonly sample: number | null;
  readonly games: number;
  /** Decisions the reviewed pilots made, before sampling. */
  readonly candidates: number;
  /** Decisions sent for review. */
  readonly annotated: number;
  readonly costUsd: number;
  /** Why the review stopped short, when it did. */
  readonly stoppedBecause: string | null;
  readonly pilots: Record<string, PilotBlunderIndex>;
}

/** How a run is reviewed. */
export interface AnnotateRunOptions extends AnnotateOptions {
  /** The run's directory: its `game-*.json` files, anywhere under it, are reviewed. */
  readonly dir: string;
  /** The decisions to review in one game; {@link pilotDecisions} over a bridge, or a stub. */
  readonly points: (record: GameRecord, file: string) => Promise<readonly DecisionPoint[]>;
  readonly client: ChatClient;
  /** The cap on decisions per game. */
  readonly sample?: number;
  /** No new call is started once this much has been spent, in dollars. */
  readonly maxCostUsd: number;
  /** How many calls are in the air at once. */
  readonly concurrency: number;
  /** Told after each game. */
  readonly onGame?: (
    file: string,
    annotations: readonly DecisionAnnotation[],
    spent: number,
  ) => void;
}

/** A review, and which game file it is of, relative to the run. */
export type RunAnnotation = DecisionAnnotation & { readonly game: string };

/** The statuses that end the run: the key, the credit or the model is wrong, and stays wrong. */
const FATAL_STATUSES: ReadonlySet<number> = new Set([401, 402, 403, 404]);

/**
 * Review every game of a run and write the results.
 *
 * @throws if the directory has no game files, or on an HTTP failure no retry
 * can fix; a transient failure is recorded against its decision and the run
 * goes on.
 */
export async function annotateRun(options: AnnotateRunOptions): Promise<AnnotationReport> {
  const files = gameFilesIn(options.dir);
  if (files.length === 0) throw new Error(`no game-*.json files under ${options.dir}`);

  const limiter = new Semaphore(options.concurrency);
  const all: RunAnnotation[] = [];
  let spent = 0;
  let candidates = 0;
  let stoppedBecause: string | null = null;

  /** One game's reviews, written beside it once they are all in. */
  const reviewGame = async (file: string, chosen: readonly DecisionPoint[]): Promise<void> => {
    const results = await Promise.all(
      chosen.map((point) =>
        limiter.run(async (): Promise<DecisionAnnotation | undefined> => {
          if (spent >= options.maxCostUsd) {
            stoppedBecause ??= `the ${dollars(options.maxCostUsd)} budget was spent`;
            return undefined;
          }
          const annotation = await review(point, options);
          spent += annotation.costUsd;
          return annotation;
        }),
      ),
    );
    const annotations = results.filter((it) => it !== undefined);
    const game = relative(options.dir, file);
    all.push(...annotations.map((it) => ({ ...it, game })));
    writeJson(annotationsFile(file), {
      game,
      model: options.model,
      promptVersion: annotatorPrompt().version,
      annotations,
    });
    options.onGame?.(file, annotations, spent);
  };

  // The bridge replays one game at a time and the reviewer is the slow part, so
  // the next game is replayed while this one's reviews are in the air; the
  // limiter bounds the calls across all of them.
  const games: Promise<void>[] = [];
  for (const file of files) {
    if (stoppedBecause !== null) break;
    const points = await options.points(readGameRecord(file), file);
    candidates += points.length;
    games.push(reviewGame(file, spread(points, options.sample)));
  }
  await Promise.all(games);
  all.sort((a, b) => a.game.localeCompare(b.game) || a.decision - b.decision);

  const report: AnnotationReport = {
    model: options.model,
    promptVersion: annotatorPrompt().version,
    sample: options.sample ?? null,
    games: files.length,
    candidates,
    annotated: all.length,
    costUsd: spent,
    stoppedBecause,
    pilots: blunderIndex(all),
  };
  writeSummary(options.dir, report);
  writeFileSync(join(options.dir, 'annotations.md'), renderAnnotations(report, all));
  return report;
}

/** One decision's review, a transient failure written down rather than thrown. */
async function review(
  point: DecisionPoint,
  options: AnnotateRunOptions,
): Promise<DecisionAnnotation> {
  const base = {
    decision: point.index,
    player: point.player,
    pilot: point.pilot,
    turn: point.turn,
    step: point.step,
    requestKind: point.requestKind,
    actionTaken: describeDecision(point.input.request, point.input.decision),
  };
  try {
    const result = await annotateDecision(options.client, renderAnnotation(point.input), options);
    return {
      ...base,
      ...(result.verdict === undefined ? {} : { verdict: result.verdict }),
      attempts: result.attempts,
      usage: result.usage,
      costUsd: result.costUsd,
      ...(result.error === undefined ? {} : { error: result.error }),
    };
  } catch (error) {
    if (error instanceof OpenRouterError && FATAL_STATUSES.has(error.status)) throw error;
    return {
      ...base,
      attempts: 1,
      usage: NO_USAGE,
      costUsd: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** `game-3.json` → `game-3.annotations.json`, beside it. */
export function annotationsFile(gameFile: string): string {
  return gameFile.replace(/\.json$/u, '.annotations.json');
}

/** Put the report into the run's `summary.json` as `blunders`, keeping everything else. */
function writeSummary(dir: string, report: AnnotationReport): void {
  const path = join(dir, 'summary.json');
  const existing: unknown = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) {
    throw new Error(`${path} is not a JSON object, so there is nowhere to put the blunder index`);
  }
  writeJson(path, { ...existing, blunders: report });
}

/** `annotations.md`: the index as a table, then every major and game-losing blunder. */
export function renderAnnotations(
  report: AnnotationReport,
  annotations: readonly RunAnnotation[],
): string {
  const sample = report.sample === null ? 'every' : `up to ${String(report.sample)}`;
  const lines = [
    '# Blunder annotations',
    '',
    `Model \`${report.model}\`, rubric \`${report.promptVersion}\`, ${sample} pilot decisions per ` +
      `game, ${String(report.games)} games, ${String(report.annotated)} of ` +
      `${String(report.candidates)} decisions reviewed, ${dollars(report.costUsd)}.` +
      (report.stoppedBecause === null ? '' : ` **Stopped early:** ${report.stoppedBecause}.`),
    '',
    '| Pilot | Reviewed | Failed | Minor | Major | Game-losing | Blunders/100 | Major+/100 | Cost |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const [pilot, it] of Object.entries(report.pilots)) {
    const majorPlus = Math.round((it.per100.major + it.per100['game-losing']) * 100) / 100;
    lines.push(
      `| ${pilot} | ${String(it.decisions)} | ${String(it.failed)} | ${String(it.blunders.minor)} | ` +
        `${String(it.blunders.major)} | ${String(it.blunders['game-losing'])} | ` +
        `${String(it.per100.total)} | ${String(majorPlus)} | ${dollars(it.costUsd)} |`,
    );
  }
  lines.push('', 'Rates are per 100 reviewed decisions; failed reviews are left out of them.');

  const serious = annotations.filter(
    (it) => it.verdict != null && SEVERITIES.indexOf(it.verdict.severity) >= 1,
  );
  if (serious.length > 0) {
    lines.push('', '## Major and game-losing blunders', '');
    for (const it of serious) {
      const verdict = it.verdict;
      if (verdict == null) continue;
      lines.push(
        `- **${it.pilot}**, \`${it.game}\` decision ${String(it.decision)} ` +
          `(turn ${String(it.turn)} ${it.step}, ${it.requestKind}) — ${verdict.severity}: ` +
          `${oneLine(verdict.description)} Took: ${oneLine(verdict.action_taken)}. ` +
          `Better: ${oneLine(verdict.better_line)}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Prose on one line, for a list item. */
function oneLine(text: string): string {
  return text.replaceAll(/\s+/gu, ' ').trim();
}
