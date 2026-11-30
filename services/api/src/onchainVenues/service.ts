/**
 * The cycle and the routes of the on-chain venues page.
 *
 * Discovery runs beside the book cycle, never inside it, so a slow catalog read does not hold
 * the prices back. The page is behind a key of its own. Nothing is written to disk: the page
 * shows the last read and keeps no history.
 *
 * The demo (/demo and /demo/api/positions) is the one thing open without the key. It carries
 * a position's row and its amounts (its value now, what each size of lock pays, when, and what
 * it leaves riding, and the level and return of each rule a holder can set): no book, no level of a book, no cost, and no venue
 * named but the one a position is held on.
 */

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AggregatorClient, aggregatorConfigFromEnv, readSnapshots, signerFromSecret } from "../eventCollar/crossVenue/aggregatorMarkets";
import { buildBoard, type Board } from "./board";
import { buildDemo, type DemoMemo } from "./demo";
import { renderOnchainDemoHtml } from "./demoHtml";
import { OnchainFeed, catalogState, whyNoGames, type BookReader, type FeedSource } from "./feed";
import { renderOnchainHtml, type PageData } from "./html";
import { readLimitlessPublicGames } from "./limitlessPublic";
import type { FeedHealth, Snapshot } from "./types";

/** a key shorter than this can be guessed: the page stays off */
export const PAGE_KEY_MIN = 16;

