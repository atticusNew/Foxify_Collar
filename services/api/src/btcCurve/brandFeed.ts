/**
 * The machine side of a brand's address (brand.ts): what the firm's own platform reads, and
 * the one thing it may send back.
 *
 *   GET  <base>/feed                    what can be asked, in one answer
 *   GET  <base>/feed/indexes            every index, gold and oil ladder in a line, and the
 *                                       rows outside their band
 *   GET  <base>/feed/indexes/ladder     ?event=  one ladder: its contracts, and the table of
 *                                       fair prices against the futures price (macro/feed.ts)
 *   GET  <base>/feed/indexes/contract   ?ticker= one contract, with its own row of that table
 *   GET  <base>/feed/indexes/sheet      the cleanest contracts on the reading, ten unless asked
 *                                       otherwise, each with a short table, the offset at each
 *                                       entry and the platform's own stop numbers (macro/sheet.ts)
 *   GET  <base>/feed/indexes/hedge      ?positions= the futures to hold against a whole book of
 *                                       contracts, one number a market (macro/feed.ts); the
 *                                       positions may come in the header x-positions instead,
 *                                       which keeps them out of the address
 *   GET  <base>/feed/indexes/grade      the last seven days of fair prices and listed contracts
 *                                       against what Kalshi settled, by market, time to the
 *                                       close and size, and the firm's own fills held to
 *                                       settlement the same way (macro/weekly.ts)
 *   GET  <base>/feed/pairs              the BTC contracts matched across Kalshi and Polymarket
 *                                       US: both ids, both books, what the pair costs to hold
 *                                       on both sides after both fees, and the model's price
 *                                       as a table against the index (pairsTable.ts)
 *   POST <base>/fills                   the firm's own fills, so what was shown can be set
 *                                       against what was filled
 *   GET  <base>/fills                   how many fills have been taken today, for the sender
 *                                       to check against
 *
 * THE KEY IS IN A HEADER. `Authorization: Bearer <key>` or `x-api-key: <key>`. A key in an
 * address is written to every log the request passes through; a page a person opens has no
 * other way to carry one, a program has. The feed takes the brand's key (CERIOUS_PAGE_KEY) in
 * a header and refuses it in the address, in words, so a program that puts it there is told
 * what to change. Without the key the answer is the same plain 404 as any address that does not
 * exist. The key's end (brand.ts) ends the feed with it.
 *
 * THE FILLS HAVE A KEY OF THEIR OWN (CERIOUS_FILLS_KEY). It opens that one address and nothing
 * else, the brand's key does not open it, and it may equal no other key of the service. Unset,
 * the address does not exist. It is the only address on this service that takes anything in,
 * so it is narrow on purpose: a body of 64 KB at the most, 200 fills a request, 120 requests a
 * minute, every field checked and nothing else kept, one line appended to a day file. An id
 * seen before is counted and not written twice, so a sender that is unsure may send again.
 * This service never holds a key to the firm's trading account and places no order: the
 * fills are a record sent after the fact.
 *
 * WHAT THE FEED LEAVES OUT. The same as the pages under the brand: no Lock in, no replay, no
 * scorecard, nothing made for another reader, and no input to a fair price (macro/feed.ts).
 * The one grade it does carry is of the numbers it hands over: the index fair prices and the
 * contracts it listed, against Kalshi's settlements, and the firm's own fills. A reader who
 * is asked to trade on a figure is owed how that figure has done.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { AUDIENCES, AUDIENCE_KEY_MIN, keyMatches } from "../sportsVenues/audiences";
import { brandExpired, type BrandState } from "./brand";
import { DayKeeper, listDayFiles, readLines, readablePath, utcDay, type DataHealth } from "./dayFiles";
import type { MacroCollector } from "./macro/collector";
import type { PairsCollector } from "./pairsCollector";
import { modelVolPct, type Horizon, type HorizonSet, type PairLeg, type PairsReport } from "./pairs";
import { pairsGoodUntilMs, pairsTable } from "./pairsTable";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" };

export const FILLS_FAMILY = "fills";
export const FILLS_MAX_BYTES = 64 * 1024;
export const FILLS_MAX_PER_REQUEST = 200;
export const FILLS_MAX_PER_MINUTE = 120;
/**
 * Feed calls answered in a minute, under the right key. Reading every ladder each time its table
 * runs out is well under this; a client stuck in a loop is not, and this service is small.
 */
