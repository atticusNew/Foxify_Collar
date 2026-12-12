/**
 * THE BOARD'S OWN THREAD, as the recorder that runs alone sees it (playKeeper.ts): ask for a
 * read of the board, get the games back, and never wait on the venues' lists being taken apart.
 *
 * The thread is started on the first read and again after it ends for any reason. A read that
 * has not answered in `timeoutMs` ends the thread, so one that hangs cannot hold the next
 * (workThread.ts). The caller decides what a failure costs: the keeper reads the board itself
 * that once.
 */

import type { BoardHealth, BoardReadOptions } from "./boardRead";
import type { PolyUsMarkets } from "./readers";
import type { Game, Side } from "./types";
import { WorkThread } from "./workThread";

/** What every read of the board uses; a read adds the time. */
export type BoardSettings = Pick<BoardReadOptions, "horizonMs" | "horizonMsOf" | "backMs" | "deadlineMs" | "cryptocomFee">;

export interface BoardAsk {
  id: number;
  nowMs: number;
}

export interface BoardAnswer {
  id: number;
  /** null when the read itself failed, with `error` */
  games: Game[] | null;
  error?: string;
  health: BoardHealth;
  /** Crypto.com's two contracts of each event, as learnt so far */
  pairs: Array<[string, Record<Side, string>]>;
  /** each game's market on Polymarket US, as last looked up */
  polyUsMarkets: Array<[string, PolyUsMarkets extends Map<string, infer V> ? V : never]>;
  tookMs: number;
  /** processor time the thread spent on this read */
  cpuMs: number;
}

export interface BoardThreadOptions {
  settings: BoardSettings;
  /** a read with no answer in this long ends the thread */
  timeoutMs?: number;
  /** megabytes the thread's heap may reach before it is ended and started again */
  heapMb?: number;
  /** test seam: the worker's file, in place of boardWorker.ts */
  file?: URL;
  log?: (line: string) => void;
}

export class BoardThread {
  private readonly thread: WorkThread<Omit<BoardAsk, "id">, BoardAnswer>;
  private lastCpuMs = 0;

  constructor(opts: BoardThreadOptions) {
    this.thread = new WorkThread({
      file: opts.file ?? new URL("./boardWorker.ts", import.meta.url),
      what: "the board's thread",
      data: { settings: opts.settings },
      timeoutMs: opts.timeoutMs ?? 120_000,
      heapMb: opts.heapMb ?? 96,
      log: opts.log,
    });
  }

  /** One read of the board on the thread. Rejects when the thread cannot be started, ends, or does not answer in time. */
  async read(nowMs: number): Promise<BoardAnswer> {
    const answer = await this.thread.ask({ nowMs });
    this.lastCpuMs = answer.cpuMs;
    return answer;
  }

  stop(): Promise<void> {
    return this.thread.stop();
  }

  health(): Record<string, unknown> {
    const { running, starts, answers, failed, lastError } = this.thread.health();
    return { running, starts, reads: answers, failed, lastReadCpuMs: this.lastCpuMs, ...(lastError ? { lastError } : {}) };
  }
}