const same = (given: string, key: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * A generated key can hold a plus sign, and a plus sign in a link's query is read as a space.
 * So a key pasted into a link as it stands arrives with its plus signs turned to spaces: that
 * is taken as the same key. Nothing else is: a key holds no spaces of its own.
 */
export function keyMatches(given: string | null, key: string): boolean {
  if (given === null || !key) return false;
  const asGiven = same(given, key);
  const plusRestored = same(given.replace(/ /g, "+"), key);
  return asGiven || plusRestored;
}

export interface ServiceOptions {
  /** null when the feed key is not set: the page says so and reads nothing */
  feed: OnchainFeed | null;
  /** the page's key; empty or too short turns the page off */
  key: string;
  intervalSec?: number;
  discoverEveryMs?: number;
  horizonHours?: number;
  /** false turns the open demo off; it is on unless said otherwise */
  demo?: boolean;
  /** whether the Limitless list has a key of its own on this service, for the open check: a state, never the key */
  limitlessKey?: LimitlessKeyState;
  log?: (line: string) => void;
}

export class OnchainVenuesService {
  private readonly feed: OnchainFeed | null;
  private readonly key: string;
  private readonly keyOff: string | null;
  readonly intervalSec: number;
  private readonly discoverEveryMs: number;
  private readonly horizonHours: number;
  private readonly demoOn: boolean;
  private readonly limitlessKey: LimitlessKeyState;
  private readonly log: (line: string) => void;
  private last: { snapshot: Snapshot; board: Board } | null = null;
  /** the demo's figures as JSON, made once for each read */
  private demoJson: { at: string | null; body: string } | null = null;
  /** the size and entry price each simulated position was first given, so they hold from one read to the next */
  private readonly demoHeld: DemoMemo = new Map();
  private lastDiscoverStart = 0;
  private cycles = 0;
  private lastError: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(opts: ServiceOptions) {
    this.feed = opts.feed;
    const k = opts.key.trim();
    this.keyOff = !k ? "its key is not set" : k.length < PAGE_KEY_MIN ? `its key is shorter than ${PAGE_KEY_MIN} characters` : null;
    this.key = this.keyOff ? "" : k;
    this.intervalSec = Math.max(15, opts.intervalSec ?? 60);
    this.discoverEveryMs = Math.max(60_000, opts.discoverEveryMs ?? 10 * 60_000);
    this.horizonHours = opts.horizonHours ?? 48;
    this.demoOn = opts.demo ?? true;
    this.limitlessKey = opts.limitlessKey ?? "not set";
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** One turn: start a catalog read when one is due, then read the books of what is known. */
  async cycle(nowMs = Date.now()): Promise<void> {
    if (!this.feed) return;
    // while games are still to read the passes run back to back; after that, on the clock. None starts while the partner has asked for fewer requests.
    if (!this.feed.busy && nowMs >= this.feed.restUntil && (nowMs - this.lastDiscoverStart >= this.discoverEveryMs || this.feed.pending > 0)) {
      this.lastDiscoverStart = nowMs;
      const first = this.feed.discoveredAt === null;
      const run = this.feed.discover(nowMs).catch((err) => this.log(`[onchain-venues] discovery failed: ${(err as Error).message}`));
      // the first board needs a catalog; after that the old one serves while the new one is read
      if (first) await run;
    }
    try {
      const snapshot = await this.feed.snapshot(nowMs);
      this.last = { snapshot, board: buildBoard(snapshot) };
      this.lastError = null;
    } catch (err) {
      this.lastError = String((err as Error).message).slice(0, 200);
    }
    this.cycles += 1;
  }

  start(): void {
    if (!this.feed) {
      this.log("[onchain-venues] the feed key is not set: nothing is read");
      return;
    }
    const turn = async (): Promise<void> => {
      if (this.stopped) return;
      const t0 = Date.now();
      await this.cycle().catch((err) => this.log(`[onchain-venues] cycle failed: ${(err as Error).message}`));
      if (this.stopped) return;
      this.timer = setTimeout(turn, Math.max(5_000, this.intervalSec * 1000 - (Date.now() - t0)));
    };
    void turn();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** For /healthz, which is open: counts and states, nothing a reader could use to open the page. */
  health(): Record<string, unknown> {
    const f = this.last?.snapshot.feed;
    const d = f?.diagnostics;
    return {
      page: this.keyOff ? `off: ${this.keyOff}` : "on",
      demo: this.demoOn ? "on" : "off",
      feedKey: this.feed ? "set" : "not set",
      limitlessKey: this.limitlessKey,
      cycles: this.cycles,
      lastReadAt: this.last?.snapshot.at ?? null,
      lastError: this.lastError,
      games: this.last?.board.games.length ?? 0,
      comparable: this.last?.board.comparable ?? 0,
      // games on the board with no cover worked out, because one of each outcome is not a sure payout (fullSet.ts)
      notAFullSet: this.last?.board.games.filter((g) => g.noCover !== null).length ?? 0,
      // state says in one word why a board is empty: no_list (the partner's answer carried no list of competitions), no_competitions, no_games_in_window, reading, none_on_these_venues, or ok
      catalog: f ? { state: catalogState(f, this.last?.board.games.length ?? 0), gamesLastSeenAt: f.gamesLastSeenAt ?? null, readingSince: f.readingSince ?? null, restingUntil: f.restingUntil ?? null, readAt: f.discoveredAt, seconds: f.discoveryMs === null ? null : Math.round(f.discoveryMs / 1000), sports: f.catalog?.sports ?? null, competitions: f.competitions, gamesInWindow: f.eventsInHorizon, gamesRead: f.eventsRead, gamesStillToRead: f.eventsPending, boardLimit: f.boardCap ?? null, leftOffTheBoard: f.eventsOverCap, comparableLeftOff: f.comparableOverCap, notes: f.notes } : null,
      limitless: f ? withoutSample(f.limitless) : null,
      books: f?.books ?? null,
      // counts only: no game, market or team is named on the open check (the names are on /api/diagnostics, behind the key)
      diagnostics: d ? { games: d.games, gamesByVenue: d.gamesByVenue, gamesNamingTwo: d.gamesNamingTwo, winner: d.winner, gamesWithVenueOffWinner: d.gamesWithVenueOffWinner } : null,
    };
  }

  /** What the catalog looked like, with names: the feed's market titles, example games, Limitless markets left over. Behind the key. */
  diagnostics(): Record<string, unknown> {
    const f = this.last?.snapshot.feed;
    const notAFullSet = (this.last?.board.games ?? []).filter((g) => g.noCover !== null).map((g) => `${g.name} (${g.competition}): ${g.noCover}`);
    const games = this.last?.board.games.length ?? 0;
    // why the board is empty, with the names of the fields the partner's answer carried, and the limits its answers state
    const empty = f && games === 0 ? { why: whyNoGames(f), answer: f.catalog ?? null, gamesLastSeenAt: f.gamesLastSeenAt ?? null, readingSince: f.readingSince ?? null } : null;
    return { at: this.last?.snapshot.at ?? null, emptyBoard: empty, partnerLimits: f?.partnerLimits ?? null, restingUntil: f?.restingUntil ?? null, notAFullSet, catalog: f?.diagnostics ?? null, limitless: f?.limitless ?? null, unmatchedLimitless: this.last?.snapshot.unmatchedLimitless ?? [], notes: f?.notes ?? [] };
  }

  private pageData(): PageData {
    const empty = { capabilities: [], discoveredAt: null, discoveryMs: null, notes: [], competitions: 0, eventsInHorizon: 0, eventsRead: 0, eventsPending: 0, eventsOverCap: 0, comparableOverCap: 0, limitless: { state: "not_read" as const, markets: 0, sports: 0, matched: 0 }, books: { asked: 0, read: 0, empty: 0, errors: {}, ms: null } };
    return {
      board: this.last?.board ?? null,
      coverage: this.last?.snapshot.coverage ?? [],
      unmatchedLimitless: this.last?.snapshot.unmatchedLimitless ?? [],
      feed: this.last?.snapshot.feed ?? empty,
      hasFeed: this.feed !== null,
      intervalSec: this.intervalSec,
      horizonHours: this.horizonHours,
    };
  }

  /** The open demo: the page, and the figures it reads. Amounts only. */
  private handleDemo(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (!this.demoOn || (path !== "/demo" && path !== "/demo/api/positions")) return false;
    if (req.method && req.method !== "GET" && req.method !== "HEAD") return false;
    if (path === "/demo") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" });
      res.end(renderOnchainDemoHtml());
      return true;
    }
    const at = this.last?.snapshot.at ?? null;
    if (!this.demoJson || this.demoJson.at !== at) this.demoJson = { at, body: JSON.stringify(buildDemo(this.last?.snapshot ?? null, this.demoHeld)) };
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=10", "x-robots-tag": "noindex", "x-content-type-options": "nosniff" });
    res.end(this.demoJson.body);
    return true;
  }

  /** True when the request was answered. Without the key nothing but the demo is: the caller's 404 says the same for a wrong key and a wrong path. */
  handle(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    const path = url.pathname.replace(/\/$/, "") || "/";
    if (this.handleDemo(req, res, path)) return true;
    if (this.keyOff || !keyMatches(url.searchParams.get("k"), this.key)) return false;
    if (path === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
      res.end(renderOnchainHtml(this.pageData(), { refreshSec: this.intervalSec }));
      return true;
    }
    if (path === "/api/diagnostics") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      res.end(JSON.stringify(this.diagnostics()));
      return true;
    }
    if (path === "/api/board") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      res.end(JSON.stringify({ board: this.last?.board ?? null, coverage: this.last?.snapshot.coverage ?? [], unmatchedLimitless: this.last?.snapshot.unmatchedLimitless ?? [], feed: this.last?.snapshot.feed ?? null }));
      return true;
    }
    return false;
  }
}

