/**
 * THE REPLAY'S OWN THREAD, as the recorder that runs alone sees it (playKeeper.ts): the page
 * and the record's data are worked from the files here, so that opening the page while games
 * are being played does not hold up a single read.
 *
 * The thread is started by the first request and ended when nothing has been asked of it for
 * five minutes, which gives its memory back between visits. Its heap has a ceiling of its own
 * (workThread.ts): a replay too large for it fails that request, and the recorder goes on.
 *
 * Memory is the one thing the two still share. An evening of twelve full games (nine megabytes
 * of lines each) took the process 210 MB more while it was worked, and the service is started
 * again past PLAY_RECORDER_MAX_RSS_MB, which is a hole in every game. So the thread is not
 * started when the process is already within PLAY_THREAD_ROOM_MB of that: the request is
 * refused in words instead.
 */

import type { PlayAnswer } from "./playWork";
import { WorkThread } from "./workThread";

export interface ReplayAsk {
  id: number;
  path: string;
  params: Array<[string, string]>;
  nowMs: number;
}

export interface ReplayAnswer extends PlayAnswer {
  id: number;
  tookMs: number;
  /** processor time the thread spent on this request */
  cpuMs: number;
}

export interface PlayThreadOptions {
  /** the record's folder */
  dir: string;
  /** a request with no answer in this long ends the thread */
  timeoutMs?: number;
  /** megabytes the thread's heap may reach before it is ended */
  heapMb?: number;
  /** the thread is ended when nothing has been asked of it for this long */
  idleMs?: number;
  /** megabytes at which the process is stopped to be started again; the thread is not started within PLAY_THREAD_ROOM_MB of it. Unset: no such check */
  maxRssMb?: number;
  /** test seam: megabytes the process holds now */
  rssMb?: () => number;
  /** test seam: the worker's file, in place of playWorker.ts */
  file?: URL;
  log?: (line: string) => void;
}

export const PLAY_THREAD_HEAP_MB = 96;
export const PLAY_THREAD_IDLE_MS = 5 * 60_000;
/** megabytes the process must have to spare below its stop before the thread is started */
export const PLAY_THREAD_ROOM_MB = 220;

export class PlayThread {
  private readonly thread: WorkThread<Omit<ReplayAsk, "id">, ReplayAnswer>;
  private last: { tookMs: number; cpuMs: number } | null = null;
  private readonly maxRssMb: number;
  private readonly rssMb: () => number;
  private refused = 0;

  constructor(opts: PlayThreadOptions) {
    this.maxRssMb = opts.maxRssMb ?? 0;
    this.rssMb = opts.rssMb ?? (() => Math.round(process.memoryUsage().rss / 1_048_576));
    this.thread = new WorkThread({
      file: opts.file ?? new URL("./playWorker.ts", import.meta.url),
      what: "the replay's thread",
      data: { dir: opts.dir },
      timeoutMs: opts.timeoutMs ?? 90_000,
      heapMb: opts.heapMb ?? PLAY_THREAD_HEAP_MB,
      idleMs: opts.idleMs ?? PLAY_THREAD_IDLE_MS,
      log: opts.log,
    });
  }

  /** One request worked on the thread. Rejects when the thread cannot be started, ends, or does not answer in time. */
  async answer(path: string, params: URLSearchParams, nowMs: number): Promise<PlayAnswer> {
    if (this.maxRssMb > 0 && !this.thread.health().running) {
      const held = this.rssMb();
      if (held > this.maxRssMb - PLAY_THREAD_ROOM_MB) {
        this.refused += 1;
        throw new Error(`memory is short: the service holds ${held} MB and is started again past ${this.maxRssMb}, and a replay can take ${PLAY_THREAD_ROOM_MB} more`);
      }
    }
    const a = await this.thread.ask({ path, params: [...params], nowMs });
    this.last = { tookMs: a.tookMs, cpuMs: a.cpuMs };
    return { status: a.status, body: a.body };
  }

  stop(): Promise<void> {
    return this.thread.stop();
  }

  health(): Record<string, unknown> {
    const { running, starts, answers, failed, lastError } = this.thread.health();
    return { running, starts, requests: answers, failed, ...(this.refused ? { refusedForMemory: this.refused } : {}), ...(this.last ? { lastTookMs: this.last.tookMs, lastCpuMs: this.last.cpuMs } : {}), ...(lastError ? { lastError } : {}) };
  }
}
