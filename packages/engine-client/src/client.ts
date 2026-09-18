/**
 * The typed client: one `mtg-engine serve` process, many games.
 *
 * A pilot never sees JSON-RPC. It calls {@link EngineClient.advance} and gets a
 * `StepResult`, or it catches a {@link BridgeError} whose `code` says what to do
 * about it. Requests are correlated by id, so a caller may have any number of
 * them in flight over one process — which is the point: a hundred games share a
 * bridge, and the map of games lives on the Rust side where the rules are.
 *
 * Framing is {@link RecordSplitter}'s job, and the rule it exists to enforce is
 * worth repeating here: split on `\n` and nothing else. Never `readline`.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';

import { resolveEngineBinary } from './binary.js';
import { RecordSplitter, encodeRecord } from './framing.js';
import {
  BridgeError,
  type CardsHashResult,
  type Decision,
  type LegalityResult,
  type LoadCardsParams,
  type LoadCardsResult,
  type NewGameParams,
  type PlayerId,
  type PlayerView,
  type SchemaBundle,
  type StepResult,
  type ValidateCardResult,
} from './types.js';

/** How to start the engine. */
export interface EngineClientOptions {
  /** The binary to spawn; resolved from `MTG_ENGINE_BIN` or `target/` when absent. */
  readonly binary?: string;
  /** The working directory it runs in, which relative card paths are read from. */
  readonly cwd?: string;
  /** Its environment; the parent's when absent. */
  readonly env?: NodeJS.ProcessEnv;
  /** How long to give the process to exit on {@link EngineClient.stop}. */
  readonly stopTimeoutMs?: number;
}

/** How long the last words of a dead engine are kept, in characters. */
const STDERR_KEPT = 4096;

/** The default grace period for a clean exit. */
const STOP_TIMEOUT_MS = 5_000;

/** A call that has been sent and not yet answered. */
interface InFlight {
  /** The method, for the error message if this never comes back. */
  readonly method: string;
  /** Hand the result to the caller. */
  readonly settle: (result: unknown) => void;
  /** Hand it a failure instead. */
  readonly fail: (error: Error) => void;
}

/** One reply, before it is known to be a result or an error. */
interface RpcReply {
  /** The id of the request it answers. */
  readonly id?: unknown;
  /** What the method returned. */
  readonly result?: unknown;
  /** Why it did not. */
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
    readonly data?: { readonly code?: unknown };
  };
}

/** A running `mtg-engine serve`. */
export class EngineClient {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #splitter = new RecordSplitter();
  readonly #inFlight = new Map<number, InFlight>();
  readonly #exited: Promise<void>;
  readonly #stopTimeoutMs: number;
  #nextId = 1;
  #stderr = '';
  #stopped = false;
  #unmatched = 0;

