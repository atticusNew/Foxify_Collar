/**
 * The reading loop for Kalshi's index, gold and oil ladders, and its routes.
 *
 * Every cycle (60 seconds by default):
 *   1. every open ladder of every market, from Kalshi's public listing;
 *   2. the price each ladder is graded against; for gold, whose settlement index is not a
 *      future, the gap between the two as Kalshi's own settlements measure it;
 *   3. option quotes, re-read every few minutes when a source is connected; the reading's one
 *      interest rate is read off the longest-dated index options among them;
 *   4. every row graded; the rows outside their fair band after fees ranked by dollars at the
 *      size on the book;
 *   5. the live order book of the largest of those read once each, because the listing can be
 *      15 seconds old: a row whose book no longer agrees is dropped;
 *   6. the runs of readings a contract stays outside its band are stepped, and every fifth
 *      minute the rows around the money are written to a day file;
 *   7. with a Kalshi key set, the index contracts in their final hour are handed to the stream
 *      (stream.ts), which records their books as they change, between the readings.
 *
 * Once an hour it also looks at the series Kalshi has defined and lists nothing in
 * (contracts.ts, NOT_LISTED), so the day one opens is known. Nothing is priced from them.
 *
 * One market that fails is a line in the report; the others still show. Read-only: public
 * endpoints, GET only, nothing that can place an order.
 */

import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { DayKeeper, listDayFiles, maintainLines, parseBudgetMb, parseRetention, readLines, readablePath, type Budget, type DayKeeperOptions, type Retention } from "../dayFiles";
import { fetchOpenMarkets, readTopOnce } from "../kalshiLadders";
import type { PageLink } from "../pageLinks";
import { ASSETS, NOT_LISTED, type AssetSpec } from "./contracts";
import { renderMacroBody, renderMacroHtml } from "./html";
import { FOCUS_MIN_DOLLARS, renderFocusBody, renderFocusHtml } from "./focusHtml";
import { FeeCache, readAssetLadders } from "./kalshi";
import { atmIv, buildSmile, optionSourceFromEnv, type OptionSource } from "./options";
import { MINUTE_SYMBOLS, MINUTE_TENORS, MinuteBook, minuteSmile, minuteSwingFor } from "./minutes";
import { PriceBook, READER_NAME, pricesBase, readPrice, referenceFor, type ReadOptions } from "./prices";
import { GapKeeper } from "./settlementGap";
import { KalshiStream, StreamWriter, streamKeyFromEnv, type StreamKey, type StreamLine, type StreamOptions } from "./stream";
import { indexesFeed, ladderFeed, partnerOutside, partnerRow, readingGoodUntilMs, type LadderFeed, bookHedge, parsePositions } from "./feed";
import { KillBook } from "./rules";
import { renderRulesHtml } from "./rulesHtml";
import type { FillToGrade } from "./grade";
import { REPLAY_DAYS, ReplayKeeper, TICKS_HOW, TRADES_KEPT, TRADES_LISTED, keepTickFile, ticksDir, type IndexReplay, type ReplayView } from "./replay";
import { TAKEN_DEFAULT, deskNow, deskRules, takenAsk, takenCsv, takenPage, type DeskNow, type DeskRules, type DeskStream } from "./desk";
import { renderDeskNow, renderDeskNowBody, renderDeskRecord, renderDeskRules, renderTaken, type DeskFrame } from "./deskHtml";
import { TickStore, type TickFile } from "./ticks";
import { renderReplayHtml } from "./replayHtml";
import { WeeklyGrade, renderWeeklyHtml, weeklyAnswer, type WeeklyOptions } from "./weekly";
import { SHEET_DEFAULT, indexSheet, sheetAsk, sheetDefaultsFromEnv, sheetKey, sheetWords, type IndexSheet, type SheetAsk } from "./sheet";
import { GRADE_MAX_OPTION_AGE_SEC, GRADE_MAX_PRICE_AGE_SEC, buildMacroReport, nearRows, rowPayload, stepRuns, summariseEpisodes, type AssetRead, type MacroReport, type OpenRun, type OptionState } from "./report";
import type { AssetId, Episode, MacroLadder, MacroSmile, Reference } from "./types";

const LADDERS = "ladders";
const EPISODES = "episodes";
/** what the stream records (stream.ts): kept by its own keeper, for fewer days than the readings */
export const STREAM = "stream";
/** what a page says where a stream would be, with no key set */
export const STREAM_OFF_WORDS = "No stream is recorded: no Kalshi key is set (KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM). A read-only key is enough.";
/** days of stream files kept unless set: the books cannot be read again later, and they wait here for the futures ticks of the same days */
export const STREAM_RETAIN_DAYS = 30;
/** the stream watches a ladder from this long before it settles: its final hour and the run-up to it */
export const STREAM_AHEAD_MS = 75 * 60_000;

export interface StreamSettings {
  /** null: no key, the stream is off */
  key: StreamKey | null;
  /** why a key that was set is not used; said on the health check */
  problem?: string | null;
  /** contracts either side of the money watched on each ladder */
  rowsEachSide?: number;
  /** seconds between reads of the index price while contracts are watched; 0 records no price */
  priceEverySec?: number;
  /** days of stream files kept */
  retainDays?: number;
  /** the most written in one UTC day, MB; past it nothing more is written that day */
  maxMbADay?: number;
  /** test seams */
  url?: string;
  socket?: StreamOptions["socket"];
}

/**
 * The contracts the stream should hold a book for: on each S&P 500 and Nasdaq 100 ladder that
 * settles in 15 minutes or on the hour, within STREAM_AHEAD_MS, the rows around the money.
 */
export function streamWatchList(report: MacroReport, nowMs: number, rowsEachSide = 6): string[] {
  const out: string[] = [];
  for (const a of report.assets) {
    if (MINUTE_SYMBOLS[a.id] === undefined) continue;
    for (const l of a.ladders) {
      const left = Date.parse(l.settlesAt) - nowMs;
      if (!MINUTE_TENORS.includes(l.tenor) || !(left > 0) || left > STREAM_AHEAD_MS) continue;
      for (const r of nearRows(l, rowsEachSide)) out.push(r.ticker);
    }
  }
  return out;
}
const RELOAD_DAYS_MS = 3 * 86_400_000;
const EPISODES_KEPT = 2000;

