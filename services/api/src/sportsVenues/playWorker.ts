/**
 * THE PLAY REPLAY, WORKED ON A THREAD OF ITS OWN (playThread.ts starts this file as a worker).
 *
 * Replaying a game is reading its whole file and walking every line of it: seconds of work for
 * an evening's games, which on the recorder's own thread would be seconds in which nothing is
 * read or stamped. Here it is nobody's pause. This thread keeps each game's findings until its
 * file is written again, as the pages did.
 *
 * Read-only: it reads the record's files and nothing else.
 */

import { parentPort, workerData } from "node:worker_threads";
import type { ReplayAnswer, ReplayAsk } from "./playThread";
import { PlayWork } from "./playWork";

const work = new PlayWork((workerData as { dir: string }).dir);

parentPort?.on("message", (ask: ReplayAsk) => {
  const t0 = Date.now();
  const cpu0 = process.cpuUsage();
  const done = (status: number, body: Record<string, unknown>): void => {
    const cpu = process.cpuUsage(cpu0);
    const answer: ReplayAnswer = { id: ask.id, status, body, tookMs: Date.now() - t0, cpuMs: Math.round((cpu.user + cpu.system) / 1000) };
    parentPort?.postMessage(answer);
  };
  work.answer(ask.path, new URLSearchParams(ask.params), ask.nowMs).then(
    (r) => done(r.status, r.body),
    (err) => done(500, { ok: false, error: `The play replay stopped: ${String((err as Error)?.message ?? err).slice(0, 160)}` }),
  );
});