export const FEED_MAX_PER_MINUTE = 600;
/** ids remembered, so one sent twice is written once */
const FILL_IDS_KEPT = 50_000;
const FILL_RELOAD_DAYS = 3;
/** a fill stamped further ahead of our clock than this, or further back, is refused */
const FILL_AHEAD_MS = 5 * 60_000;
const FILL_BEHIND_MS = 7 * 86_400_000;

/** One fill as it is kept: what was traded, when, and which reading it was acted on, when the sender says. */
export interface StoredFill {
  v: 1;
  receivedAt: string;
  id: string;
  ticker: string;
  side: "buy" | "sell";
  /** which contract the price is for; a No fill is the other side of the Yes contract at 100 minus the price */
  contract: "yes" | "no";
  priceCents: number;
  qty: number;
  at: string;
  /** the whole fee on this fill, cents, when the sender gives it */
  feeCents?: number;
  /** the `at` of the reading, or the `computedAt` of the table, the order was priced from */
  quoteAt?: string;
}

const ID = /^[A-Za-z0-9._:-]{1,80}$/;
const TICKER = /^[A-Z0-9][A-Z0-9.-]{2,79}$/;

/** One fill as sent, checked. A string is why it is refused. */
export function checkFill(raw: unknown, nowMs: number): StoredFill | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "not an object";
  const f = raw as Record<string, unknown>;
  if (typeof f.id !== "string" || !ID.test(f.id)) return "id: 1 to 80 letters, digits, dot, dash, colon or underscore";
  if (typeof f.ticker !== "string" || !TICKER.test(f.ticker)) return "ticker: the Kalshi ticker, capitals";
  if (f.side !== "buy" && f.side !== "sell") return 'side: "buy" or "sell"';
  const contract = f.contract === undefined ? "yes" : f.contract;
  if (contract !== "yes" && contract !== "no") return 'contract: "yes" or "no"';
  if (typeof f.priceCents !== "number" || !(f.priceCents > 0 && f.priceCents < 100)) return "priceCents: a number between 0 and 100";
  if (typeof f.qty !== "number" || !(f.qty > 0 && f.qty <= 10_000_000)) return "qty: a number above 0";
  const at = typeof f.at === "string" ? Date.parse(f.at) : NaN;
  if (!Number.isFinite(at)) return "at: the time of the fill, as 2026-12-01T15:04:05.123Z";
  if (at > nowMs + FILL_AHEAD_MS) return "at: ahead of this service's clock";
  if (at < nowMs - FILL_BEHIND_MS) return "at: more than seven days ago";
  if (f.feeCents !== undefined && (typeof f.feeCents !== "number" || !(f.feeCents >= 0 && f.feeCents <= 1_000_000_000))) return "feeCents: a number, 0 or more";
  const quoteAt = f.quoteAt === undefined ? NaN : typeof f.quoteAt === "string" ? Date.parse(f.quoteAt) : -1;
  if (quoteAt === -1 || (f.quoteAt !== undefined && !Number.isFinite(quoteAt))) return "quoteAt: a time, as 2026-12-01T15:04:05Z";
  return {
    v: 1,
    receivedAt: new Date(nowMs).toISOString(),
    id: f.id,
    ticker: f.ticker,
    side: f.side,
    contract,
    priceCents: Math.round(f.priceCents * 10_000) / 10_000,
    qty: Math.round(f.qty * 10_000) / 10_000,
    at: new Date(at).toISOString(),
    ...(f.feeCents !== undefined ? { feeCents: Math.round((f.feeCents as number) * 10_000) / 10_000 } : {}),
    ...(Number.isFinite(quoteAt) ? { quoteAt: new Date(quoteAt).toISOString() } : {}),
  };
}