export interface MacroCollectorOptions {
  intervalSec?: number;
  dataDir?: string;
  /** seconds between the rows written to the day file; the runs are stepped every cycle */
  storeEverySec?: number;
  /** seconds between reads of the option source */
  optionsEverySec?: number;
  /** option quotes older than this many hours give no fair price */
  optionsMaxAgeHours?: number;
  /** how many of the largest standouts have their live order book read each cycle */
  confirmTop?: number;
  /** a price must be this many cents outside its band, after the fee, to be listed */
  minPastBandCents?: number;
  /** on the short page (focusHtml.ts) a price outside its band is marked when it is worth this many dollars at the size there */
  focusMinDollars?: number;
  /** a market price older than this many seconds is shown and not graded against */
  maxPriceAgeSec?: number;
  /** in New York trading hours, option quotes older than this many seconds are shown and not graded against */
  maxOptionAgeSec?: number;
  /** "flat" counts time on the one flat clock for every market instead of each market's measured day (model.ts) */
  marketClock?: "measured" | "flat";
  /** false prices every contract off the option swing, as before the minute swing (minutes.ts) */
  minuteSwing?: boolean;
  /** the engine address the page's Launch starts with; the reader can change it on the page */
  launchUrl?: string;
  launchMode?: "send" | "open";
  /** how many contracts the sheet carries, entries in each of its tables and contracts from one ladder, when a call does not say (sheet.ts) */
  sheet?: SheetAsk;
  /** a partner's own stop numbers, carried on the sheet and the rule page (rules.ts); blank when not given */
  killRules?: KillBook;
  /** null: no source of option quotes connected */
  optionSource?: OptionSource | null;
  /** Kalshi's order book by stream (stream.ts); off without a key */
  stream?: StreamSettings;
  retention?: Retention;
  budget?: Budget;
  /** one market may take this long before the cycle goes on without it */
  sourceDeadlineMs?: number;
  /** New York trading days the replay runs over (replay.ts), 1 to 20 */
  replayDays?: number;
  /** test seams */
  weekly?: Pick<WeeklyOptions, "keepMs" | "pauseMs">;
  replay?: { keepMs?: number; pauseMs?: number };
  keeper?: Pick<DayKeeperOptions, "appendImpl" | "graceMs" | "compress">;
  fetchImpl?: typeof fetch;
  prices?: Pick<ReadOptions, "base" | "timeoutMs">;
  clock?: () => number;
  log?: (line: string) => void;
}

interface HeldSmiles {
  atMs: number;
  smiles: MacroSmile[];
  state: OptionState;
}

export class MacroCollector {
  readonly intervalSec: number;
  readonly dataDir: string;
  readonly minPastBandCents: number;
  readonly focusMinDollars: number;
  readonly maxPriceAgeSec: number;
  readonly maxOptionAgeSec: number;
  readonly launchUrl: string;
  readonly launchMode: "send" | "open";
  private readonly storeEveryMs: number;
  private readonly optionsEveryMs: number;
  private readonly optionsMaxAgeMs: number;
  private readonly confirmTop: number;
  private readonly deadlineMs: number;
  readonly marketClock: "measured" | "flat";
  private readonly optionSource: OptionSource | null;
  readonly minuteSwing: boolean;
  private readonly minuteBook: MinuteBook;
  private readonly stream: KalshiStream | null;
  private readonly streamWriter: StreamWriter | null;
  private readonly streamKeeper: DayKeeper | null;
  private readonly streamSettings: StreamSettings;
  private streamTimer: NodeJS.Timeout | null = null;
  private streamPriceMs = 0;
  private readonly streamPrices = new Map<string, string>();
  private streamDay = { day: "", bytes: 0, full: false };
  private readonly keeper: DayKeeper;
  private readonly fees = new FeeCache();
  private readonly fetchImpl: typeof fetch;
  private readonly priceOpts: Pick<ReadOptions, "base" | "timeoutMs">;
  private readonly clock: () => number;
  private readonly log: (line: string) => void;
  private readonly held = new Map<AssetId, HeldSmiles>();
  private readonly gaps = new Map<AssetId, GapKeeper>();
  private readonly gapSaid = new Map<AssetId, string>();
  private readonly open = new Map<string, OpenRun>();
  private finished: Episode[] = [];
  private lastStoredMs = 0;
  private lastLookedMs = 0;
  /** open contracts in each series waited on, as of the last look; empty before the first */
  private readonly notListed = new Map<string, number>();
  private collectingSince: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private html: { key: string; body: string } | null = null;
  /** what the latest reading was graded on, kept so a partner's table can be worked out between readings (feed.ts) */
  private latestReads: Map<AssetId, AssetRead> | null = null;
  private readonly tables = new Map<string, { key: string; body: LadderFeed }>();
  private readonly sheets = new Map<string, { key: string; body: IndexSheet }>();
  readonly sheetAsk: SheetAsk;
  readonly killRules: KillBook;
  /** the last seven days graded against Kalshi's settlements, built when first asked for and kept (weekly.ts) */
  readonly weekly: WeeklyGrade;
  /** the final hour of the last few trading days run again (replay.ts), built when first asked for and kept an hour */
  readonly replay: ReplayKeeper;
  latest: MacroReport | null = null;
  cycles = 0;
  lastError = "";

  constructor(opts: MacroCollectorOptions = {}) {
    this.intervalSec = Math.max(20, opts.intervalSec ?? 60);
    this.dataDir = opts.dataDir ?? "/tmp/btc-curve/indexes";
    this.storeEveryMs = Math.max(this.intervalSec, opts.storeEverySec ?? 300) * 1000;
    this.optionsEveryMs = Math.max(60, opts.optionsEverySec ?? 300) * 1000;
    this.optionsMaxAgeMs = Math.max(1, opts.optionsMaxAgeHours ?? 96) * 3_600_000;
    this.confirmTop = Math.max(0, opts.confirmTop ?? 8);
    this.minPastBandCents = Math.max(0, opts.minPastBandCents ?? 0.5);
    this.focusMinDollars = Math.max(0, opts.focusMinDollars ?? FOCUS_MIN_DOLLARS);
    this.maxPriceAgeSec = Math.max(60, opts.maxPriceAgeSec ?? GRADE_MAX_PRICE_AGE_SEC);
    this.maxOptionAgeSec = Math.max(300, opts.maxOptionAgeSec ?? GRADE_MAX_OPTION_AGE_SEC);
    this.marketClock = opts.marketClock === "flat" ? "flat" : "measured";
    this.launchUrl = opts.launchUrl ?? "";
    this.launchMode = opts.launchMode === "open" ? "open" : "send";
    this.sheetAsk = opts.sheet ?? SHEET_DEFAULT;
    this.killRules = opts.killRules ?? new KillBook();
    this.deadlineMs = Math.max(5_000, opts.sourceDeadlineMs ?? 45_000);
    this.optionSource = opts.optionSource ?? null;
    this.keeper = new DayKeeper({ dir: this.dataDir, families: [LADDERS, EPISODES], retention: opts.retention, budget: opts.budget, ...(opts.keeper ?? {}) });
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.priceOpts = opts.prices ?? {};
    this.clock = opts.clock ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.minuteSwing = opts.minuteSwing !== false;
    this.minuteBook = new MinuteBook({ fetchImpl: this.fetchImpl, base: this.priceOpts.base ?? pricesBase(), userAgent: READER_NAME, timeoutMs: this.priceOpts.timeoutMs });
    this.streamSettings = opts.stream ?? { key: null };
    const key = this.streamSettings.key;
    this.streamKeeper = key ? new DayKeeper({ dir: this.dataDir, families: [STREAM], retention: parseRetention(String(Math.max(1, Math.round(this.streamSettings.retainDays ?? STREAM_RETAIN_DAYS))), "MACRO_STREAM_RETAIN_DAYS"), ...(opts.keeper ?? {}) }) : null;
    this.streamWriter = key ? new StreamWriter((atMs, line) => this.streamWrite(atMs, line)) : null;
    this.stream = key ? new KalshiStream({ key, url: this.streamSettings.url, socket: this.streamSettings.socket, clock: this.clock, log: this.log, onEvent: (e) => this.streamWriter?.take(e) }) : null;
    this.weekly = new WeeklyGrade(this.dataDir, { clock: this.clock, fetchImpl: this.fetchImpl, log: this.log, ...(opts.weekly ?? {}) });
    this.replay = new ReplayKeeper({
      dataDir: this.dataDir,
      days: opts.replayDays ?? REPLAY_DAYS,
      // every price taken is kept, so the operator's view can sort, filter and download the list whole (desk.ts)
      listed: TRADES_KEPT,
      fetchImpl: this.fetchImpl,
      pricesBase: this.priceOpts.base,
      timeoutMs: this.priceOpts.timeoutMs,
      clock: this.clock,
      log: this.log,
      streamOff: () => (key ? null : this.streamSettings.problem ? `No stream is recorded: ${this.streamSettings.problem}.` : STREAM_OFF_WORDS),
      ...(opts.replay ?? {}),
    });
    for (const asset of ASSETS) if (asset.reference.kind === "measured") this.gaps.set(asset.id, new GapKeeper(asset, { fetchImpl: this.fetchImpl, prices: this.priceOpts }));
  }

