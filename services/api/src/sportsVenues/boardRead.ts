/**
 * ONE READ OF THE BOARD: Kalshi's games (the spine), then each game looked up on the other
 * venues, side by side. What the collector does once a cycle, and what the play recorder that
 * runs alone does to learn which games are about to be played.
 *
 * Each source has a ceiling: past it the source is written down as not answering and the read
 * goes on without it. Read-only: public market-data endpoints.
 */

import { newCryptocomCache, readCryptocomListings, type CryptocomCache, type CryptocomFee } from "./cryptocom";
import { readProphetXListings } from "./prophetx";
import { assembleGames, readKalshiGames, readNovigListings, readPolyUsListings, type KalshiGame, type PolyUsMarkets } from "./readers";
import type { Game, Snapshot, VenueListing } from "./types";

export type BoardHealth = Snapshot["health"];

/** `fn` with a ceiling. Null when it failed or did not answer in time; either way `health[name]` says what happened. */
export async function timedRead<T>(name: string, health: BoardHealth, deadlineMs: number, fn: () => Promise<T>, notes: string[] = []): Promise<T | null> {
  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${deadlineMs / 1000}s`)), deadlineMs);
  });
  try {
    const v = await Promise.race([fn(), deadline]);
    health[name] = { ok: true, ms: Date.now() - t0, ...(notes.length ? { detail: [...new Set(notes)].join("; ").slice(0, 240) } : {}) };
    return v;
  } catch (err) {
    health[name] = { ok: false, ms: Date.now() - t0, detail: (err as Error).message.slice(0, 120) };
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface BoardReadOptions {
  nowMs: number;
  /** games starting within this long */
  horizonMs: number;
  /** another horizon for the leagues it names, by league; one not named keeps `horizonMs` */
  horizonMsOf?: Record<string, number>;
  /** also the games of an Eastern date this far back that Kalshi still has open: the ones played past midnight */
  backMs?: number;
  /** the ceiling on each source */
  deadlineMs: number;
  /** Crypto.com's events and the two contracts of each game, kept between reads */
  cryptocomCache: CryptocomCache;
  cryptocomFee: CryptocomFee;
  /** each game's market on Polymarket US, kept between reads; with none every read looks every game up again */
  polyUsMarkets?: PolyUsMarkets;
  /**
   * The caller wants which games there are and each venue's name for them, and reads their
   * prices itself: Kalshi's sizes and Polymarket US's books are not read.
   */
  listingsOnly?: boolean;
}

/** The games on the board now, each with every venue that lists it. `health` is filled in, one entry a source. */
export async function readBoard(opts: BoardReadOptions, health: BoardHealth): Promise<Game[]> {
  const { nowMs, deadlineMs } = opts;
  const kalshi: KalshiGame[] = (await timedRead("kalshi", health, deadlineMs, () => readKalshiGames({ nowMs, horizonMs: opts.horizonMs, horizonMsOf: opts.horizonMsOf, backMs: opts.backMs, depth: !opts.listingsOnly }))) ?? [];
  const games = kalshi.map((k) => k.game);
  const prophetxNotes: string[] = [];
  const cryptocomNotes: string[] = [];
  const [poly, novig, prophetx, cryptocom] = await Promise.all([
    timedRead("polymarket_us", health, deadlineMs, () => readPolyUsListings(games, fetch, 6, { markets: opts.polyUsMarkets, books: !opts.listingsOnly, nowMs })),
    timedRead("novig", health, deadlineMs, () => readNovigListings(games, { nowMs })),
    timedRead("prophetx", health, deadlineMs, () => readProphetXListings(games, { notes: prophetxNotes }), prophetxNotes),
    timedRead("cryptocom", health, deadlineMs, () => readCryptocomListings(games, { nowMs, notes: cryptocomNotes, cache: opts.cryptocomCache, fee: opts.cryptocomFee }), cryptocomNotes),
  ]);
  const none = new Map<string, VenueListing>();
  return assembleGames(kalshi, poly ?? none, novig ?? none, prophetx ?? none, cryptocom ?? none);
}

export { newCryptocomCache };