export interface BrandFeedOptions {
  /** the key of the fills address; unset, short, or equal to another key of the service: that address is off */
  fillsKey?: string;
  /** every other key of the service, the brand's own included */
  otherKeys?: readonly string[];
  /** where the fills are kept */
  dataDir: string;
  now?: () => number;
  log?: (line: string) => void;
  /** test seam */
  keeper?: { appendImpl?: (path: string, data: string) => void };
}

export interface BrandFeedHost {
  brand: BrandState;
  pairs: Pick<PairsCollector, "latest"> | null;
  indexes?: Pick<MacroCollector, "feed"> | null;
}

/** The key a request carries in a header, or null. */
export function headerKey(req: Pick<IncomingMessage, "headers">): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const m = /^Bearer\s+(\S+)\s*$/i.exec(auth);
    if (m) return m[1];
  }
  const x = req.headers["x-api-key"];
  return typeof x === "string" && x.trim() ? x.trim() : null;
}

const legOf = (l: PairLeg | null) => l && ({ id: l.id, bidCents: l.bidCents, askCents: l.askCents, bidQty: l.bidQty, askQty: l.askQty, feeTheta: l.feeTheta, readAgeSec: l.read?.ageSec ?? null });

export const PAIRS_TABLE_USE =
  "modelAt[i] and modelAtEnd[i] are our model's price of Yes, in cents, with the index at table.from + i * table.step: modelAt as of table.computedAt, modelAtEnd as of table.validUntil. Take your own live figure for the index, read between the two nearest entries in a straight line in each, then read between those two results by your clock. Outside the table or after validUntil there is no price: ask again. No table is given inside the last minute before a close, or once it would run into that minute. The model is a yardstick, not a quote, and carries no band.";

/**
 * The matched BTC contracts on both venues, as a partner's engine is handed them: ids, books,
 * the cost of holding both sides, and each tenor's table of the model's price against the
 * index as of `nowMs` (the time the reading was priced when not given).
 */
export function pairsFeed(d: PairsReport, nowMs: number = Date.parse(d.pricedAt)): Record<string, unknown> {
  const goodUntilMs = pairsGoodUntilMs(d);
  const volPct = modelVolPct(d.regime);
  const horizon = (h: HorizonSet | null) => {
    if (!h) return null;
    const table = nowMs <= goodUntilMs ? pairsTable(h, { centerUsd: d.spotUsd, volPct, nowMs, maxValidSec: d.intervalSec, goodUntilMs }) : null;
    return {
      horizon: h.horizon,
      settlesAt: h.settlesAt,
      secondsToClose: h.secondsToClose,
      kalshiEvent: h.kalshiEvent,
      polymarketUsEvent: h.polyEvent,
      staleAfterSec: h.staleAfterSec,
      table: table ? { index: "BRTI", from: table.from, step: table.step, count: table.count, center: table.center, computedAt: table.computedAt, validUntil: table.validUntil } : null,
      pairs: h.pairs.map((p) => {
        const row = table?.rows.get(p.strike);
        return {
          strike: p.strike,
          kalshi: legOf(p.kalshi),
          polymarketUs: legOf(p.poly),
          twoSided: p.twoSided,
          freshness: p.freshness,
          // Yes on one venue and No on the other, after both fees: under 100 cents locks the difference at the size given
          bothSides: p.lock ? { yesOn: p.lock.yesOn, noOn: p.lock.noOn, yesAtCents: p.lock.yesAtCents, noAtCents: p.lock.noAtCents, feesCents: p.lock.feesCents, costCents: p.lock.costCents, edgeCents: p.lock.edgeCents, qty: p.lock.qty } : null,
          // the model's price of Yes on this reading, off `indexUsd` as of `indexAt`; the table gives it against the partner's own index
          modelCents: p.modelCents,
          ...(row ? { modelAt: row.at, modelAtEnd: row.atEnd } : {}),
        };
      }),
    };
  };
  return {
    type: "atticus.btc_pairs",
    version: 1,
    at: d.at,
    pricedAt: d.pricedAt,
    everySec: d.intervalSec,
    // the reading is current until then; past it, show nothing here as current
    goodUntil: new Date(goodUntilMs).toISOString(),
    settlesOn: d.spotSource,
    // `spotUsd` keeps the meaning it had when the feed was first handed over: the published 60-second average
    spotUsd: d.settleAvgUsd,
    settleAvgUsd: d.settleAvgUsd,
    // our estimate of the index at `indexAt`; the published average when `indexBasis` is average
    indexUsd: d.spotUsd,
    indexBasis: d.spotBasis,
    indexAt: d.spotAt,
    tableUse: PAIRS_TABLE_USE,
    horizons: (["fifteen", "hourly", "daily"] as Horizon[]).flatMap((k) => horizon(d[k]) || []),
  };
}