  /** Reload the episodes of the last three days, then start the cycle. */
  start(): void {
    void this.reload()
      .catch((err) => this.log(`[indexes] the reload on start-up failed (${(err as Error).message.slice(0, 160)}); the cycle starts without it`))
      .then(() => {
        if (this.stopped) return;
        void this.maintain();
        void this.loop();
        if (this.stream) this.streamTimer = setInterval(() => void this.streamTick().catch(() => undefined), 1000);
      });
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.streamTimer) clearInterval(this.streamTimer);
    this.streamTimer = null;
    this.stream?.stop();
  }

  /** One line of the stream to its day file, up to the day's limit: past it nothing more is written until the next UTC day. */
  private streamWrite(atMs: number, line: StreamLine): void {
    const nowMs = this.clock();
    const day = new Date(nowMs).toISOString().slice(0, 10);
    if (this.streamDay.day !== day) this.streamDay = { day, bytes: 0, full: false };
    if (this.streamDay.full) return;
    const text = JSON.stringify(line);
    this.streamDay.bytes += text.length + 1;
    if (this.streamDay.bytes > Math.max(1, this.streamSettings.maxMbADay ?? 100) * 1_048_576) {
      this.streamDay.full = true;
      this.log(`[indexes] stream: the day's limit of ${this.streamSettings.maxMbADay ?? 100} MB is reached; nothing more is recorded until the next UTC day (MACRO_STREAM_MAX_MB_A_DAY)`);
      return;
    }
    // filed by when it is written, so a line Kalshi stamped just before midnight does not open yesterday's file again
    this.streamKeeper?.append(STREAM, nowMs, text, nowMs);
  }

  /**
   * Once a second while the stream runs: sizes held back are written, and every few seconds the
   * index price of each market with a watched contract is read and written beside the books, so
   * a replay has a price nearer in time than the minute bars.
   */
  private async streamTick(): Promise<void> {
    const nowMs = this.clock();
    this.streamWriter?.flush(nowMs);
    const every = Math.max(0, this.streamSettings.priceEverySec ?? 10) * 1000;
    if (!every || !this.stream?.connected || !this.streamWatched.length || nowMs - this.streamPriceMs < every) return;
    this.streamPriceMs = nowMs;
    const markets = ASSETS.filter((a) => a.reference.kind === "index" && this.streamWatched.some((t) => a.series.some((s) => t.startsWith(`${s.ticker}-`))));
    await Promise.all(
      markets.map(async (a) => {
        if (a.reference.kind !== "index") return;
        try {
          const read = await readPrice(a.reference.cash, a.reference.cashName, { fetchImpl: this.fetchImpl, clock: this.clock, ...this.priceOpts, timeoutMs: 4000 });
          const said = `${read.price}|${read.atMs}`;
          if (this.streamPrices.get(a.id) === said) return;
          this.streamPrices.set(a.id, said);
          this.streamWriter?.price(this.clock(), a.id, read.price, read.atMs);
        } catch {
          // the next read is a few seconds away
        }
      }),
    );
  }
  private streamWatched: string[] = [];

  private async reload(): Promise<void> {
    const nowMs = this.clock();
    let n = 0;
    for (const f of listDayFiles(this.dataDir, [EPISODES])) {
      if (nowMs - f.dayMs > RELOAD_DAYS_MS + 86_400_000) continue;
      const path = readablePath(f);
      try {
        for await (const line of readLines(path)) {
          try {
            const e = JSON.parse(line) as Episode;
            if (e && typeof e.ticker === "string" && typeof e.endedAt === "string") {
              this.finished.push(e);
              n += 1;
            }
          } catch {
            // a torn line at the end of a file is skipped
          }
        }
        this.keeper.note(`load:${path}`, null);
      } catch (err) {
        this.keeper.note(`load:${path}`, `${basename(path)} could not be read on start-up (${(err as Error).message.slice(0, 120)}); it is left on disk`);
      }
    }
    this.finished = this.finished.slice(-EPISODES_KEPT);
    this.log(`[indexes] data dir ${this.dataDir} · ${n} episodes reloaded · interval ${this.intervalSec}s · options: ${this.optionSource ? this.optionSource.kind : "no source connected"} · ${this.keeper.startupLine()}`);
  }

  maintain(nowMs = this.clock()): Promise<void> {
    return this.keeper
      .maintain(nowMs)
      .then((r) => {
        for (const line of maintainLines(r, this.keeper.retention)) this.log(`[indexes] ${line}`);
      })
      .then(() => this.streamKeeper?.maintain(nowMs))
      .then((r) => {
        if (r && this.streamKeeper) for (const line of maintainLines(r, this.streamKeeper.retention)) this.log(`[indexes] stream: ${line}`);
      });
  }

  private async loop(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.collectOnce();
      this.lastError = "";
    } catch (err) {
      this.lastError = (err as Error).message.slice(0, 200);
      this.log(`[indexes] cycle failed: ${this.lastError}`);
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.loop(), this.intervalSec * 1000);
  }

  private async within<T>(what: string, fn: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: no answer within ${this.deadlineMs / 1000}s`)), this.deadlineMs);
    });
    try {
      return await Promise.race([fn(), deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** The option quotes of one market as smiles, re-read when due; what was read last is kept when a read fails. */
  private async smilesFor(asset: AssetSpec, ladders: MacroLadder[], nowMs: number): Promise<HeldSmiles> {
    const src = this.optionSource;
    if (!src) return { atMs: nowMs, smiles: [], state: { state: "none" } };
    const held = this.held.get(asset.id);
    if (held && nowMs - held.atMs < this.optionsEveryMs) return this.aged(held, nowMs);
    try {
      const chains = await this.within(`${asset.options.symbol} options`, () => src.read({ symbol: asset.options.symbol, pmRoots: asset.options.pmRoots, settleMs: ladders.map((l) => Date.parse(l.settlesAt)) }, nowMs));
      const smiles = chains.flatMap((c) => buildSmile(c) ?? []).map((s) => (this.marketClock === "measured" ? { ...s, clock: asset.id } : s));
      if (!smiles.length) throw new Error(chains.length ? "the quotes read could not carry a swing curve (no two-sided quotes near the money)" : `no ${asset.options.symbol} option expiry was returned`);
      const asOfMs = Math.min(...smiles.map((s) => s.asOfMs));
      const nearest = smiles.reduce((a, s) => (s.expiryMs < a.expiryMs ? s : a), smiles[0]);
      const next: HeldSmiles = { atMs: nowMs, smiles, state: { state: "read", label: src.label, asOf: new Date(asOfMs).toISOString(), expiries: smiles.length, atmIv: atmIv(nearest), quoteShare: nearest.quoteShare ?? 0 } };
      this.held.set(asset.id, next);
      return this.aged(next, nowMs);
    } catch (err) {
      const detail = (err as Error).message.slice(0, 160);
      // the last good read is tried again next cycle, and serves until it is too old
      if (held) {
        this.held.set(asset.id, { ...held, atMs: nowMs - this.optionsEveryMs + this.intervalSec * 1000 });
        return this.aged(held, nowMs);
      }
      return { atMs: nowMs, smiles: [], state: { state: "failed", label: src.label, detail } };
    }
  }

  /** Quotes past their age limit, or past their own expiry, give no fair price. */
  private aged(held: HeldSmiles, nowMs: number): HeldSmiles {
    if (held.state.state !== "read") return held;
    const live = held.smiles.filter((s) => s.expiryMs > nowMs && nowMs - s.asOfMs <= this.optionsMaxAgeMs);
    if (live.length) return { ...held, smiles: live };
    const asOfMs = Math.min(...held.smiles.map((s) => s.asOfMs));
    return { atMs: held.atMs, smiles: [], state: { state: "old", label: held.state.label, asOf: new Date(asOfMs).toISOString(), hours: Math.round((nowMs - asOfMs) / 3_600_000) } };
  }

  private async readAsset(asset: AssetSpec, book: PriceBook, nowMs: number): Promise<AssetRead> {
    const gaps = this.gaps.get(asset.id);
    const { ladders, failed } = await readAssetLadders(asset, { fetchImpl: this.fetchImpl, fees: this.fees, nowMs });
    // after the listing, not beside it: Kalshi limits how fast it is asked
    if (gaps) {
      await gaps.refresh(nowMs);
      this.sayGap(asset, gaps, nowMs);
    }
    const references = new Map<string, Reference | null>();
    await Promise.all(
      ladders.map(async (l) => {
        references.set(l.event, await referenceFor(asset, l, book, nowMs, gaps));
      }),
    );
    const held = ladders.length ? await this.smilesFor(asset, ladders, nowMs) : { atMs: nowMs, smiles: [], state: { state: "none" } as OptionState };
    const minutes = await this.minuteSmiles(asset, ladders, references, nowMs);
    return { ladders, failed, references, smiles: held.smiles, options: this.optionSource ? held.state : { state: "none" }, minutes };
  }

  /**
   * The minute swing for the ladders it is for (minutes.ts): the index contracts settling within
   * the hour, in the New York session. The bars are read only when there is such a ladder. A
   * ladder that gets none here is priced off the options, as every ladder was before.
   */
  private async minuteSmiles(asset: AssetSpec, ladders: MacroLadder[], references: Map<string, Reference | null>, nowMs: number): Promise<Map<string, MacroSmile>> {
    const out = new Map<string, MacroSmile>();
    const symbol = MINUTE_SYMBOLS[asset.id];
    if (!symbol || !this.minuteSwing) return out;
    const due = ladders.filter((l) => minuteSwingFor(asset.id, l.tenor, nowMs, Date.parse(l.settlesAt)));
    if (!due.length) return out;
    await this.minuteBook.refresh(symbol, nowMs);
    const clock = this.marketClock === "measured" ? asset.id : undefined;
    const rate = this.minuteBook.rate(symbol, nowMs, clock);
    if (!rate) return out;
    for (const l of due) {
      const smile = minuteSmile(symbol, rate, references.get(l.event)?.read.price ?? 0, nowMs, Date.parse(l.settlesAt), clock);
      if (smile) out.set(l.event, smile);
    }
    return out;
  }

  /** One log line when a market's gap is first measured, moves to another futures month, stops being measured, or its read starts failing. */
  private sayGap(asset: AssetSpec, gaps: GapKeeper, nowMs: number): void {
    const st = gaps.state(nowMs);
    const line = st.measured ? `measured against ${st.future}` : `not measured${st.lastError ? `: ${st.lastError}` : ""}`;
    if (this.gapSaid.get(asset.id) === line) return;
    this.gapSaid.set(asset.id, line);
    this.log(`[indexes] ${asset.name}: the gap between Kalshi's settlement index and the future is ${line}${st.measured ? ` (index ${st.indexOverFuture} of the future over ${st.settlementsUsed} settlements, newest ${st.newestSettlement})` : "; no fair price until it is"}`);
  }

  /** The series waited on: how many contracts each has open. One that does not answer keeps what was seen last. */
  private async lookForListings(nowMs: number): Promise<void> {
    if (this.lastLookedMs && nowMs - this.lastLookedMs < LOOK_EVERY_MS) return;
    this.lastLookedMs = nowMs;
    await Promise.all(
      NOT_LISTED.map(async (s) => {
        try {
          const open = (await fetchOpenMarkets(s.ticker, this.fetchImpl)).length;
          if (open > 0 && !this.notListed.get(s.ticker)) this.log(`[indexes] ${s.name} (${s.ticker}): Kalshi now lists ${open} open contract${open === 1 ? "" : "s"}. It is not read or priced here until its rule is read and it is added to the rule table.`);
          this.notListed.set(s.ticker, open);
        } catch {
          // asked again in an hour
        }
      }),
    );
  }

  async collectOnce(): Promise<MacroReport> {
    const nowMs = this.clock();
    await this.lookForListings(nowMs);
    const book = new PriceBook({ fetchImpl: this.fetchImpl, clock: this.clock, ...this.priceOpts });
    const reads = new Map<AssetId, AssetRead>();
    await Promise.all(
      ASSETS.map(async (asset) => {
        try {
          reads.set(asset.id, await this.within(asset.name, () => this.readAsset(asset, book, nowMs)));
        } catch (err) {
          reads.set(asset.id, { ladders: [], failed: [{ series: asset.series.map((s) => s.ticker).join(", "), detail: (err as Error).message.slice(0, 120) }], references: new Map(), smiles: [], options: { state: "none" } });
        }
      }),
    );
    const since = this.collectingSince ?? new Date(nowMs).toISOString();
    this.collectingSince = since;
    const build = (): MacroReport =>
      buildMacroReport({
        nowMs,
        intervalSec: this.intervalSec,
        collectingSince: since,
        optionSource: this.optionSource ? { kind: this.optionSource.kind, label: this.optionSource.label } : null,
        minPastBandCents: this.minPastBandCents,
        maxPriceAgeSec: this.maxPriceAgeSec,
        maxOptionAgeSec: this.maxOptionAgeSec,
        reads,
        pricesFailed: book.failed,
        episodes: summariseEpisodes(this.finished, this.open, nowMs),
      });
    let report = build();

    // the listing can be 15 seconds old: the largest standouts are read again from the live order book
    const top = [...new Set(report.standouts.slice(0, this.confirmTop).map((s) => s.ticker))];
    if (top.length) {
      const books = await Promise.all(top.map((ticker) => readTopOnce(ticker, this.fetchImpl, { timeoutMs: 6000, clock: this.clock }).then((b) => ({ ticker, b }), () => ({ ticker, b: null }))));
      for (const { ticker, b } of books) {
        if (!b) continue;
        for (const read of reads.values()) {
          for (const l of read.ladders) {
            const row = l.rows.find((r) => r.ticker === ticker);
            if (!row) continue;
            row.bidCents = b.bidCents > 0 && b.bidCents < 100 ? b.bidCents : 0;
            row.askCents = b.askCents > 0 && b.askCents < 100 ? b.askCents : 100;
            row.bidQty = row.bidCents > 0 ? b.bidQty : 0;
            row.askQty = row.askCents < 100 ? b.askQty : 0;
            row.bookAtMs = b.fetchedAtMs;
          }
        }
      }
      report = build();
    }

    const ended = stepRuns(this.open, report.standouts, nowMs);
    for (const e of ended) this.keeper.append(EPISODES, Date.parse(e.endedAt), JSON.stringify(e), this.clock());
    if (ended.length) this.finished = [...this.finished, ...ended].slice(-EPISODES_KEPT);
    report.episodes = summariseEpisodes(this.finished, this.open, nowMs);

    if (nowMs - this.lastStoredMs >= this.storeEveryMs) {
      this.keeper.append(LADDERS, nowMs, JSON.stringify(storedReading(report)), this.clock());
      this.lastStoredMs = nowMs;
    }
    if (this.stream) {
      this.streamWatched = streamWatchList(report, nowMs, this.streamSettings.rowsEachSide);
      this.stream.watch(this.streamWatched);
    }
    this.latest = report;
    this.latestReads = reads;
    this.tables.clear();
    this.sheets.clear();
    this.html = null;
    this.cycles += 1;
    if (this.cycles % Math.max(1, Math.round(3600 / this.intervalSec)) === 0) void this.maintain();
    return report;
  }

  health(): Record<string, unknown> {
    const d = this.latest;
    return {
      warm: Boolean(d),
      at: d?.at ?? null,
      cycles: this.cycles,
      intervalSec: this.intervalSec,
      optionSource: this.optionSource ? this.optionSource.kind : "none connected: no fair prices are shown",
      minuteSwing: this.minuteSwing ? { on: true, laddersOnIt: d ? d.assets.flatMap((a) => a.ladders).filter((l) => l.swingKind === "minutes").length : 0, ...(this.minuteBook.failed.size ? { barsNotAnswering: [...this.minuteBook.failed.entries()].map(([symbol, detail]) => ({ symbol, detail })) } : {}) } : { on: false },
      markets: d ? Object.fromEntries(d.assets.map((a) => [a.id, { ladders: a.ladders.length, price: a.reference ? "read" : "not read", options: a.options.state, seriesNotAnswering: a.failed.length, ...(this.gaps.has(a.id) ? { settlementGap: this.gaps.get(a.id)?.state(this.clock()) } : {}) }])) : undefined,
      outsideBand: d?.standouts.length ?? 0,
      episodesLast24h: d?.episodes.count ?? 0,
      stream: this.stream
        ? { on: true, connected: this.stream.connected, connectedSince: this.stream.connectedSinceMs ? new Date(this.stream.connectedSinceMs).toISOString() : null, watching: this.stream.watching, linesWritten: this.streamWriter?.lines ?? 0, writtenTodayMb: Math.round((this.streamDay.bytes / 1_048_576) * 10) / 10, ...(this.streamDay.full ? { dayLimitReached: true } : {}), ...this.stream.counts, lastError: this.stream.lastError || undefined }
        : { on: false, why: this.streamSettings.problem ?? "no Kalshi key is set (KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PEM): the order book is read once a minute and not recorded between readings" },
      ticks: { files: new TickStore(ticksDir(this.dataDir)).count() },
      waitingOnKalshi: NOT_LISTED.map((s) => ({ series: s.ticker, name: s.name, openContracts: this.notListed.get(s.ticker) ?? null })),
      sheet: { ...this.sheetAsk, stopNumbers: this.killRules.keys ? `set for ${this.killRules.keys} ${this.killRules.keys === 1 ? "key" : "keys"}` : "blank", ...(this.killRules.problems.length ? { stopNumbersNotRead: this.killRules.problems.length } : {}) },
      pricesNotAnswering: d?.pricesFailed.length ?? 0,
      lastError: this.lastError || undefined,
      data: this.keeper.health(this.clock()),
    };
  }

  /**
   * The page for a reading, rendered once per reading, kind of reader and mount. `base` and
   * `token` are where the page sits and the key its own calls carry (the refresh and Launch).
   */
  page(opts: { links?: PageLink[]; operator: boolean; base?: string; token?: string; feedBase?: string; focus?: boolean; fillsPath?: string; manualHref?: string }): string | null {
    const d = this.latest;
    if (!d) return null;
    // the short page is for a reader shown results only: the operator's page is never cut down
    const focus = opts.focus === true && !opts.operator;
    const render = (links?: PageLink[]): string =>
      focus
        ? renderFocusHtml(d, { refreshSec: this.intervalSec, base: opts.base, token: opts.token, feedBase: opts.feedBase, fillsPath: opts.fillsPath, manualHref: opts.manualHref, minDollars: this.focusMinDollars })
        : renderMacroHtml(d, { refreshSec: this.intervalSec, links, operator: opts.operator, base: opts.base, token: opts.token, launchUrl: this.launchUrl, launchMode: this.launchMode, feedBase: opts.feedBase });
    if (opts.links) return render(opts.links);
    const key = `${d.at}|${opts.operator}|${opts.base ?? ""}|${opts.token ?? ""}|${opts.feedBase ?? ""}|${focus ? `focus|${opts.fillsPath ?? ""}|${opts.manualHref ?? ""}` : ""}`;
    if (!this.html || this.html.key !== key) this.html = { key, body: render() };
    return this.html.body;
  }

  /** A trader's own fills of the last `days` days, to be held to settlement beside the list when the weekly grade is built. */
  gradeFillsFrom(fills: (days: number) => Promise<FillToGrade[]>): void {
    this.weekly.fills = fills;
  }

  /** The replay as it stands: ready, being read (the first ask starts it), or failed. */
  replayView(): ReplayView {
    return this.replay.view();
  }

  /** What the operator's view shows now (desk.ts). It reads what is held and starts nothing. */
  deskNow(): DeskNow {
    const s = this.stream;
    const ticks = this.tickFiles();
    const held = this.replay.peek();
    const stream: DeskStream = s
      ? { on: true, connected: s.connected, connectedSince: s.connectedSinceMs ? new Date(s.connectedSinceMs).toISOString() : null, aheadMin: STREAM_AHEAD_MS / 60_000, watching: s.watching, holes: s.counts.holes, linesWritten: this.streamWriter?.lines ?? 0, writtenTodayMb: Math.round((this.streamDay.bytes / 1_048_576) * 10) / 10, ...(this.streamDay.full ? { dayLimitReached: true } : {}), ...(s.lastError ? { lastError: s.lastError } : {}) }
      : { on: false, why: this.streamSettings.problem ?? "no Kalshi key is set, so the order book is read once a reading and not recorded between readings", connected: false, connectedSince: null, aheadMin: STREAM_AHEAD_MS / 60_000, watching: 0, holes: 0, linesWritten: 0, writtenTodayMb: 0 };
    return deskNow(this.latest, this.clock(), { stream, ticks: { files: ticks.length, newestDay: ticks.reduce<string | null>((d, f) => (d === null || f.day > d ? f.day : d), null) }, record: held === null ? "none" : held.state === "ready" ? "ready" : "reading" });
  }

  /** What the Rules screen of the operator's view shows: the settings in force, and what a replay already held measured. */
  deskRules(): DeskRules {
    const held = this.replay.peek();
    const st = this.streamSettings;
    return deskRules(this.killRules, held?.state === "ready" ? held.replay : null, {
      readingEverySec: this.intervalSec,
      minPastBandCents: this.minPastBandCents,
      replayDays: this.replay.days,
      stream: { on: this.stream !== null, why: this.stream ? null : (st.problem ?? "no Kalshi key is set"), aheadMin: STREAM_AHEAD_MS / 60_000, rowsEachSide: st.rowsEachSide ?? 6, priceEverySec: st.priceEverySec ?? 10, retainDays: st.retainDays ?? STREAM_RETAIN_DAYS, maxMbADay: st.maxMbADay ?? 100 },
      sheet: sheetWords(this.sheetAsk),
    });
  }

  /** The tick files held for the replay (ticks.ts). */
  tickFiles(): TickFile[] {
    return new TickStore(ticksDir(this.dataDir)).list();
  }

  /**
   * A firm's tick file, as the body of a request (replay.ts, keepTickFile): read a line at a
   * time, checked against the index's own one-minute bars, and kept for the replay, which is
   * built again with it the next time it is asked for.
   */
  async takeTicks(body: AsyncIterable<Buffer | string>, url: URL): Promise<{ status: number; body: Record<string, unknown> }> {
    const q = url.searchParams;
    const r = await keepTickFile(body, { market: q.get("market"), source: q.get("source"), assume: q.get("assume"), force: q.get("force") === "1" }, { dataDir: this.dataDir, fetchImpl: this.fetchImpl, pricesBase: this.priceOpts.base, nowMs: this.clock() });
    if (r.kept) {
      this.replay.forget();
      this.log(`[indexes] ticks: ${r.kept} day file${r.kept === 1 ? "" : "s"} kept`);
    }
    return { status: r.status, body: r.body };
  }

  gradePage(opts: { operator?: boolean } = {}): { status: number; html: string } {
    const view = this.weekly.view();
    return { status: view.state === "ready" ? 200 : view.state === "reading" ? 202 : 500, html: renderWeeklyHtml(view, opts) };
  }

  /** The rule sheets (rulesHtml.ts): one for each kind of contract, with the stop numbers as they are set. The same page for every reader. */
  rulesPage(opts: { feedBase?: string } = {}): string {
    return renderRulesHtml(this.latest, this.killRules, { sheet: this.sheetAsk, feedBase: opts.feedBase });
  }

  /**
   * What a partner's engine asks for (feed.ts), by a path relative to the feed: `/indexes`
   * (every ladder in a line and the rows outside their band), `/indexes/ladder?event=` (one
   * ladder with its table against the futures price), `/indexes/contract?ticker=` (one
   * contract), `/indexes/sheet` (the cleanest contracts, each with a short table: sheet.ts) and
   * `/indexes/grade` (the last seven days against Kalshi's settlements: weekly.ts). Null when
   * the path is not one of these.
   *
   * A reading is current for a few of its own intervals (readingGoodUntilMs). After that every
   * call here answers 503 until a cycle succeeds again.
   *
   * A ladder's table is worked out when it is asked for, as of that moment, and kept for
   * TABLE_HOLD_MS: an engine polling one ladder costs one table every few seconds, not one a call.
   * The sheet is held the same way, for each set of counts asked for.
   */
  feed(path: string, url: URL): { status: number; body: unknown } | null {
    // the grade is of days that have settled: it does not wait on a reading, or stop with one
    if (path === "/indexes/grade") return weeklyAnswer(this.weekly.view());
    if (path !== "/indexes" && path !== "/indexes/ladder" && path !== "/indexes/contract" && path !== "/indexes/sheet" && path !== "/indexes/hedge") return null;
    const d = this.latest;
    if (!d) return { status: 503, body: { ok: false, error: "warming up: the first reading is in progress" } };
    const nowMs = this.clock();
    // a reading that has stopped being renewed is not handed on as if it were current (feed.ts, readingGoodUntilMs)
    if (nowMs > readingGoodUntilMs(d)) return { status: 503, body: { ok: false, error: `no new reading since ${d.at}: nothing here is current. Ask again in a minute.`, lastReadingAt: d.at } };
    if (path === "/indexes") return { status: 200, body: indexesFeed(d) };
    if (path === "/indexes/hedge") {
      // answered and not kept: a firm's positions are its own, and nothing here stores or logs them
      const positions = parsePositions(url.searchParams.get("positions"));
      if (typeof positions === "string") return { status: 400, body: { ok: false, error: positions } };
      return { status: 200, body: bookHedge(d, this.latestReads, positions, nowMs) };
    }
    if (path === "/indexes/sheet") {
      const ask = sheetAsk(url.searchParams, this.sheetAsk);
      if (typeof ask === "string") return { status: 400, body: { ok: false, error: ask } };
      const which = sheetKey(ask);
      const key = `${d.at}|${Math.floor(nowMs / TABLE_HOLD_MS)}`;
      const had = this.sheets.get(which);
      if (had && had.key === key) return { status: 200, body: had.body };
      const body = indexSheet(d, this.latestReads, nowMs, ask, this.killRules);
      // one entry for each set of counts asked for; a caller that asks for a new set on every call is not kept a table for each
      if (this.sheets.size >= SHEETS_HELD) this.sheets.clear();
      this.sheets.set(which, { key, body });
      return { status: 200, body };
    }
    const ladder = (event: string): LadderFeed | null => {
      const key = `${d.at}|${Math.floor(nowMs / TABLE_HOLD_MS)}`;
      const had = this.tables.get(event);
      if (had && had.key === key) return had.body;
      const body = ladderFeed(d, this.latestReads, event, nowMs);
      if (body) this.tables.set(event, { key, body });
      return body;
    };
    if (path === "/indexes/ladder") {
      const body = ladder(url.searchParams.get("event") ?? "");
      return body ? { status: 200, body } : { status: 404, body: { ok: false, error: "no such ladder on this reading; use event=<Kalshi event ticker> from /indexes" } };
    }
    const row = partnerRow(d, url.searchParams.get("ticker") ?? "");
    if (!row) return { status: 404, body: { ok: false, error: "no such contract on this reading; use ticker=<Kalshi ticker>" } };
    const l = ladder(row.event);
    const own = l?.rows.find((r) => r.ticker === row.ticker);
    return { status: 200, body: { ...row, table: own?.fairAt && l?.table ? { ...l.table, rows: undefined, fairAt: own.fairAt, lowAt: own.lowAt, highAt: own.highAt } : null } };
  }

  /**
   * Serve one request whose path is already relative to the mount: `/`, `/fragment` (the part
   * of the page that changes, for its own refresh), `/api/report` (every ladder),
   * `/api/outside` (the rows outside their band), `/api/row?ticker=` (one contract, for an
   * engine), `/api/episodes`, `/rules` (the rule sheets, to print) and `/grade` (the weekly
   * grade). For the operator only: `/replay` and `/api/replay`, `/api/ticks` (GET: the tick
   * files held; POST: a tick file to keep), `/api/stream-days` and `/api/stream-day?day=` (the
   * recorded stream, to keep a copy of or to replay elsewhere). False when the path is not one
   * of ours.
   */
  handle(req: IncomingMessage, res: ServerResponse, path: string, url: URL, opts: { links?: PageLink[]; operator?: boolean; api?: readonly string[]; base?: string; token?: string; focus?: boolean } = {}): boolean {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" });
      res.end(JSON.stringify(body));
    };
    const d = this.latest;
    if (path.startsWith("/api/") && opts.api && !opts.api.includes(path)) return false;
    if (path === "/api/report") {
      d ? json(200, d) : json(503, { ok: false, error: "warming up" });
      return true;
    }
    if (path === "/api/outside") {
      // under another firm's name the rows carry results only (feed.ts), and the source of the option quotes is not named
      if (d && opts.operator === false) json(200, { at: d.at, minPastBandCents: d.minPastBandCents, outside: partnerOutside(d) });
      else d ? json(200, { at: d.at, minPastBandCents: d.minPastBandCents, optionSource: d.optionSource, outside: d.standouts.map((s) => rowPayload(d, s.ticker)) }) : json(503, { ok: false, error: "warming up" });
      return true;
    }
    if (path === "/api/row") {
      if (!d) {
        json(503, { ok: false, error: "warming up" });
        return true;
      }
      const row = (opts.operator === false ? partnerRow : rowPayload)(d, url.searchParams.get("ticker") ?? "");
      row ? json(200, row) : json(404, { ok: false, error: "no such contract on this reading; use ticker=<Kalshi ticker>" });
      return true;
    }
    if (path === "/api/episodes") {
      json(200, { minCycles: 2, open: [...this.open.values()].filter((r) => r.cycles >= 2), episodes: [...this.finished].reverse() });
      return true;
    }
    if (path === "/grade") {
      const page = this.gradePage({ operator: opts.operator !== false });
      res.writeHead(page.status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
      res.end(page.html);
      return true;
    }
    if (path === "/replay" || path === "/api/replay") {
      // worked from Kalshi's trades and books: for the operator, not for a reader shown results
      if (opts.operator === false) return false;
      const view = this.replayView();
      if (path === "/api/replay") json(view.state === "ready" ? 200 : view.state === "reading" ? 202 : 503, view.state === "ready" ? { ok: true, ageSec: view.ageSec, refreshing: view.refreshing, ...shortLists(view.replay) } : { ok: false, ...view });
      else {
        res.writeHead(view.state === "failed" ? 503 : 200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
        res.end(renderReplayHtml(view));
      }
      return true;
    }
    if (path === "/desk" || path.startsWith("/desk/") || path === "/api/desk/trades" || path === "/api/desk/trades.csv") {
      // the operator's view (desk.ts): worked from Kalshi's trades and books, so for the operator alone
      if (opts.operator === false) return false;
      const frame: DeskFrame = { base: opts.base ?? "", token: opts.token, links: opts.links };
      const html = (status: number, body: string) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
        res.end(body);
      };
      if (path === "/desk") html(200, renderDeskNow(this.deskNow(), frame));
      else if (path === "/desk/now") html(200, renderDeskNowBody(this.deskNow(), frame));
      else if (path === "/desk/rules") html(200, renderDeskRules(this.deskRules(), frame));
      else if (path === "/desk/record" || path === "/desk/taken" || path.startsWith("/api/desk/")) {
        const view = this.replayView();
        const ask = takenAsk(url.searchParams);
        const page = path === "/desk/record";
        if (typeof ask === "string" && !page) json(400, { ok: false, error: ask });
        else if (page) html(view.state === "failed" ? 503 : 200, renderDeskRecord(view, typeof ask === "string" ? TAKEN_DEFAULT : ask, frame));
        else if (view.state !== "ready") json(view.state === "reading" ? 202 : 503, { ok: false, ...view });
        else if (typeof ask === "string") json(400, { ok: false, error: ask });
        else if (path === "/desk/taken") html(200, renderTaken(takenPage(view.replay, ask), frame));
        else if (path === "/api/desk/trades") json(200, { ok: true, paper: view.replay.paper, replayed: view.replay.days, ...takenPage(view.replay, ask) });
        else {
          res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="prices-taken-${ask.source}-${view.replay.days[0] ?? ""}-to-${view.replay.days[view.replay.days.length - 1] ?? ""}.csv"`, "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
          res.end(takenCsv(view.replay, ask));
        }
      } else return false;
      return true;
    }
    if (path === "/api/ticks") {
      if (opts.operator === false) return false;
      if (req.method === "POST" || req.method === "PUT") {
        void this.takeTicks(req, url).then(
          (r) => json(r.status, r.body),
          (err) => json(500, { ok: false, error: String((err as Error).message ?? err).slice(0, 160) }),
        );
        return true;
      }
      json(200, { ok: true, files: this.tickFiles(), how: TICKS_HOW });
      return true;
    }
    if (path === "/api/stream-days" || path === "/api/stream-day") {
      if (opts.operator === false) return false;
      const files = listDayFiles(this.dataDir, [STREAM]);
      const size = (file: string): number => {
        try {
          return statSync(file).size;
        } catch {
          return 0;
        }
      };
      if (path === "/api/stream-days") {
        json(200, { ok: true, on: Boolean(this.stream), retainDays: this.streamSettings.retainDays ?? STREAM_RETAIN_DAYS, days: files.map((f) => ({ day: f.day, bytes: size(readablePath(f)), gzip: !f.plain })) });
        return true;
      }
      const f = files.find((x) => x.day === url.searchParams.get("day"));
      if (!f) {
        json(404, { ok: false, error: "no stream was recorded on that day; use day=YYYY-MM-DD from /api/stream-days" });
        return true;
      }
      const file = readablePath(f);
      res.writeHead(200, { "content-type": f.plain ? "application/x-ndjson" : "application/gzip", "content-disposition": `attachment; filename="${basename(file)}"`, "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      createReadStream(file)
        .on("error", () => res.destroy())
        .pipe(res);
      return true;
    }
    if (path === "/rules") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
      res.end(this.rulesPage());
      return true;
    }
    if (path === "/fragment") {
      res.writeHead(d ? 200 : 503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      res.end(d ? (opts.focus === true && opts.operator === false ? renderFocusBody(d, { minDollars: this.focusMinDollars }) : renderMacroBody(d, { operator: opts.operator !== false })) : "");
      return true;
    }
    if (path === "/") {
      const html = this.page({ links: opts.links, operator: opts.operator !== false, base: opts.base, token: opts.token });
      res.writeHead(html ? 200 : 503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
      res.end(html ?? WARMING);
      return true;
    }
    return false;
  }
}

/** how long one ladder's table is served before it is worked out again */
const TABLE_HOLD_MS = 3_000;
/** how often the series Kalshi lists nothing in are looked at */
const LOOK_EVERY_MS = 3_600_000;
/** sheets held at once, one for each set of counts asked for */
const SHEETS_HELD = 16;

export const WARMING = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="10"><title>First reading in progress</title></head><body><main><p style="font:16px system-ui;padding:40px">First reading in progress. This page refreshes itself.</p></main></body></html>`;

/**
 * What is written every few minutes: for each ladder, the rows around the money with their
 * Kalshi prices, sizes and fair prices, and the price and option read they were graded on.
 * Compact on purpose (about 30 KB a line on 29 November 2026): the disk is shared with the other pages.
 */
export function storedReading(d: MacroReport): Record<string, unknown> {
  const r1 = (v: number | null | undefined): number | null => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
  return {
    at: d.at,
    v: 1,
    markets: d.assets.map((a) => ({
      id: a.id,
      price: a.reference ? { symbol: a.reference.read.symbol, px: a.reference.read.price, printedAt: new Date(a.reference.read.atMs).toISOString(), carry: a.reference.carryPerYear, gap: a.reference.gap ? Math.round(a.reference.gap.ratio * 1e6) / 1e6 : undefined } : null,
      options: a.options.state === "read" ? { asOf: a.options.asOf, atm: Math.round(a.options.atmIv * 10000) / 10000, width: Math.round((a.options.quoteShare ?? 0) * 10000) / 10000 } : a.options.state,
    })),
    ladders: d.assets.flatMap((a) =>
      a.ladders.map((l) => ({
        e: l.event,
        s: l.settlesAt,
        f: r1(l.forward),
        sym: l.read?.symbol ?? null,
        band: l.band === null ? null : Math.round(l.band * 1e5) / 1e5,
        // whether this reading graded the ladder, and Kalshi's fee coefficient on it: what grade.ts needs to judge the fair prices later
        g: l.notGraded === null && l.noFair === null && l.swingFrom !== null ? 1 : 0,
        fee: l.feeTheta,
        // "m" when the fair prices are from the minute swing (minutes.ts); absent when from the options
        sw: l.swingKind === "minutes" ? "m" : undefined,
        // [ticker after the event, bid, ask, bid size, ask size, fair, band low, band high], cents; on a minute-swing ladder a ninth: what the option swing gives the row
        rows: nearRows(l, 12).map((r) => {
          const row = [r.ticker.slice(l.event.length + 1), r.bidCents, r.askCents, Math.round(r.bidQty), Math.round(r.askQty), r1(r.fair ? r.fair.p * 100 : null), r1(r.fair ? r.fair.lo * 100 : null), r1(r.fair ? r.fair.hi * 100 : null)];
          return l.swingKind === "minutes" ? [...row, r1(r.optionFair === undefined ? null : r.optionFair * 100)] : row;
        }),
      })),
    ),
    outside: d.standouts.map((s) => [s.ticker, s.side, s.priceCents, Math.round(s.qty), r1(s.pastBandCents), s.confirmed ? 1 : 0]),
  };
}

const OFF = ["off", "0", "false", "no"];

/** The stream's settings as the environment gives them. MACRO_STREAM=off keeps it off with a key set. */
function streamFromEnv(env: NodeJS.ProcessEnv, numberOr: (raw: string | undefined, fallback: number) => number): StreamSettings {
  if (OFF.includes((env.MACRO_STREAM ?? "").trim().toLowerCase())) return { key: null, problem: "MACRO_STREAM switches the stream off" };
  const { key, problem } = streamKeyFromEnv(env);
  if (problem) console.log(`[indexes] stream: ${problem}`);
  return {
    key,
    problem,
    rowsEachSide: Math.min(20, Math.max(1, Math.round(numberOr(env.MACRO_STREAM_ROWS, 6)))),
    priceEverySec: Math.max(0, numberOr(env.MACRO_STREAM_PRICE_EVERY_SEC, 10)),
    retainDays: Math.max(1, numberOr(env.MACRO_STREAM_RETAIN_DAYS, STREAM_RETAIN_DAYS)),
    maxMbADay: Math.max(1, numberOr(env.MACRO_STREAM_MAX_MB_A_DAY, 100)),
    url: (env.MACRO_STREAM_URL ?? "").trim() || undefined,
  };
}

/** The collector as the environment sets it; null when BTC_CURVE_INDEXES switches it off. */
/** A replay with each list cut to the newest TRADES_LISTED: what the replay call has always carried. The whole list is the operator's view's (desk.ts). */
function shortLists(r: IndexReplay): IndexReplay {
  const cut = <T extends { list: unknown[]; listIsAll: boolean }>(x: T): T => (x.list.length > TRADES_LISTED ? { ...x, list: x.list.slice(0, TRADES_LISTED), listIsAll: false } : x);
  return { ...r, tape: cut(r.tape), stream: r.stream ? cut(r.stream) : null, streamOnTrades: r.streamOnTrades ? cut(r.streamOnTrades) : null };
}

export function macroCollectorFromEnv(env: NodeJS.ProcessEnv, defaults: { dataDir: string; retainDays?: string; retainSetting?: string }): MacroCollector | null {
  if (OFF.includes((env.BTC_CURVE_INDEXES ?? "").trim().toLowerCase())) return null;
  const numberOr = (raw: string | undefined, fallback: number): number => {
    const n = Number(raw);
    return raw !== undefined && raw.trim() !== "" && Number.isFinite(n) ? n : fallback;
  };
  const own = (env.MACRO_RETAIN_DAYS ?? "").trim() !== "";
  const sheet = sheetDefaultsFromEnv(env);
  const killRules = new KillBook(env.MACRO_KILL_RULES);
  // said once at start-up, without the value that was written: a stop number that could not be read is blank, not guessed
  for (const line of [...sheet.problems, ...killRules.problems.map((p) => `MACRO_KILL_RULES: ${p}`)]) console.log(`[indexes] ${line}`);
  return new MacroCollector({
    intervalSec: numberOr(env.MACRO_INTERVAL_SEC, 60),
    dataDir: env.MACRO_DATA_DIR || defaults.dataDir,
    storeEverySec: numberOr(env.MACRO_STORE_EVERY_SEC, 300),
    optionsEverySec: numberOr(env.MACRO_OPTIONS_EVERY_SEC, 300),
    optionsMaxAgeHours: numberOr(env.MACRO_OPTIONS_MAX_AGE_HOURS, 96),
    minPastBandCents: numberOr(env.MACRO_MIN_PAST_BAND_CENTS, 0.5),
    focusMinDollars: numberOr(env.MACRO_FOCUS_MIN_DOLLARS, FOCUS_MIN_DOLLARS),
    maxPriceAgeSec: numberOr(env.MACRO_MAX_PRICE_AGE_SEC, GRADE_MAX_PRICE_AGE_SEC),
    maxOptionAgeSec: numberOr(env.MACRO_MAX_OPTION_AGE_SEC, GRADE_MAX_OPTION_AGE_SEC),
    marketClock: (env.MACRO_CLOCK ?? "").trim().toLowerCase() === "flat" ? "flat" : "measured",
    minuteSwing: !OFF.includes((env.MACRO_MINUTE_SWING ?? "").trim().toLowerCase()),
    launchUrl: (env.MACRO_LAUNCH_URL ?? "").trim(),
    launchMode: (env.MACRO_LAUNCH_MODE ?? "").trim().toLowerCase() === "open" ? "open" : "send",
    optionSource: optionSourceFromEnv(env),
    stream: streamFromEnv(env, numberOr),
    replayDays: numberOr(env.MACRO_REPLAY_DAYS, REPLAY_DAYS),
    sheet: sheet.ask,
    killRules,
    retention: own || defaults.retainDays === undefined ? parseRetention(env.MACRO_RETAIN_DAYS, "MACRO_RETAIN_DAYS") : parseRetention(defaults.retainDays, defaults.retainSetting ?? "the host service's retention setting"),
    budget: parseBudgetMb(env.MACRO_DISK_BUDGET_MB, "MACRO_DISK_BUDGET_MB"),
  });
}
