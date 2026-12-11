/**
 * THE BOARD'S OWN THREAD, as the recorder that runs alone sees it (playKeeper.ts): ask for a
 * read of the board, get the games back, and never wait on the venues' lists being taken apart.
 *
 * The thread is started on the first read and again after it ends for any reason. A read that
 * has not answered in `timeoutMs` ends the thread, so one that hangs cannot hold the next. The
 * caller decides what a failure costs: the keeper reads the board itself that once.
 *
 * The worker's file is TypeScript, run by tsx as the service itself is. tsx does not reach
 * into a new thread by itself, so the thread is started on a line that registers it first.
 */

import { Worker } from "node:worker_threads";
import type { BoardHealth, BoardReadOptions } from "./boardRead";
import type { PolyUsMarkets } from "./readers";
import type { Game, Side } from "./types";

/** What every read of the board uses; a read adds the time. */
export type BoardSettings = Pick<BoardReadOptions, "horizonMs" | "backMs" | "deadlineMs" | "cryptocomFee">;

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

/** Run before the worker's file: tsx for this thread, then the file. A failure ends the thread with the error. */
const BOOT = `const { workerData } = require("node:worker_threads");
const load = workerData.typescript ? import("tsx/esm/api").then((m) => m.register()) : Promise.resolve();
load.then(() => import(workerData.entry)).catch((err) => setImmediate(() => { throw err; }));`;

export class BoardThread {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, { worker: Worker; resolve: (a: BoardAnswer) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
  private seq = 0;
  private stopped = false;
  private readonly timeoutMs: number;
  private readonly heapMb: number;
  private readonly entry: URL;
  private readonly log: (line: string) => void;
  private starts = 0;
  private answers = 0;
  private failures = 0;
  private lastError = "";
  private lastCpuMs = 0;

  constructor(private readonly opts: BoardThreadOptions) {
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.heapMb = opts.heapMb ?? 96;
    this.entry = opts.file ?? new URL("./boardWorker.ts", import.meta.url);
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** Every read still waiting on this thread fails; a read made since on a newer thread is not touched. */
  private failAll(worker: Worker, why: string): void {
    if (this.worker === worker) this.worker = null;
    for (const [id, w] of [...this.waiting]) {
      if (w.worker !== worker) continue;
      this.lastError = why;
      clearTimeout(w.timer);
      this.waiting.delete(id);
      this.failures += 1;
      w.reject(new Error(why));
    }
  }

  private start(): Worker {
    const worker = new Worker(BOOT, {
      eval: true,
      workerData: { entry: this.entry.href, typescript: this.entry.pathname.endsWith(".ts"), settings: this.opts.settings },
      resourceLimits: { maxOldGenerationSizeMb: this.heapMb },
    });
    this.starts += 1;
    const gone = (why: string): void => this.failAll(worker, why);
    worker.on("message", (a: BoardAnswer) => {
      const w = this.waiting.get(a?.id);
      if (!w) return;
      clearTimeout(w.timer);
      this.waiting.delete(a.id);
      this.answers += 1;
      this.lastCpuMs = a.cpuMs;
      // between reads this thread must not be what keeps the process alive; the service's own server does that
      if (![...this.waiting.values()].some((x) => x.worker === worker)) worker.unref();
      w.resolve(a);
    });
    worker.on("error", (err) => gone(`the board's thread stopped: ${String((err as Error)?.message ?? err).slice(0, 160)}`));
    worker.on("exit", (code) => gone(`the board's thread ended (code ${code})`));
    return worker;
  }

  /** One read of the board on the thread. Rejects when the thread cannot be started, ends, or does not answer in time. */
  read(nowMs: number): Promise<BoardAnswer> {
    if (this.stopped) return Promise.reject(new Error("the board's thread is stopped"));
    return new Promise<BoardAnswer>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = this.worker ?? (this.worker = this.start());
      } catch (err) {
        this.failures += 1;
        this.lastError = `the board's thread could not be started: ${String((err as Error)?.message ?? err).slice(0, 160)}`;
        return reject(new Error(this.lastError));
      }
      const id = (this.seq += 1);
      const timer = setTimeout(() => {
        // a read that hangs: the thread goes, and the next read starts another
        this.log(`[play-keeper] the board's thread gave no answer in ${Math.round(this.timeoutMs / 1000)}s and is ended; the next read starts another`);
        this.failAll(worker, `the board's thread gave no answer in ${Math.round(this.timeoutMs / 1000)}s`);
        void worker.terminate();
      }, this.timeoutMs);
      timer.unref();
      this.waiting.set(id, { worker, resolve, reject, timer });
      worker.ref();
      const ask: BoardAsk = { id, nowMs };
      worker.postMessage(ask);
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const worker = this.worker;
    if (!worker) return;
    this.failAll(worker, "the board's thread is stopped");
    await worker.terminate();
  }

  health(): Record<string, unknown> {
    return { running: Boolean(this.worker), starts: this.starts, reads: this.answers, failed: this.failures, lastReadCpuMs: this.lastCpuMs, ...(this.lastError ? { lastError: this.lastError } : {}) };
  }
}