export class BrandFeed {
  private readonly fillsKey: string | null;
  readonly fillsOff: string | null;
  private readonly keeper: DayKeeper;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly seen = new Set<string>();
  private readonly use = { calls: 0, lastAt: null as string | null, keyInAddress: 0, overTheLimit: 0, byPath: {} as Record<string, number> };
  private feedWindow = { startMs: 0, n: 0 };
  private readonly fills = { requests: 0, accepted: 0, duplicates: 0, rejected: 0, lastAt: null as string | null, today: { day: "", accepted: 0 } };
  private window = { startMs: 0, n: 0 };

  constructor(opts: BrandFeedOptions) {
    const k = (opts.fillsKey ?? "").trim();
    this.fillsOff = !k ? "its key is not set" : k.length < AUDIENCE_KEY_MIN ? `its key is shorter than ${AUDIENCE_KEY_MIN} characters` : (opts.otherKeys ?? []).includes(k) ? "its key is the same as another key of this service" : null;
    this.fillsKey = this.fillsOff ? null : k;
    this.keeper = new DayKeeper({ dir: opts.dataDir, families: [FILLS_FAMILY], ...(opts.keeper ?? {}) });
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
  }

  /** The ids of the last few days' fills, so a fill sent again after a restart is still written once. */
  async reload(): Promise<void> {
    if (!this.fillsKey) return;
    const nowMs = this.now();
    let n = 0;
    for (const f of listDayFiles(this.keeper.dir, [FILLS_FAMILY])) {
      if (nowMs - f.dayMs > (FILL_RELOAD_DAYS + 1) * 86_400_000) continue;
      try {
        for await (const line of readLines(readablePath(f))) {
          try {
            const id = (JSON.parse(line) as { id?: unknown }).id;
            if (typeof id === "string") {
              this.remember(id);
              n += 1;
              if (utcDay(f.dayMs) === utcDay(nowMs)) this.countToday(nowMs);
            }
          } catch {
            // a torn line at the end of a file is skipped
          }
        }
      } catch (err) {
        this.log(`[partner] a fills file could not be read on start-up (${(err as Error).message.slice(0, 120)}); it is left on disk`);
      }
    }
    this.log(`[partner] fills: ${n} of the last ${FILL_RELOAD_DAYS} days reloaded`);
  }

  private remember(id: string): void {
    this.seen.add(id);
    if (this.seen.size > FILL_IDS_KEPT) this.seen.delete(this.seen.values().next().value as string);
  }

  private countToday(nowMs: number): void {
    const day = utcDay(nowMs);
    if (this.fills.today.day !== day) this.fills.today = { day, accepted: 0 };
    this.fills.today.accepted += 1;
  }

  /** What /healthz says of the feed and the fills, naming no firm. */
  health(): { feed: Record<string, unknown>; fills: string | (Record<string, unknown> & { data: DataHealth }) } {
    return {
      feed: { calls: this.use.calls, lastAt: this.use.lastAt, byPath: this.use.byPath, keySentInAddress: this.use.keyInAddress, refusedOverTheLimit: this.use.overTheLimit },
      fills: this.fillsKey ? { requests: this.fills.requests, accepted: this.fills.accepted, duplicates: this.fills.duplicates, rejected: this.fills.rejected, lastAt: this.fills.lastAt, data: this.keeper.health(this.now()) } : `off: ${this.fillsOff}`,
    };
  }

