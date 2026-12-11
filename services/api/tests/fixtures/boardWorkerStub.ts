/**
 * A stand-in for boardWorker.ts, for the tests of boardThread.ts: it answers as the worker
 * does and reads nothing. Written in TypeScript on purpose: the thread must be able to run it.
 *   nowMs 1  an answer        nowMs 2  no answer        nowMs 3  the worker dies
 */

import { parentPort, workerData } from "node:worker_threads";
import type { BoardAnswer, BoardAsk, BoardSettings } from "../../src/sportsVenues/boardThread";

const settings: BoardSettings = (workerData as { settings: BoardSettings }).settings;

parentPort?.on("message", (ask: BoardAsk) => {
  if (ask.nowMs === 2) return;
  if (ask.nowMs === 3) throw new Error("the stub was asked to die");
  const answer: BoardAnswer = {
    id: ask.id,
    games: [{ key: "nba:DEN:GSW:2026-12-10", league: "nba", awayCode: "DEN", homeCode: "GSW", awayName: "Denver Nuggets", homeName: "Golden State Warriors", startsAt: new Date(0).toISOString(), startSource: "venue", listings: [] }],
    health: { kalshi: { ok: true, ms: settings.deadlineMs } },
    pairs: [["E", { away: "A", home: "H" }]],
    polyUsMarkets: [],
    tookMs: 1,
    cpuMs: 1,
  };
  parentPort?.postMessage(answer);
});