  private constructor(options: EngineClientOptions) {
    const binary = options.binary ?? resolveEngineBinary();
    this.#stopTimeoutMs = options.stopTimeoutMs ?? STOP_TIMEOUT_MS;
    this.#child = spawn(binary, ['serve'], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: options.env }),
    });

    this.#child.stdout.on('data', (chunk: Buffer) => {
      for (const record of this.#splitter.push(chunk)) this.#receive(record);
    });
    this.#child.stderr.setEncoding('utf8');
    this.#child.stderr.on('data', (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-STDERR_KEPT);
    });

    this.#exited = new Promise<void>((resolve) => {
      this.#child.once('close', (code, signal) => {
        for (const record of this.#splitter.end()) this.#receive(record);
        this.#abandon(
          `the engine exited (${signal ?? `code ${String(code)}`})` +
            (this.#stderr === '' ? '' : `: ${this.#stderr.trim()}`),
        );
        resolve();
      });
    });
    this.#child.once('error', (error: Error) => {
      this.#abandon(`the engine could not be started: ${error.message}`);
    });
  }

  /** Start an engine. */
  static start(options: EngineClientOptions = {}): EngineClient {
    return new EngineClient(options);
  }

  /** Replies that answered no request. Zero, unless something is very wrong. */
  get unmatchedReplies(): number {
    return this.#unmatched;
  }

  /**
   * Call one method.
   *
   * Typed methods below are the way in; this is here for a method that lands on
   * the Rust side before the client learns about it.
   */
  async request<T>(method: string, params: unknown = {}): Promise<T> {
    if (this.#stopped) throw new Error(`${method}: the engine has been stopped`);
    const id = this.#nextId++;
    const result = new Promise<unknown>((settle, fail) => {
      this.#inFlight.set(id, { method, settle, fail });
    });
    this.#child.stdin.write(encodeRecord({ jsonrpc: '2.0', id, method, params }));
    return (await result) as T;
  }

  /** The five schemas the TypeScript types are generated from. */
  async schema(): Promise<SchemaBundle> {
    return this.request<SchemaBundle>('schema');
  }

  /** Read card definitions into the index every game is played from. */
  async loadCards(params: LoadCardsParams): Promise<LoadCardsResult> {
    return this.request<LoadCardsResult>('load_cards', params);
  }

  /**
   * The fingerprint of the card set this session has loaded.
   *
   * A replay request says which cards its decisions were recorded against, and
   * this is where that hash comes from: it is over the canonical form of every
   * definition, which only the engine writes, so asking is the only honest way
   * to know it. Write it beside a game and the game can be replayed later;
   * write the wrong one and the replay is refused instead of meaning something
   * else.
   */
  async cardsHash(): Promise<CardsHashResult> {
    return this.request<CardsHashResult>('cards_hash');
  }

  /** Ask what is wrong with a card, if anything. Never throws for a bad card. */
  async validateCard(card: unknown): Promise<ValidateCardResult> {
    return this.request<ValidateCardResult>('validate_card', { card });
  }

  /** Shuffle up a game and get the id it is played by. */
  async newGame(params: NewGameParams): Promise<string> {
    const started = await this.request<{ gameId: string }>('new_game', params);
    return started.gameId;
  }

  /**
   * Take a game as far as this answer lets it go.
   *
   * Pass no decision to start a game, or after a step that ended with
   * `pending: null`. An answer the engine will not accept throws a
   * {@link BridgeError} with code `illegal_decision` and leaves the game exactly
   * as it was, still waiting for the same question.
   */
  async advance(gameId: string, decision?: Decision): Promise<StepResult> {
    return this.request<StepResult>(
      'advance',
      decision === undefined ? { gameId } : { gameId, decision },
    );
  }

  /** The game as one seat sees it, with the other hand redacted. */
  async view(gameId: string, player: PlayerId): Promise<PlayerView> {
    return this.request<PlayerView>('view', { gameId, player });
  }

  /**
   * The whole game state, hidden zones and all.
   *
   * Untyped on purpose: this is for the replay viewer and for debugging, and
   * handing it to a pilot would be cheating.
   */
  async state(gameId: string): Promise<unknown> {
    return this.request<unknown>('state', { gameId });
  }

  /** Whether a decision would be accepted, without playing it. */
  async legality(gameId: string, decision: Decision): Promise<LegalityResult> {
    return this.request<LegalityResult>('legality', { gameId, decision });
  }

  /** Forget a game. */
  async close(gameId: string): Promise<void> {
    await this.request<{ closed: boolean }>('close', { gameId });
  }

  /**
   * Close stdin and wait for the engine to go.
   *
   * It is killed if it outstays {@link EngineClientOptions.stopTimeoutMs}, so a
   * wedged engine cannot wedge the caller.
   */
  async stop(): Promise<void> {
    if (this.#stopped) {
      await this.#exited;
      return;
    }
    this.#stopped = true;
    this.#child.stdin.end();
    const killer = setTimeout(() => this.#child.kill('SIGKILL'), this.#stopTimeoutMs);
    try {
      await this.#exited;
    } finally {
      clearTimeout(killer);
    }
  }

  /** Match one reply to the call that is waiting for it. */
  #receive(record: string): void {
    if (record.trim() === '') return;
    let reply: RpcReply;
    try {
      reply = JSON.parse(record) as RpcReply;
    } catch {
      this.#unmatched += 1;
      return;
    }

    // A reply nobody asked for: the bridge answers every request exactly once
    // and never volunteers anything, so this is a protocol bug worth counting
    // rather than a message worth guessing at.
    if (typeof reply.id !== 'number') {
      this.#unmatched += 1;
      return;
    }
    const waiting = this.#inFlight.get(reply.id);
    if (waiting === undefined) {
      this.#unmatched += 1;
      return;
    }
    this.#inFlight.delete(reply.id);

    if (reply.error === undefined) {
      waiting.settle(reply.result);
      return;
    }
    const { code, message } = reply.error;
    waiting.fail(
      new BridgeError(
        waiting.method,
        typeof reply.error.data?.code === 'string' ? reply.error.data.code : 'internal_error',
        typeof code === 'number' ? code : -32603,
        typeof message === 'string' ? message : 'the engine gave no reason',
      ),
    );
  }

  /** Fail everything still waiting, because nothing is coming. */
  #abandon(reason: string): void {
    const waiting = [...this.#inFlight.values()];
    this.#inFlight.clear();
    for (const call of waiting) call.fail(new Error(`${call.method}: ${reason}`));
  }
}