  /** True when the address is the feed's or the fills', answered or refused; false leaves it to the pages. */
  serve(req: IncomingMessage, res: ServerResponse, url: URL, sub: string, host: BrandFeedHost): boolean {
    const isFeed = sub === "/feed" || sub.startsWith("/feed/");
    const isFills = sub === "/fills";
    if (!isFeed && !isFills) return false;
    const { brand } = host;
    const json = (status: number, body: unknown, extra: Record<string, string> = {}): true => {
      res.writeHead(status, { ...JSON_HEADERS, ...extra });
      res.end(JSON.stringify(body));
      return true;
    };
    const notFound = (): true => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return true;
    };
    const method = req.method ?? "GET";
    const given = headerKey(req);
    const nowMs = this.now();
    if (isFills) {
      if (!this.fillsKey || !keyMatches(given, this.fillsKey)) return notFound();
      if (brand.key && brandExpired(brand, nowMs)) return json(410, { ok: false, error: "this key has expired" });
      if (method === "GET" || method === "HEAD") return json(200, { ok: true, day: utcDay(nowMs), acceptedToday: this.fills.today.day === utcDay(nowMs) ? this.fills.today.accepted : 0, lastAt: this.fills.lastAt });
      if (method !== "POST") return json(405, { ok: false, error: "POST the fills, or GET the count" }, { allow: "GET, POST" });
      this.takeFills(req, json);
      return true;
    }
    if (!brand.key) return notFound();
    if (!keyMatches(given, brand.key)) {
      // the right key in the wrong place is told what to change; anything else is an address that does not exist
      if (keyMatches(url.searchParams.get("k"), brand.key)) {
        this.use.keyInAddress += 1;
        return json(400, { ok: false, error: "send the key in a header, not in the address: Authorization: Bearer <key>, or x-api-key: <key>" });
      }
      return notFound();
    }
    if (method !== "GET" && method !== "HEAD") return json(405, { ok: false, error: "the feed is read with GET" }, { allow: "GET" });
    if (brandExpired(brand, nowMs)) return json(410, { ok: false, error: "this key has expired" });
    if (nowMs - this.feedWindow.startMs >= 60_000) this.feedWindow = { startMs: nowMs, n: 0 };
    this.feedWindow.n += 1;
    if (this.feedWindow.n > FEED_MAX_PER_MINUTE) {
      this.use.overTheLimit += 1;
      const waitSec = Math.max(1, Math.ceil((this.feedWindow.startMs + 60_000 - nowMs) / 1000));
      return json(429, { ok: false, error: `more than ${FEED_MAX_PER_MINUTE} calls in a minute: read a ladder once each time its table runs out, not on every tick` }, { "retry-after": String(waitSec) });
    }
    const path = sub.slice("/feed".length) || "/";
    const count = (): void => {
      this.use.calls += 1;
      this.use.lastAt = new Date(nowMs).toISOString();
      this.use.byPath[path] = (this.use.byPath[path] ?? 0) + 1;
    };
    if (path === "/") {
      count();
      return json(200, this.index(brand, host));
    }
    if (path === "/pairs") {
      if (!host.pairs) return notFound();
      count();
      const d = host.pairs.latest;
      return d ? json(200, pairsFeed(d, nowMs)) : json(503, { ok: false, error: "warming up: the first reading is in progress" });
    }
    // a book of positions may come in a header, for the reason the key does: an address is written to every log it passes through
    const sent = req.headers["x-positions"];
    if (path === "/indexes/hedge" && typeof sent === "string" && sent.trim()) url.searchParams.set("positions", sent);
    const got = host.indexes?.feed(path, url) ?? null;
    if (!got) return notFound();
    count();
    return json(got.status, got.body);
  }

  private index(brand: BrandState, host: BrandFeedHost): Record<string, unknown> {
    const at = (p: string): string => `${brand.base}${p}`;
    return {
      type: "atticus.feed",
      version: 1,
      at: new Date(this.now()).toISOString(),
      key: "Send the key in a header on every call: Authorization: Bearer <key>, or x-api-key: <key>. A key in the address is refused.",
      calls: [
        ...(host.indexes
          ? [
              { get: at("/feed/indexes"), what: "Every S&P 500, Nasdaq 100, gold and oil ladder on Kalshi in one line each, and the contracts outside their fair band. Read once a minute." },
              { get: at("/feed/indexes/ladder?event=<Kalshi event ticker>"), what: "One ladder: each contract's Kalshi book, fair price, band and room to quote, and the table of fair prices against the futures price. Good until table.validUntil." },
              { get: at("/feed/indexes/contract?ticker=<Kalshi ticker>"), what: "One contract, with its own row of the table." },
              { get: at("/feed/indexes/grade"), what: "The last seven days against what Kalshi settled: the contracts listed outside their band held to settlement on paper, and the fair price against Kalshi's own middle price, by market, by time to the close and by size; and your own fills, once sent, held to settlement the same way. 202 while the first one is read. Read once an hour at the most." },
              { get: at("/feed/indexes/hedge?positions=<Kalshi ticker>:<contracts of Yes held>,..."), what: "The futures to hold against a whole book of contracts: one number for each market, at our reading's futures price and at a row of futures prices around it, with the positions that could not be hedged listed apart. Under 0 is sold; a No bought is a Yes sold. The positions may be sent in the header x-positions instead of the address. They are answered and not kept. Good until each table.validUntil." },
              { get: at("/feed/indexes/sheet"), what: "The cleanest contracts on the reading in one answer, ten unless asked otherwise, each with its own short table of fair price, band and offset against the futures price, and your own stop numbers once they are given. contracts=, rows= and perLadder= change the counts. Good until each table.validUntil." },
            ]
          : []),
        ...(host.pairs ? [{ get: at("/feed/pairs"), what: "The BTC contracts matched across Kalshi and Polymarket US: both ids, both books, what holding both sides costs after both fees, and a table of our model's price against the index. Read every everySec; a table is good until its validUntil." }] : []),
      ],
      fills: this.fillsKey
        ? { post: at("/fills"), key: "A separate key, for this address only, sent the same way.", what: `Your own fills, after the fact: {"fills":[{"id","ticker","side":"buy"|"sell","contract":"yes"|"no","priceCents","qty","at","feeCents","quoteAt"}]}. Up to ${FILLS_MAX_PER_REQUEST} a call. An id sent twice is kept once.` }
        : null,
      notes: ["Prices are in cents of one dollar. Times are UTC.", "Nothing here places an order or holds a key to a trading account.", "A ladder that is not graded is shown and nothing on it is marked: its fair prices are not to be traded on as they stand. It carries no table, with one exception: where the reason given is that our own price is delayed, the table is still there and is read with your live price.", "How late our own price is depends on the hour: for the S&P 500 and the Nasdaq 100 in New York trading hours it is the index itself, a few seconds old; at other hours, and for gold and oil, it is a futures price that prints about ten minutes late. reference.printedAt on a ladder or a contract says when. The fair price in a message is as of that print. The table read with your live price is as of now.", "The list of ladders is current until its goodUntil, and a table until its validUntil. Past either, or on any answer other than 200, show nothing as current.", `No more than ${FEED_MAX_PER_MINUTE} calls a minute. Past that the answer is 429 with a retry-after header.`],
    };
  }

  private takeFills(req: IncomingMessage, json: (status: number, body: unknown, extra?: Record<string, string>) => true): void {
    const nowMs = this.now();
    if (nowMs - this.window.startMs >= 60_000) this.window = { startMs: nowMs, n: 0 };
    this.window.n += 1;
    if (this.window.n > FILLS_MAX_PER_MINUTE) {
      req.resume();
      json(429, { ok: false, error: `more than ${FILLS_MAX_PER_MINUTE} requests in a minute: send up to ${FILLS_MAX_PER_REQUEST} fills in one` }, { "retry-after": "30" });
      return;
    }
    this.fills.requests += 1;
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > FILLS_MAX_BYTES) {
      req.resume();
      json(413, { ok: false, error: `the body is over ${FILLS_MAX_BYTES / 1024} KB: send fewer fills in one call` });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (status: number, body: unknown): void => {
      if (done) return;
      done = true;
      json(status, body);
    };
    req.on("data", (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > FILLS_MAX_BYTES) {
        finish(413, { ok: false, error: `the body is over ${FILLS_MAX_BYTES / 1024} KB: send fewer fills in one call` });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => finish(400, { ok: false, error: "the body could not be read" }));
    req.on("end", () => {
      if (done) return;
      let doc: unknown;
      try {
        doc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        finish(400, { ok: false, error: 'the body is not JSON: send {"fills":[...]}' });
        return;
      }
      const list = Array.isArray(doc) ? doc : doc && typeof doc === "object" && Array.isArray((doc as { fills?: unknown }).fills) ? (doc as { fills: unknown[] }).fills : null;
      if (!list) {
        finish(400, { ok: false, error: 'send {"fills":[...]}' });
        return;
      }
      if (list.length > FILLS_MAX_PER_REQUEST) {
        finish(413, { ok: false, error: `more than ${FILLS_MAX_PER_REQUEST} fills in one call` });
        return;
      }
      finish(200, this.keep(list, this.now()));
    });
  }

  /** Check each fill, write the new ones, and say what became of every one. */
  keep(list: unknown[], nowMs: number): { ok: boolean; accepted: number; duplicates: number; rejected: Array<{ index: number; id: string | null; why: string }>; notWritten: number } {
    let accepted = 0;
    let duplicates = 0;
    let notWritten = 0;
    const rejected: Array<{ index: number; id: string | null; why: string }> = [];
    list.forEach((raw, index) => {
      const f = checkFill(raw, nowMs);
      if (typeof f === "string") {
        const id = raw && typeof raw === "object" && typeof (raw as { id?: unknown }).id === "string" ? String((raw as { id: string }).id).slice(0, 80) : null;
        rejected.push({ index, id, why: f });
        return;
      }
      if (this.seen.has(f.id)) {
        duplicates += 1;
        return;
      }
      // remembered only once it is on disk: a fill that could not be written can be sent again
      if (!this.keeper.append(FILLS_FAMILY, nowMs, JSON.stringify(f), nowMs)) {
        notWritten += 1;
        return;
      }
      this.remember(f.id);
      this.countToday(nowMs);
      accepted += 1;
    });
    this.fills.accepted += accepted;
    this.fills.duplicates += duplicates;
    this.fills.rejected += rejected.length;
    if (accepted) this.fills.lastAt = new Date(nowMs).toISOString();
    return { ok: notWritten === 0, accepted, duplicates, rejected, notWritten };
  }

  /** The fills kept for the last `days` UTC days, today included, oldest first: what the weekly grade holds to settlement. */
  async recent(days: number): Promise<StoredFill[]> {
    const nowMs = this.now();
    const out: StoredFill[] = [];
    for (let back = Math.max(1, Math.floor(days)) - 1; back >= 0; back -= 1) out.push(...(await this.day(utcDay(nowMs - back * 86_400_000))));
    return out;
  }

  /** The fills kept for one UTC day, oldest first, for the service's own reader. */
  async day(day: string): Promise<StoredFill[]> {
    const out: StoredFill[] = [];
    for (const f of listDayFiles(this.keeper.dir, [FILLS_FAMILY])) {
      if (utcDay(f.dayMs) !== day) continue;
      for await (const line of readLines(readablePath(f))) {
        try {
          out.push(JSON.parse(line) as StoredFill);
        } catch {
          // a torn line is skipped
        }
      }
    }
    return out;
  }
}

/**
 * The feed as the environment sets it. The fills address is off until its key
 * (CERIOUS_FILLS_KEY) is set, long enough, and no other key of the service: not the service's
 * own, not the brand's, not the key of any page made for one reader.
 */
export function brandFeedFromEnv(brand: BrandState, env: NodeJS.ProcessEnv, dataDir: string): BrandFeed {
  const others = [env.BTC_CURVE_TOKEN, env[brand.keyEnv], ...AUDIENCES.map((a) => env[a.keyEnv])].flatMap((k) => ((k ?? "").trim() ? [(k as string).trim()] : []));
  return new BrandFeed({ fillsKey: env[`${brand.id.toUpperCase()}_FILLS_KEY`], otherKeys: others, dataDir });
}