const withoutSample = (l: FeedHealth["limitless"]): Omit<FeedHealth["limitless"], "unmatchedSample" | "partnerOnlySample"> => {
  const { unmatchedSample: _names, partnerOnlySample: _titles, ...counts } = l;
  return counts;
};

const positive = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** a catalog request that hangs would hold discovery for good */
const REQUEST_TIMEOUT_MS = 20_000;

/** "set": both halves are there and make a key. "unusable": they are there and do not, or only one is. Never the key itself. */
export type LimitlessKeyState = "set" | "unusable" | "not set";

/**
 * Where the feed reads from, by this service's settings; null when the feed key is not set.
 *
 * The feed key (AGGREGATOR_KEY_ID, AGGREGATOR_PRIVATE_KEY_HEX) is the partner's DATA key: the
 * catalog and the book stream. The partner gives its Limitless list only to a trade key, so that
 * one list can be asked with a second key, ONCHAIN_LIMITLESS_KEY_ID and
 * ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX. That key signs three reads and nothing else: the partner's
 * clock, once; GET /v1/limitless/markets; and, only when that list is refused to it, GET
 * /v1/whoami, so the page can say what kind of key the partner takes it for. No order code is loaded here, so this service
 * places no order with it; but a trade key can place orders for whoever holds it, so it is to be
 * the key of a pod with no money in it and no venue account tied to it, made for this alone, and
 * never the event lane's TRADE key. Unset, or unusable, the list is asked with the feed key as
 * before, and the feed falls back to Limitless's own public list when that is refused.
 */
