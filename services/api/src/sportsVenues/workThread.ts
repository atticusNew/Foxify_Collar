/**
 * A THREAD OF ITS OWN for work that would otherwise hold up the thread the play record is
 * stamped on: the read of the board (boardThread.ts) and the replay of the record
 * (playThread.ts). Ask, and get the answer back.
 *
 * The thread is started on the first ask and again after it ends for any reason. An ask that
 * has no answer in `timeoutMs` ends the thread, so one that hangs cannot hold the next. Its
 * heap has a ceiling of its own: work too large for it ends the thread and fails that ask, and
 * does not take the recorder with it. With `idleMs`, a thread asked nothing for that long is
 * ended and its memory given back; the next ask starts another.
 *
 * The worker's file is TypeScript, run by tsx as the service itself is. tsx does not reach
 * into a new thread by itself, so the thread is started on a line that registers it first.
 */

import { Worker } from "node:worker_threads";

export interface WorkThreadOptions {
  /** the worker's file */
  file: URL;
  /** how the thread is named in what it logs and fails with: "the board's thread" */
  what: string;
  /** what the worker is started with, beside its file */
  data?: Record<string, unknown>;
  /** an ask with no answer in this long ends the thread */
  timeoutMs: number;
  /** megabytes the thread's heap may reach before it is ended */
  heapMb: number;
  /** a thread asked nothing for this long is ended; the next ask starts another. Not given: it is kept */
  idleMs?: number;
  log?: (line: string) => void;
}

/** Run before the worker's file: tsx for this thread, then the file. A failure ends the thread with the error. */
const BOOT = `const { workerData } = require("node:worker_threads");
const load = workerData.typescript ? import("tsx/esm/api").then((m) => m.register()) : Promise.resolve();
load.then(() => import(workerData.entry)).catch((err) => setImmediate(() => { throw err; }));`;

export class WorkThread<Ask extends object, Answer extends { id: number }> {
  private worker: Worker | null = null;
  private readonly waiting = new Map<number, { worker: Worker; resolve: (a: Answer) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
  private seq = 0;
  private stopped = false;
  private idle: NodeJS.Timeout | null = null;
  private readonly log: (line: string) => void;
  private starts = 0;
  private answers = 0;
  private failures = 0;
  private lastError = "";

  constructor(private readonly opts: WorkThreadOptions) {
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** Every ask still waiting on this thread fails; an ask made since on a newer thread is not touched. */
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

  private busy(worker: Worker): boolean {
    for (const w of this.waiting.values()) if (w.worker === worker) return true;
    return false;
  }

  private start(): Worker {
    const { file, what } = this.opts;
    const worker = new Worker(BOOT, {
      eval: true,
      workerData: { ...(this.opts.data ?? {}), entry: file.href, typescript: file.pathname.endsWith(".ts") },
      resourceLimits: { maxOldGenerationSizeMb: this.opts.heapMb },
    });
    this.starts += 1;
    worker.on("message", (a: Answer) => {
      const w = this.waiting.get(a?.id);
      if (!w) return;
      clearTimeout(w.timer);
      this.waiting.delete(a.id);
      this.answers += 1;
      if (!this.busy(worker)) {
        // between asks this thread must not be what keeps the process alive; the service's own server does that
        worker.unref();
        this.rest(worker);
      }
      w.resolve(a);
    });
    worker.on("error", (err) => this.failAll(worker, `${what} stopped: ${String((err as Error)?.message ?? err).slice(0, 160)}`));
    worker.on("exit", (code) => this.failAll(worker, `${what} ended (code ${code})`));
    return worker;
  }

  /** Nothing is waiting on the thread: with `idleMs`, it is ended if nothing is asked of it for that long. */
  private rest(worker: Worker): void {
    if (!this.opts.idleMs) return;
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      this.idle = null;
      if (this.worker !== worker || this.busy(worker)) return;
      this.worker = null;
      void worker.terminate();
    }, this.opts.idleMs);
    this.idle.unref();
  }

  /** One ask of the thread. Rejects when the thread cannot be started, ends, or does not answer in time. */
  ask(ask: Ask): Promise<Answer> {
    const { what, timeoutMs } = this.opts;
    if (this.stopped) return Promise.reject(new Error(`${what} is stopped`));
    return new Promise<Answer>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = this.worker ?? (this.worker = this.start());
      } catch (err) {
        this.failures += 1;
        this.lastError = `${what} could not be started: ${String((err as Error)?.message ?? err).slice(0, 160)}`;
        return reject(new Error(this.lastError));
      }
      if (this.idle) clearTimeout(this.idle);
      this.idle = null;
      const id = (this.seq += 1);
      const timer = setTimeout(() => {
        // an ask that hangs: the thread goes, and the next ask starts another
        this.log(`[play-keeper] ${what} gave no answer in ${Math.round(timeoutMs / 1000)}s and is ended; the next ask starts another`);
        this.failAll(worker, `${what} gave no answer in ${Math.round(timeoutMs / 1000)}s`);
        void worker.terminate();
      }, timeoutMs);
      timer.unref();
      this.waiting.set(id, { worker, resolve, reject, timer });
      worker.ref();
      worker.postMessage({ ...ask, id });
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const worker = this.worker;
    if (!worker) return;
    this.failAll(worker, `${this.opts.what} is stopped`);
    await worker.terminate();
  }

  health(): { running: boolean; starts: number; answers: number; failed: number; lastError?: string } {
    return { running: Boolean(this.worker), starts: this.starts, answers: this.answers, failed: this.failures, ...(this.lastError ? { lastError: this.lastError } : {}) };
  }
}
