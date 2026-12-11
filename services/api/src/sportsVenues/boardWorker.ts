/**
 * THE BOARD, READ ON A THREAD OF ITS OWN (boardThread.ts starts this file as a worker).
 *
 * One read of the board is a few megabytes of the venues' lists to take apart. On the
 * recorder's own thread that is a pause in which nothing else is read or stamped; here it is
 * nobody's pause. This thread keeps what a read reuses (Crypto.com's events, each game's market
 * on Polymarket US) and answers each request with the games, what each source said, and
 * Crypto.com's two contracts of each event.
 *
 * Read-only: public market data. Nothing here can place an order.
 */

import { parentPort, workerData } from "node:worker_threads";
import { newCryptocomCache, readBoard, type BoardHealth } from "./boardRead";
import type { BoardAnswer, BoardAsk, BoardSettings } from "./boardThread";
import type { PolyUsMarkets } from "./readers";

const settings = (workerData as { settings: BoardSettings }).settings;
const cryptocomCache = newCryptocomCache();
const polyUsMarkets: PolyUsMarkets = new Map();

parentPort?.on("message", (ask: BoardAsk) => {
  const health: BoardHealth = {};
  const t0 = Date.now();
  const cpu0 = process.cpuUsage();
  const done = (more: Pick<BoardAnswer, "games" | "error">): void => {
    const cpu = process.cpuUsage(cpu0);
    const answer: BoardAnswer = { id: ask.id, health, pairs: [...cryptocomCache.pairs], polyUsMarkets: [...polyUsMarkets], tookMs: Date.now() - t0, cpuMs: Math.round((cpu.user + cpu.system) / 1000), ...more };
    parentPort?.postMessage(answer);
  };
  readBoard({ nowMs: ask.nowMs, ...settings, cryptocomCache, polyUsMarkets, listingsOnly: true }, health).then(
    (games) => done({ games }),
    (err) => done({ games: null, error: String((err as Error)?.message ?? err).slice(0, 160) }),
  );
});