export function onchainSourceFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): { source: FeedSource; readBooks: BookReader; limitlessKey: LimitlessKeyState } | null {
  const cfg = aggregatorConfigFromEnv(env);
  if (!cfg) return null;
  const timed: typeof fetch = (input, init) => fetchImpl(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const signer = signerFromSecret(cfg.keyId, cfg.secret);
  const client = new AggregatorClient({ host: cfg.host, signer, fetchImpl: timed });
  let listLimitlessMarkets: FeedSource["listLimitlessMarkets"] = (pageToken) => client.listLimitlessMarkets(pageToken);
  let limitlessKey: LimitlessKeyState = "not set";
  let limitlessWhoami: FeedSource["limitlessWhoami"];
  const keyId = env.ONCHAIN_LIMITLESS_KEY_ID?.trim();
  const secret = env.ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX?.trim();
  if (keyId || secret) {
    try {
      if (!keyId || !secret) throw new Error("only one of ONCHAIN_LIMITLESS_KEY_ID and ONCHAIN_LIMITLESS_PRIVATE_KEY_HEX is set");
      const list = new AggregatorClient({ host: cfg.host, signer: signerFromSecret(keyId, secret), fetchImpl: timed });
      let clockRead = false;
      listLimitlessMarkets = async (pageToken) => {
        if (!clockRead) {
          clockRead = true;
          // signed with the partner's clock, as the feed key's requests are; ours serves if it does not answer
          await list.time().catch(() => undefined);
        }
        return list.listLimitlessMarkets(pageToken);
      };
      limitlessWhoami = () => list.whoami();
      limitlessKey = "set";
    } catch (err) {
      // said on the page each time the list is due; the feed then reads the venue's own public list
      const why = `the Limitless key on this service is unusable (${String((err as Error).message).slice(0, 100)})`;
      listLimitlessMarkets = () => Promise.reject(new Error(why));
      limitlessKey = "unusable";
    }
  }
  return {
    source: {
      whoami: () => client.whoami(),
      time: () => client.time(),
      listSports: () => client.listSports(),
      listCompetitions: () => client.listCompetitions(),
      competitionsAnswer: () => client.competitionsAnswer(),
      statedLimits: () => client.statedLimits,
      listEvents: (id) => client.listEvents(id),
      listEventMarkets: (id) => client.listEventMarkets(id),
      listLimitlessMarkets,
      listLimitlessPublic: (say) => readLimitlessPublicGames({ fetchImpl, ...(env.LIMITLESS_PUBLIC_HOST ? { host: env.LIMITLESS_PUBLIC_HOST } : {}), ...(say ? { onPartial: say } : {}) }),
      limitlessKey: limitlessKey !== "not set",
      ...(limitlessWhoami ? { limitlessWhoami } : {}),
    },
    // the books are read with the feed key only
    readBooks: (markets) => readSnapshots(signer, markets, { streamUrl: cfg.streamUrl, timeoutMs: 12_000 }),
    limitlessKey,
  };
}

export function onchainServiceFromEnv(env: NodeJS.ProcessEnv = process.env): OnchainVenuesService {
  const from = onchainSourceFromEnv(env);
  const horizonHours = positive(env.ONCHAIN_VENUES_HORIZON_HOURS, 48);
  let feed: OnchainFeed | null = null;
  if (from) {
    feed = new OnchainFeed({
      source: from.source,
      readBooks: from.readBooks,
      horizonMs: horizonHours * 3_600_000,
      maxEvents: positive(env.ONCHAIN_VENUES_MAX_GAMES, 240),
      // the partner allows 10 requests a second, shared with the event services: 4 a second at the most here
      maxReadsPerPass: positive(env.ONCHAIN_VENUES_READS_PER_PASS, 600),
      paceMs: positive(env.ONCHAIN_VENUES_PACE_MS, 250),
      catalogParallel: positive(env.ONCHAIN_VENUES_PARALLEL, 3),
    });
  }
  return new OnchainVenuesService({
    feed,
    key: env.ONCHAIN_VENUES_KEY ?? "",
    intervalSec: positive(env.ONCHAIN_VENUES_INTERVAL_SEC, 60),
    discoverEveryMs: positive(env.ONCHAIN_VENUES_DISCOVER_MIN, 10) * 60_000,
    horizonHours,
    demo: !/^(off|0|false|no)$/i.test((env.ONCHAIN_DEMO ?? "").trim()),
    limitlessKey: from?.limitlessKey ?? "not set",
  });
}
