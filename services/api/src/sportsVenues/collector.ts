/**
 * The sports venues collector: the cycle, the snapshot store and the routes, as one object two
 * hosts share. scripts/sportsVenuesReportService.ts runs it on its own port; the BTC curve
 * service mounts it at /sports so it costs no second web service (see `mountSports`).
 *
 * Read-only: public market-data endpoints, and Kalshi's public stream channels when the host has
 * a Kalshi key (the play record, playSources.ts). Nothing here can place an order.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { maintainLines, parseBudgetMb, parseRetention, utcDay, type Budget, type Retention } from "../btcCurve/dayFiles";
import type { PageLink } from "../btcCurve/pageLinks";
import { ReplayRefused, firstDayOf } from "../btcCurve/pairsReplayLoader";
import { crossReplayDays, crossRequestFrom } from "./crossReplayLoader";
import { readBoard } from "./boardRead";
import { cryptocomFeeFromEnv, newCryptocomCache, type CryptocomFee } from "./cryptocom";
import { HolderRecord } from "./holder";
import { buildReport, type ReportData } from "./report";
import { renderReportHtml } from "./reportHtml";
import { AUDIENCES, audienceOf, audienceState, keyMatches, type AudienceState } from "./audiences";
import { cryptocomFirst, dkexFirst, firstCardOf, kalshiFirst, novigFirst, renderFirstCardHtml, renderFirstLookHtml, rotheraFirst, underdogFirst } from "./firstLookHtml";
import { lockAtPrice, lockChoices, lockNow, lockPast, pastMoments, type LockChoice, type LockQuote, type PastMoment } from "./lockNow";
import { caseFrom } from "./brief";
import { renderBriefHtml } from "./briefHtml";
import { MOST_UNITS, PAST_PREFIX, SET_CONTRACTS, bookCountOf, renderProspectHtml, type ProspectLock, type ProspectSet } from "./prospectHtml";
import { renderDraftKingsHtml } from "./draftkingsHtml";
import { renderNovigHtml } from "./novigHtml";
import { loadNovigRecord, type NovigRecord } from "./novigRecord";
import { renderRobinhoodHtml } from "./robinhoodHtml";
import { loadKalshiRecord, type KalshiRecord } from "./kalshiRecord";
import { loadRotheraRecord, type RotheraRecord } from "./rotheraRecord";
import { renderUnderdogHtml } from "./underdogHtml";
import { loadUnderdogRecord, type UnderdogRecord } from "./underdogRecord";
import { renderCombosHtml } from "./combosHtml";
import { loadComboRecord } from "./combosRecord";
import type { ComboReport } from "./combosReplay";
import { loadKalshiComboRecord, type KalshiComboRecord } from "./kalshiCombosRecord";
import { DKEX_RUN_LEAGUES, dkexLeague, dkexRunSide, dkexRunsListed, loadDkexRecord, type DkexRecord } from "./dkexRecord";
import { et, renderLockHtml, renderReplayHtml } from "./replayHtml";
import { TapeRecord } from "./tape";
import { LIMIT_LEVELS, backStories, lockPoints } from "./tapeReplay";
import { FineRecord, PolledBooks, type BookTick, type PriceSource } from "./bookWatch";
import { DEMO_PARTNER, StandingEngine, limitsView, partnersFromEnv, type PartnerConfig } from "./standingEngine";
import { MAX_LOSS_SHARE, type InstructionAsk } from "./standing";
import { recordWords, renderEngineHtml } from "./standingHtml";
import { runTicket, type EngineRun, type FinishedSide, type RunAsk } from "./standingRun";
import { SnapshotStore } from "./store";
import { PlayRecorder } from "./playRecorder";
import type { PlaySource } from "./playSources";
import { renderPlayCardHtml } from "./playCardHtml";
import { renderPlayHtml } from "./playHtml";
import { PLAY_HEDGE_PATHS, PLAY_PATHS, PlayPages, playContractsOf, playFromEnv, type PlayContract, type PlaySettings } from "./playService";
import { SIDES, VENUES, type Game, type Side, type Snapshot } from "./types";

export { PLAY_CAPS, PLAY_LABEL, PLAY_PATHS, playFromEnv } from "./playService";

export interface SportsCollectorOptions {
  dataDir: string;
  intervalSec?: number;
  horizonMs?: number;
  sourceDeadlineMs?: number;
  /** how many hours of snapshots the page's window sections read; the day files keep every snapshot either way */
  windowHours?: number;
  retention?: Retention;
  budget?: Budget;
  log?: (line: string) => void;
  /** Crypto.com's exchange fee as it is counted; the flat fee of its schedule when not given */
  cryptocomFee?: CryptocomFee;
  /** test seam: the venue reads of one cycle */
  readGames?: (now: Date, health: Snapshot["health"]) => Promise<Game[]>;
  /** test seams of the trade tape: its fetch, and where the games shipped with the code are read from (null for none) */
  tape?: { fetchImpl?: typeof fetch; seedDir?: string | null; host?: string };
  /** the key of each page made for one reader, by its id (audiences.ts); a page with no key is off */
  audienceKeys?: Record<string, string | undefined>;
  /** the keys that open the host's own pages: a reader's page may not share one */
  hostKeys?: string[];
  /** test seam: where the record of DKeX's games is read from (null for none); the one shipped with the code when not given */
  dkexRecordPath?: string | null;
  /** test seam: where the record of Novig's games is read from (null for none); the one shipped with the code when not given */
  novigRecordPath?: string | null;
  /** test seam: where the record of Rothera's games is read from (null for none); the one shipped with the code when not given */
  rotheraRecordPath?: string | null;
  /** test seam: where the record of Kalshi's games is read from (null for none); the one shipped with the code when not given */
  kalshiRecordPath?: string | null;
  /** test seam: where the record of UDX's games is read from (null for none); the one shipped with the code when not given */
  underdogRecordPath?: string | null;
  /** test seam: where the replay of combos is read from (null for none); the one shipped with the code when not given */
  comboRecordPath?: string | null;
  /** test seam: the same for the replay of a day of Kalshi's combos */
  kalshiComboRecordPath?: string | null;
  /**
   * The standing engine (standingEngine.ts): its partners, how often the books of the contracts
   * it watches are read, and whether the bids of games in play are kept (bookWatch.ts).
   * `source` is the price feed; null for none (tests), the poll of Crypto.com's book when not given.
   */
  /**
   * The standing engine: its partners, how often the public book is read, the fine record, and
   * the price feed when it is not the service's own (null: none). `pairs` names the two
   * contracts of an event for a reader of games that is not the service's own.
   */
  standing?: { partners?: PartnerConfig[]; off?: string; pollSec?: number; fine?: boolean; fineKeepDays?: number; source?: PriceSource | null; pairs?: Map<string, Record<Side, string>> };
  /**
   * The play record (playRecorder.ts): every venue's book of the games being played, read as
   * fast as each venue gives it, with the score. Off when not given: a collector built by hand
   * (a test) reads nothing it was not asked to.
   */
  play?: PlaySettings & {
    fetchImpl?: typeof fetch;
    /** test seam: the sources, in place of the venues' own */
    sources?: PlaySource[];
  };
}

/**
 * What one /api/crossings request may ask of the running collector. A stored snapshot is the
 * whole board (about 80 KB), so a day is about 1,440 lines and 115 MB of JSON to read; the
 * read gives the loop back every few lines, but it is still this process's time. Past a cap
 * the request is refused in words; the command-line replay has no such caps.
 */
export const CROSSINGS_CAPS = { maxDays: 7, maxLags: 4, maxLagSec: 3600, maxLines: 12_000, maxMs: 60_000, tradesListed: 20 } as const;
const CROSSINGS_PARAMS = new Set(["edge", "size", "trade", "lag", "span", "phase", "tolerance", "days", "k"]);
export const CROSSINGS_LABEL = "paper only: what the stored public books showed, after fees, no orders placed; see assumptions in each result";

/** where a partner's system talks to the standing engine */
export const STANDING_BASE = "/standing/v1";
/** How often the public book of a watched contract is read, seconds, when nothing else is set. */
export const STANDING_POLL_SEC = 3;
/** a game's bids are kept from its scheduled start for this long */
export const FINE_AFTER_START_MS = 5 * 3_600_000;
const BODY_MAX = 16 * 1024;
/** how a finished game of DraftKings' is named in the engine page's list, apart from our own record's */
const DK_RUN_PREFIX = "dk:";
/** the reader's set-once card opens on a losing team bought in this range, cents, looked for this many games back */
const SET_OPENS_PAID = { from: 25, to: 75 };
const SET_OPENS_GAMES = 20;

interface ContractInfo {
  event: string;
  key: string;
  side: Side;
  startMs: number;
  league: string;
  label: string;
  team: string;
}

/** A request's body, to a ceiling; null when it is larger. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > BODY_MAX) over = true;
      else chunks.push(c);
    });
    req.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export class SportsCollector {
  readonly dataDir: string;
  readonly intervalSec: number;
  readonly windowHours: number;
  private readonly horizonMs: number;
  private readonly deadlineMs: number;
  private readonly retention: Retention;
  private readonly store: SnapshotStore;
  private readonly sincePath: string;
  private readonly holder: HolderRecord;
  private readonly tape: TapeRecord;
  private readonly audiences: AudienceState[];
  /** DKeX's finished games, replayed from its public files when the code was built (dkexRecord.ts); null when the file is not there */
  private readonly dkex: DkexRecord | null;
  /** Novig's finished games, replayed from its public files when the code was built (novigRecord.ts); null when the file is not there */
  private readonly novig: NovigRecord | null;
  /** Rothera's finished games, replayed from its public files when the code was built (rotheraRecord.ts); null when the file is not there */
  private readonly rothera: RotheraRecord | null;
  /** Kalshi's finished games, replayed from its public trade data when the code was built (kalshiRecord.ts); null when the file is not there */
  private readonly kalshi: KalshiRecord | null;
  /** UDX's finished games, replayed from its public files when the code was built (underdogRecord.ts); null when the file is not there */
  private readonly underdog: UnderdogRecord | null;
  /** combos bought on Crypto.com's exchange, replayed from the record kept of them (combosRecord.ts); null when the file is not there */
  private readonly combos: ComboReport | null;
  /** a day of combos bought on Kalshi, replayed from its public history (kalshiCombosRecord.ts); null when the file is not there */
  private readonly kalshiCombos: KalshiComboRecord | null;
  private readonly log: (line: string) => void;
  private readonly readGames: (now: Date, health: Snapshot["health"]) => Promise<Game[]>;
  private readonly cryptocomFee: CryptocomFee;
  private readonly cryptocomCache = newCryptocomCache();
  private readonly standing: StandingEngine;
  private readonly books: PriceSource | null;
  private readonly fine: FineRecord | null;
  private readonly fineKeepDays: number;
  private readonly givenPairs: Map<string, Record<Side, string>> | undefined;
  private readonly play: PlayRecorder | null;
  /** a game's replay as last worked, kept while its file is as it was */
  private readonly playPages: PlayPages;
  /** Crypto.com's contracts of the games the play record is reading, by symbol */
  private playContracts = new Map<string, PlayContract>();
  /** the winner contracts of the games on the board, by the exchange's symbol */
  private contractInfo = new Map<string, ContractInfo>();
  private inPlay = new Map<string, ContractInfo>();
  private collectingSince: string | null = null;
  private sinceOnDisk = false;
  private cycles = 0;
  private lastError = "";
  private reloaded: { points: number; ms: number; error?: string } | null = null;
  private report: { at: string; points: number; data: ReportData } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private setOpens: { stamp: string; on: { event: string; side: "away" | "home" } | null } | null = null;
  private stopped = false;
  /** one crossings replay at a time: a second request is told to wait, not queued */
  private crossingsRunning = false;

  constructor(opts: SportsCollectorOptions) {
    this.dataDir = opts.dataDir;
    this.intervalSec = Math.max(20, opts.intervalSec || 60);
    this.windowHours = Math.max(1, opts.windowHours || 72);
    this.horizonMs = opts.horizonMs ?? 3 * 86_400_000;
    this.deadlineMs = Math.max(10_000, opts.sourceDeadlineMs || 45_000);
    this.retention = opts.retention ?? parseRetention(undefined, "retainDays");
    this.log = opts.log ?? ((line) => console.log(line));
    this.cryptocomFee = opts.cryptocomFee ?? cryptocomFeeFromEnv({});
    this.readGames = opts.readGames ?? ((now, health) => this.readVenues(now, health));
    this.store = new SnapshotStore(opts.dataDir, { keepHours: this.windowHours, retention: this.retention, budget: opts.budget });
    this.sincePath = join(opts.dataDir, "collecting-since.txt");
    this.holder = new HolderRecord(join(opts.dataDir, "holder-count.json"), (what, write) => this.store.guardWrite(what, write));
    // a key two entries share opens neither: a reader's key must never open the internal pages
    const keys = AUDIENCES.map((a) => (opts.audienceKeys?.[a.id] ?? "").trim());
    this.audiences = AUDIENCES.map((a, i) => audienceState(a, keys[i], [...(opts.hostKeys ?? []), ...keys.filter((k, j) => j !== i && k)]));
    this.dkex = opts.dkexRecordPath === null ? null : loadDkexRecord(opts.dkexRecordPath);
    this.novig = opts.novigRecordPath === null ? null : loadNovigRecord(opts.novigRecordPath);
    this.rothera = opts.rotheraRecordPath === null ? null : loadRotheraRecord(opts.rotheraRecordPath);
    this.kalshi = opts.kalshiRecordPath === null ? null : loadKalshiRecord(opts.kalshiRecordPath);
    this.underdog = opts.underdogRecordPath === null ? null : loadUnderdogRecord(opts.underdogRecordPath);
    this.combos = opts.comboRecordPath === null ? null : loadComboRecord(opts.comboRecordPath);
    this.kalshiCombos = opts.kalshiComboRecordPath === null ? null : loadKalshiComboRecord(opts.kalshiComboRecordPath);
    this.tape = new TapeRecord({
      dir: join(opts.dataDir, "tape"),
      fee: { theta: this.cryptocomFee.theta, flat: this.cryptocomFee.flatCents },
      guard: (what, write) => this.store.guardWrite(what, write),
      log: this.log,
      ...(opts.tape ?? {}),
    });
    const guard = (what: string, write: () => void): boolean => this.store.guardWrite(what, write);
    this.standing = new StandingEngine({
      dir: join(opts.dataDir, "standing"),
      fee: this.feeTerms,
      partners: opts.standing?.partners,
      off: opts.standing?.off,
      guard,
      log: this.log,
      fetchImpl: opts.tape?.fetchImpl,
      startOf: (contract) => this.contractInfo.get(contract)?.startMs ?? null,
      listed: (contract) => this.contractInfo.has(contract),
      record: () => this.tape.report().all,
      onChange: () => this.refreshWatch(),
    });
    this.books =
      opts.standing?.source === undefined ? new PolledBooks({ everyMs: (opts.standing?.pollSec ?? STANDING_POLL_SEC) * 1000, fetchImpl: opts.tape?.fetchImpl, host: opts.tape?.host }) : opts.standing.source;
    this.fine = opts.standing?.fine === false ? null : new FineRecord(join(opts.dataDir, "fine"), guard);
    this.fineKeepDays = opts.standing?.fineKeepDays ?? 30;
    this.givenPairs = opts.standing?.pairs;
    this.play = opts.play ? new PlayRecorder({ dir: join(opts.dataDir, "play"), guard, log: this.log, ...opts.play }) : null;
    // Crypto.com's two contracts of each game come from the standing book watch, with the contracts it reads for its own work
    this.playPages = new PlayPages(this.play, () => (this.books ? { cryptocom: this.books.health() } : {}));
    try {
      if (existsSync(this.sincePath)) this.collectingSince = readFileSync(this.sincePath, "utf8").trim() || null;
    } catch {
      // a marker that cannot be read is written again by the first cycle that can
    }
    this.sinceOnDisk = this.collectingSince !== null;
  }

  private readVenues(now: Date, health: Snapshot["health"]): Promise<Game[]> {
    return readBoard({ nowMs: now.getTime(), horizonMs: this.horizonMs, deadlineMs: this.deadlineMs, cryptocomCache: this.cryptocomCache, cryptocomFee: this.cryptocomFee }, health);
  }

  async collectOnce(now = new Date()): Promise<Snapshot> {
    const health: Snapshot["health"] = {};
    const snapshot: Snapshot = { at: now.toISOString(), games: await this.readGames(now, health), health };
    this.store.append(snapshot);
    this.holder.add(this.store.getHistory().slice(-1));
    this.tape.track(snapshot.games, this.cryptocomCache.pairs, now.getTime());
    // a cycle the board's first read did not answer says nothing about what is listed: the contracts
    // known stay known, so a game in play goes on being read and kept, and a rule can still be set
    if (snapshot.games.length || health.kalshi?.ok !== false) this.readContracts(snapshot.games);
    this.standing.sweep(now.getTime());
    // the same rule as the contracts: a cycle the board's first read did not answer lets no game go
    if (this.play && (snapshot.games.length || health.kalshi?.ok !== false)) {
      this.play.watch(snapshot.games, now.getTime());
      this.playContracts = playContractsOf(this.play.games(), (event) => this.cryptocomCache.pairs.get(event) ?? this.givenPairs?.get(event), this.playContracts);
    }
    this.refreshWatch(now.getTime());
    const since = this.collectingSince ?? snapshot.at;
    this.collectingSince = since;
    // tried again every cycle until it lands: a marker that failed once would otherwise never be written
    if (!this.sinceOnDisk) this.sinceOnDisk = this.store.guardWrite("collecting-since.txt", () => writeFileSync(this.sincePath, since));
    this.cycles += 1;
    if (this.cycles % 60 === 0) this.maintain(now.getTime());
    return snapshot;
  }

  /** The winner contracts of the games Crypto.com lists, by symbol: what a partner names a ticket's contract by. */
  private readContracts(games: Game[]): void {
    const next = new Map<string, ContractInfo>();
    for (const g of games) {
      const l = g.listings.find((x) => x.venue === "cryptocom");
      const pair = l ? (this.cryptocomCache.pairs.get(l.id) ?? this.givenPairs?.get(l.id)) : undefined;
      const startMs = Date.parse(l?.startsAt ?? g.startsAt);
      if (!l || !pair || !Number.isFinite(startMs)) continue;
      for (const side of SIDES) next.set(pair[side], { event: l.id, key: g.key, side, startMs, league: g.league, label: `${g.awayName} at ${g.homeName}`, team: side === "away" ? g.awayName : g.homeName });
    }
    this.contractInfo = next;
  }

  /** What the price feed reads: every contract with an instruction on it, and the two contracts of every game in play. */
  private refreshWatch(nowMs = Date.now()): void {
    const symbols = new Set(this.standing.contracts());
    const inPlay = new Map<string, ContractInfo>();
    if (this.fine) {
      for (const [symbol, info] of this.contractInfo) {
        if (info.startMs > nowMs || nowMs > info.startMs + FINE_AFTER_START_MS) continue;
        symbols.add(symbol);
        inPlay.set(symbol, info);
      }
      for (const info of this.inPlay.values()) if (![...inPlay.values()].some((x) => x.event === info.event)) this.fine.forget(info.event);
    }
    this.inPlay = inPlay;
    // the play record reads a game from a little before its start: its two contracts are read from then
    for (const symbol of this.playContracts.keys()) symbols.add(symbol);
    this.books?.watch(symbols);
  }

  /** A bid from the feed: the engine acts on it, and a game in play has it kept. */
  private onTick(tick: BookTick): void {
    try {
      this.standing.onTick(tick);
      const info = this.inPlay.get(tick.symbol);
      if (info && this.fine) this.fine.add(info.event, info.side, tick);
      const listed = this.playContracts.get(tick.symbol);
      if (listed) this.play?.tick("cryptocom", listed.key, listed.side, tick);
    } catch (err) {
      this.lastError = `standing engine: ${(err as Error).message.slice(0, 160)}`;
    }
  }

  /** The hourly pass over the day files, never awaited by a cycle: the retention sweep and at most one closed day gzipped. */
  private maintain(nowMs = Date.now()): void {
    try {
      const gone = this.fine?.prune(this.fineKeepDays, nowMs) ?? 0;
      if (gone) this.log(`[sports-venues] fine record: ${gone} file${gone === 1 ? "" : "s"} older than ${this.fineKeepDays} days removed`);
    } catch {
      // tried again in an hour
    }
    void this.store.maintain(nowMs).then((r) => {
      for (const line of maintainLines(r, this.retention)) this.log(`[sports-venues] ${line}`);
    });
    void this.play?.maintain(nowMs);
  }

  /** Reload the window from the day files. It never throws: what went wrong is kept for /healthz. */
  async load(nowMs = Date.now()): Promise<number> {
    const t0 = Date.now();
    try {
      const points = await this.store.load(nowMs);
      // snapshots in the window the holder count has not seen (taken before it existed, or while its file could not be written)
      this.holder.add(this.store.getHistory());
      await this.tape.boot(nowMs);
      this.standing.boot();
      this.reloaded = { points, ms: Date.now() - t0 };
      this.log(`[sports-venues] data dir ${this.dataDir} · ${points} snapshots reloaded in ${Math.round(this.reloaded.ms / 1000)}s · window ${this.windowHours}h · interval ${this.intervalSec}s · ${this.store.startupLine()}`);
      return points;
    } catch (err) {
      this.reloaded = { points: 0, ms: Date.now() - t0, error: (err as Error).message.slice(0, 160) };
      this.log(`[sports-venues] the reload on start-up failed (${this.reloaded.error}); the cycles start without it`);
      // the tape does not depend on the window: its own files are read whether the snapshots were or not
      await this.tape.boot(nowMs);
      this.standing.boot();
      return 0;
    }
  }

  /** The cycles start whether the reload ends well or not: recording new data never waits on old data. */
  start(): void {
    void this.load().then(() => {
      if (this.stopped) return;
      this.maintain();
      this.books?.start(
        (tick) => this.onTick(tick),
        (symbol) => this.standing.gone(symbol),
      );
      this.play?.start();
      void this.loop();
    });
  }

  stop(): void {
    this.stopped = true;
    this.books?.stop();
    this.play?.stop();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async loop(): Promise<void> {
    try {
      await this.collectOnce();
      this.lastError = "";
      // the exchange's trades for the games on the board: off the cycle, so a slow tape never delays a snapshot
      void this.tapePass();
    } catch (err) {
      this.lastError = (err as Error).message.slice(0, 200);
      this.log(`[sports-venues] cycle failed: ${this.lastError}`);
    }
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.loop(), this.intervalSec * 1000);
  }

  /** One pass of the trade tape over the games being recorded: read what is new, close what is over. It never throws. */
  tapePass(nowMs = Date.now()): Promise<void> {
    return this.tape.pass(nowMs, this.store.getHistory());
  }

  private get feeTerms(): { theta: number; flat: number } {
    return { theta: this.cryptocomFee.theta, flat: this.cryptocomFee.flatCents };
  }

  private get feeWords(): string {
    return this.cryptocomFee.flatCents > 0 ? `${this.cryptocomFee.flatCents}¢ a contract` : `${this.cryptocomFee.theta}·p·(1−p) a contract`;
  }

  health(): Record<string, unknown> {
    const latest = this.store.getLatest();
    return {
      warm: Boolean(latest),
      at: latest?.at ?? null,
      games: latest?.games.length ?? 0,
      cycles: this.cycles,
      historyPoints: this.store.getHistory().length,
      windowHours: this.windowHours,
      intervalSec: this.intervalSec,
      reload: this.reloaded ?? "in progress",
      venuesNotAnswering: latest ? Object.entries(latest.health).filter(([, h]) => !h.ok).map(([name, h]) => `${name}: ${h.detail ?? "down"}`) : [],
      // a venue that answered and still left games off the board, in its reader's words
      venueNotes: latest ? Object.entries(latest.health).filter(([, h]) => h.ok && h.detail).map(([name, h]) => `${name}: ${h.detail}`) : [],
      // games each venue is on, in the latest snapshot: a venue that answers with nothing shows as 0 here
      listed: latest ? Object.fromEntries(VENUES.map((v) => [v, latest.games.filter((g) => g.listings.some((l) => l.venue === v)).length])) : undefined,
      lastError: this.lastError || undefined,
      holderCount: this.holder.summary(),
      tape: this.tape.health(),
      // in order, without a name: /healthz needs no key
      audiencePages: this.audiences.map((a) => (a.key ? "on" : `off: ${a.off}`)),
      // the last day of DKeX's public files the shipped record was built from; null with no record
      dkexThrough: this.dkex?.lastDay ?? null,
      // the same of Novig's
      novigThrough: this.novig?.lastDay ?? null,
      // and of Rothera's
      rotheraThrough: this.rothera?.lastDay ?? null,
      // the day of the last game in the shipped record of Kalshi's; null with no record
      kalshiThrough: this.kalshi?.lastDay ?? null,
      // the last day of UDX's public files the shipped record was built from; null with no record
      underdogThrough: this.underdog?.lastDay ?? null,
      // the last reading of the shipped record of combos; null with no record
      combosThrough: this.combos ? new Date(this.combos.toMs).toISOString() : null,
      standing: { ...this.standing.health(), feed: this.books ? this.books.health() : "off", fine: this.fine ? { ...this.fine.health(), gamesInPlay: new Set([...this.inPlay.values()].map((x) => x.event)).size, keepDays: this.fineKeepDays } : "off" },
      play: this.play ? this.play.health() : "off",
      data: this.store.dataHealth(),
    };
  }

  /**
   * The report over the window, built once per snapshot and kept until the next: the window
   * tally walks every snapshot kept, so a page left refreshing costs one pass a cycle, not one
   * per view.
   */
  reportData(): ReportData | null {
    const latest = this.store.getLatest();
    if (!latest) return null;
    const history = this.store.getHistory();
    if (!this.report || this.report.at !== latest.at || this.report.points !== history.length) {
      const data = buildReport({ snapshot: latest, history, intervalSec: this.intervalSec, collectingSince: this.collectingSince, windowHours: this.windowHours, holder: this.holder.report() });
      this.report = { at: latest.at, points: history.length, data };
    }
    return this.report.data;
  }

  /**
   * The crossings replay over the stored snapshots for a small request (`edge`, `size`,
   * `trade`, `lag`, `span`, `phase`, `tolerance`, `days`): the last `days` UTC days, one
   * result per lag. Read-only. Anything over CROSSINGS_CAPS, a parameter that cannot be read,
   * a parameter this route does not know, or a second request while one runs is refused in
   * plain words.
   */
  async crossings(params: URLSearchParams, nowMs = Date.now()): Promise<{ status: number; body: Record<string, unknown> }> {
    const caps = CROSSINGS_CAPS;
    const refuse = (status: number, error: string) => ({ status, body: { ok: false, refused: true, error, caps } });
    const unknown = [...params.keys()].filter((k) => !CROSSINGS_PARAMS.has(k));
    if (unknown.length) return refuse(400, `This replay does not know "${unknown[0]}". It takes edge, size, trade, lag, span, phase, tolerance and days.`);
    let req;
    try {
      req = crossRequestFrom((name) => params.get(name), caps);
    } catch (err) {
      if (err instanceof ReplayRefused) return refuse(400, err.message);
      throw err;
    }
    if (this.crossingsRunning) return refuse(429, "A crossings replay is already running on this service. Ask again in a few seconds.");
    this.crossingsRunning = true;
    try {
      const days = req.days ?? 1;
      const run = await crossReplayDays({ dir: this.dataDir, fromDay: firstDayOf(days, nowMs), toDay: utcDay(nowMs), rules: req.rules, intervalSec: this.intervalSec, keepTrades: caps.tradesListed, maxLines: caps.maxLines, maxMs: caps.maxMs });
      return { status: 200, body: { ok: true, label: CROSSINGS_LABEL, days, caps, ...run } };
    } catch (err) {
      if (err instanceof ReplayRefused) return refuse(400, err.message);
      return { status: 500, body: { ok: false, error: `The replay stopped: ${(err as Error).message.slice(0, 160)}` } };
    } finally {
      this.crossingsRunning = false;
    }
  }

  /**
   * Serve one request whose path is already relative to the mount (`/`, `/api/report`,
   * `/api/latest`, `/api/crossings`, `/replay`, `/api/replay`, `/lock`, `/api/lock`, and the
   * play record's PLAY_PATHS). Returns false when the path is not one of ours so the host can 404 it. The
   * host has already checked its access key.
   *
   * `lockPages: false` leaves the replay, the lock and the play record out: a host whose key is
   * held by someone those are not for serves the board alone. The Lock in pages are reached
   * under a reader's own key and the play record under the internal one (audience()).
   */
  handle(_req: IncomingMessage, res: ServerResponse, path: string, url: URL, given: { links?: PageLink[]; lockPages?: boolean } = {}): boolean {
    const lockPages = given.lockPages !== false;
    // the play record is the company's own, like the Lock in pages: not served under a host's key that others hold
    if (!lockPages && (["/replay", "/api/replay", "/lock", "/api/lock"].includes(path) || (PLAY_PATHS as readonly string[]).includes(path) || (PLAY_HEDGE_PATHS as readonly string[]).includes(path))) return false;
    // on its own there is no host to say where the pages sit: they are at the root, under the key this request came with
    const key = url.searchParams.get("k");
    const opts = { links: given.links ?? (key ? [{ label: "Sports", href: `/?k=${encodeURIComponent(key)}` }] : undefined) };
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const html = (body: string) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(body);
    };
    if (path === "/api/replay") {
      json(200, { fee: this.feeTerms, report: this.tape.report(), recording: this.tape.recording() });
      return true;
    }
    if (path === "/replay") {
      html(renderReplayHtml(this.tape.report(), this.tape.recording(), { refreshSec: this.intervalSec * 5, links: opts.links, feeWords: this.feeWords }));
      return true;
    }
    if (path === "/lock" || path === "/api/lock") {
      const view = this.lockView(url);
      if (path === "/api/lock") json(200, { at: view.at, fee: this.feeTerms, quote: view.quote, choices: view.choices });
      else html(renderLockHtml({ ...view, refreshSec: this.intervalSec, links: opts.links }));
      return true;
    }
    if (path === "/api/report") {
      const data = this.reportData();
      data ? json(200, data) : json(503, { ok: false, error: "warming up" });
      return true;
    }
    if (path === "/api/crossings") {
      // the board's own books replayed, not a Lock in page: served with the board
      this.crossings(url.searchParams).then(
        (r) => json(r.status, r.body),
        (err) => json(500, { ok: false, error: `The replay stopped: ${String((err as Error)?.message ?? err).slice(0, 160)}` }),
      );
      return true;
    }
    if (this.playPages.serve(res, path, url)) return true;
    if (path === "/api/latest") {
      const latest = this.store.getLatest();
      latest ? json(200, latest) : json(503, { ok: false, error: "warming up" });
      return true;
    }
    if (path === "/" || path === "") {
      const data = this.reportData();
      res.writeHead(data ? 200 : 503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(
        data
          ? renderReportHtml(data, { refreshSec: this.intervalSec, links: opts.links, lockPages })
          : `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="10"><title>warming up</title><p style="font:16px system-ui;padding:40px">First snapshot in progress. This page refreshes itself.</p>`,
      );
      return true;
    }
    return false;
  }

  /**
   * A page with a key of its own (audiences.ts): the one made for a reader, or the internal
   * pages. True when the address is one of those, whatever the key: a wrong key is a 404 here and never reaches the
   * host's own pages. Checked before the host's key, which does not open these.
   */
  audience(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    if (url.pathname === STANDING_BASE || url.pathname.startsWith(`${STANDING_BASE}/`)) {
      void this.standingApi(req, res, url).catch((err) => {
        this.lastError = `standing API: ${(err as Error).message.slice(0, 160)}`;
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: "the request failed" }));
      });
      return true;
    }
    const found = audienceOf(this.audiences, url.pathname);
    if (!found) return false;
    const { state, sub } = found;
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "referrer-policy": "no-referrer", "x-robots-tag": "noindex, nofollow" });
      res.end(body);
    };
    if (!state.key || !keyMatches(url.searchParams.get("k"), state.key)) {
      send(404, "text/plain", "not found");
      return true;
    }
    const q = `?k=${encodeURIComponent(state.key)}`;
    if (state.kind === "internal") {
      // the full tables, the method and the lock card with its order: the company's own
      const link = (here: boolean, label: string, href: string) => (here ? `<b>${label}</b>` : `<a href="${href}">${label}</a>`);
      const nav = (here: "replay" | "lock" | "brief" | "engine" | "combos" | "play") =>
        `<nav style="font-size:13px;margin:0 0 10px;color:#6b7280"><b>Internal</b> · ${link(here === "replay", "Lock in, replayed on real trades", `${state.base}${q}`)} · ${link(here === "lock", "Lock in now", `${state.base}/lock${q}`)} · ${link(here === "engine", "Standing engine", `${state.base}/engine${q}`)} · ${link(here === "combos", "Combos", `${state.base}/combos${q}`)} · ${link(here === "brief", "Meeting brief", `${state.base}/brief${q}`)} · ${link(here === "play", "In play", `${state.base}/play${q}`)}</nav>`;
      // the play record: every venue's book of the games being played, and what it says
      if (this.playPages.serve(res, sub, url)) return true;
      if (sub === "/play") {
        void this.playPages.page(url, { base: state.base, key: state.key, nav: nav("play") }).then(
          (view) => ("error" in view ? send(view.error.startsWith("days") ? 400 : 404, "text/plain", view.error) : send(200, "text/html", renderPlayHtml(view))),
          () => {
            if (!res.headersSent) send(500, "text/plain", "This page failed on this request.");
          },
        );
        return true;
      }
      // the finished games' cards added up (playCard.ts)
      if (sub === "/play/scorecard") {
        void this.playPages.scorecard(url, { base: state.base, key: state.key, nav: nav("play") }).then(
          (view) => ("error" in view ? send(view.error.startsWith("days") || view.error.startsWith("league") ? 400 : 404, "text/plain", view.error) : send(200, "text/html", renderPlayCardHtml(view))),
          () => {
            if (!res.headersSent) send(500, "text/plain", "This page failed on this request.");
          },
        );
        return true;
      }
      if (sub === "/engine/set" || sub === "/engine/stop") {
        void this.engineForm(req, res, sub, `${state.base}/engine${q}`).catch(() => {
          if (!res.headersSent) send(500, "text/plain", "This page failed on this request.");
        });
        return true;
      }
      if (sub === "/engine") {
        send(200, "text/html", renderEngineHtml(this.engineView(url, { base: state.base, key: state.key, nav: nav("engine") })));
        return true;
      }
      if (sub === "/") send(200, "text/html", renderReplayHtml(this.tape.report(), this.tape.recording(), { feeWords: this.feeWords, nav: nav("replay") }));
      else if (sub === "/lock") send(200, "text/html", renderLockHtml({ ...this.lockView(url), refreshSec: this.intervalSec, links: [{ label: "Sports", href: `${state.base}${q}` }], nav: nav("lock") }));
      else if (sub === "/api") send(200, "application/json", JSON.stringify({ fee: this.feeTerms, report: this.tape.report(), recording: this.tape.recording() }));
      else if (sub === "/combos" || sub === "/combos/kalshi") {
        const onKalshi = sub === "/combos/kalshi";
        const views = `<nav style="font-size:13px;margin:0 0 10px;color:#6b7280">${link(!onKalshi, "Crypto.com's exchange", `${state.base}/combos${q}`)} · ${link(onKalshi, "Kalshi", `${state.base}/combos/kalshi${q}`)}</nav>`;
        send(200, "text/html", onKalshi ? renderCombosHtml(this.kalshiCombos, { nav: nav("combos"), views, kalshi: this.kalshiCombos }) : renderCombosHtml(this.combos, { nav: nav("combos"), views }));
      }
      else if (sub === "/brief")
        send(
          200,
          "text/html",
          renderBriefHtml({
            base: state.base,
            key: state.key,
            nav: nav("brief"),
            report: this.tape.report(),
            recording: this.tape.recording(),
            fee: this.feeTerms,
            feeWords: this.feeWords,
            book: bookCountOf(this.holder.report()),
            own: caseFrom({ share: url.searchParams.get("share"), adoption: url.searchParams.get("adoption"), growth: url.searchParams.get("growth") }),
          }),
        );
      else send(404, "text/plain", "not found");
      return true;
    }
    if (state.kind === "first") {
      // two addresses and nothing behind them: the page, and the card sized as an image
      if (sub !== "/" && sub !== "/card") {
        send(404, "text/plain", "not found");
        return true;
      }
      const source =
        state.id === "novig-first"
          ? novigFirst(this.novig)
          : state.id === "draftkings-first"
            ? dkexFirst(this.dkex)
            : state.id === "robinhood-first"
              ? rotheraFirst(this.rothera)
              : state.id === "kalshi-first"
                ? kalshiFirst(this.kalshi)
                : state.id === "underdog-first"
                  ? underdogFirst(this.underdog)
                  : cryptocomFirst(this.tape.report(), this.feeWords);
      const input = { audience: { name: state.name, short: state.short, base: state.base }, key: state.key, ...source };
      send(200, "text/html", sub === "/card" ? renderFirstCardHtml(firstCardOf(input)) : renderFirstLookHtml(input));
      return true;
    }
    // a reader's page is one address: no tables behind it, no JSON
    if (sub !== "/") {
      send(404, "text/plain", "not found");
      return true;
    }
    if (state.kind === "exchange") {
      const given = (name: string) => url.searchParams.get(name) || "";
      const asked = { audience: { name: state.name, short: state.short, base: state.base }, key: state.key, ask: { contracts: given("n"), paid: given("paid"), price: given("price") }, set: { game: given("g"), contracts: given("gn"), paid: given("gp"), back: given("gb"), limit: given("gl") } };
      // each exchange has its own record and its own words
      send(
        200,
        "text/html",
        state.id === "novig"
          ? renderNovigHtml({ ...asked, record: this.novig })
          : state.id === "robinhood"
            ? renderRobinhoodHtml({ ...asked, record: this.rothera })
            : state.id === "underdog"
              ? renderUnderdogHtml({ ...asked, record: this.underdog })
              : renderDraftKingsHtml({ ...asked, record: this.dkex }),
      );
      return true;
    }
    send(
      200,
      "text/html",
      renderProspectHtml({
        audience: { name: state.name, short: state.short, base: state.base },
        key: state.key,
        report: this.tape.report(),
        fee: this.feeTerms,
        feeWords: this.feeWords,
        book: bookCountOf(this.holder.report()),
        lock: this.audienceLock(url),
        set: this.audienceSet(url),
      }),
    );
    return true;
  }

  // -------------------------------------------------------------------------
  // the standing engine: a partner's calls, and the internal page
  // -------------------------------------------------------------------------

  /** A partner's system: its key in a header, JSON in and out. A key in an address would end up in logs. */
  private async standingApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      res.end(JSON.stringify(body));
    };
    const auth = String(req.headers.authorization ?? "");
    const partner = this.standing.partnerOf(/^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, "").trim() : String(req.headers["x-api-key"] ?? "").trim());
    if (!partner) return send(401, { ok: false, error: "a partner's key is needed: authorization: Bearer <key>" });
    const sub = url.pathname.slice(STANDING_BASE.length).replace(/\/$/, "") || "/";
    const method = req.method ?? "GET";
    let body: Record<string, unknown> = {};
    if (method === "POST") {
      const text = await readBody(req);
      if (text === null) return send(413, { ok: false, error: "the body is too large" });
      try {
        const parsed: unknown = text.trim() ? JSON.parse(text) : {};
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("not an object");
        body = parsed as Record<string, unknown>;
      } catch {
        return send(400, { ok: false, error: "the body is not a JSON object" });
      }
    } else if (method !== "GET") return send(405, { ok: false, error: "GET or POST" });
    const answer = (a: { status: number; body: Record<string, unknown> }): void => send(a.status, a.body);
    if (method === "GET" && sub === "/") return send(200, { ok: true, partner: partner.id, signals: partner.signalUrl ? "webhook" : "pull", lossLimitLevels: LIMIT_LEVELS, maxLossPercent: MAX_LOSS_SHARE, feed: this.books?.name ?? "none" });
    if (method === "GET" && sub === "/contracts") {
      const nowMs = Date.now();
      return send(200, {
        ok: true,
        contracts: [...this.contractInfo].map(([contract, c]) => ({ contract, league: c.league, game: c.label, wins: c.team, startsAt: new Date(c.startMs).toISOString(), started: c.startMs <= nowMs })),
      });
    }
    if (method === "POST" && sub === "/quote") return answer(this.standingQuote(body));
    if (method === "POST" && sub === "/instructions") return answer(this.standing.set(partner, body as InstructionAsk));
    const ins = /^\/instructions\/([A-Za-z0-9_-]{1,40})(\/done)?$/.exec(sub);
    if (ins && method === "GET" && !ins[2]) return answer(this.standing.get(partner, ins[1]));
    if (ins && method === "POST" && ins[2]) return answer(this.standing.done(partner, ins[1], body));
    if (method === "GET" && sub === "/signals") return answer(this.standing.pending(partner));
    const sig = /^\/signals\/([A-Za-z0-9_-]{1,40})\/result$/.exec(sub);
    if (sig && method === "POST") return answer(this.standing.result(partner, sig[1], body));
    send(404, { ok: false, error: "not found" });
  }

  /** The choices on a position now: at the bid of a contract on the board, or at a price the partner names. */
  private standingQuote(body: Record<string, unknown>): { status: number; body: Record<string, unknown> } {
    const info = typeof body.contract === "string" ? this.contractInfo.get(body.contract) : undefined;
    const latest = this.store.getLatest();
    const record = this.tape.report().all;
    const ask = { contracts: body.contracts as string | number, paid: body.paidCents as string | number };
    const quote =
      info && latest ? lockNow(latest.games, { game: `${info.key}|${info.side}`, ...ask }, this.feeTerms, Date.now(), record) : body.priceCents !== undefined ? lockAtPrice({ ...ask, price: body.priceCents as string | number }, this.feeTerms, record) : null;
    if (!quote) return { status: 404, body: { ok: false, error: "contract: not one this service lists now. Send priceCents to have the position priced at a price of your own." } };
    const { plan, ...rest } = quote;
    return { status: 200, body: { ok: true, at: info ? (latest?.at ?? null) : null, quote: rest, stakeBack: plan?.back ?? null, lossLimits: plan ? limitsView(plan) : [] } };
  }

  /** The contract of a side on the board, by the page's own name for it (`key|side`). */
  private contractOf(choice: string): string | null {
    const [key, side] = choice.split("|");
    for (const [symbol, info] of this.contractInfo) if (info.key === key && info.side === side) return symbol;
    return null;
  }

  /** The internal page's two forms: set a demonstration instruction, stop one. Then back to the page. */
  private async engineForm(req: IncomingMessage, res: ServerResponse, sub: string, back: string): Promise<void> {
    const to = (message: string, extra = ""): void => {
      res.writeHead(303, { location: `${back}&msg=${encodeURIComponent(message)}${extra}`, "cache-control": "no-store" });
      res.end();
    };
    if (req.method !== "POST") return to("");
    const form = new URLSearchParams((await readBody(req)) ?? "");
    const demo = this.standing.demoPartner();
    if (sub === "/engine/stop") {
      const a = this.standing.done(demo, form.get("id") ?? "", { why: "cancelled" });
      return to(a.status === 200 ? "Stopped." : String(a.body.error ?? "Not stopped."));
    }
    const game = form.get("game") ?? "";
    const contract = this.contractOf(game);
    const latest = this.store.getLatest();
    const priced = contract && latest ? lockNow(latest.games, { game, contracts: form.get("n") || "50", paid: form.get("paid") || "" }, this.feeTerms, Date.now()) : null;
    if (!contract || !priced) return to("That game is not on the board any more.");
    const limit = Number(form.get("limit") || 0);
    const a = this.standing.set(demo, { ticket: `demo ${new Date().toISOString().slice(11, 19)}`, contract, contracts: priced.contracts, paidCents: priced.paidCents, stakeBack: form.get("back") === "0" ? false : "signal", lossLimit: limit || false });
    const notes = (a.body.notes as string[] | undefined)?.join(" ") ?? "";
    const set = a.body.instruction as { lossLimit: { percent: number } | null } | undefined;
    const rec = (a.body.limits as Array<{ percent: number; record: { per100Fell: number; per100FellThenWon: number; games: number } | null }> | undefined)?.find((l) => l.percent === set?.lossLimit?.percent)?.record;
    to(a.status === 201 ? `Set on ${priced.team}: ${priced.contracts} contracts at ${priced.paidCents}¢.${rec ? ` ${recordWords({ fell: rec.per100Fell, won: rec.per100FellThenWon, games: rec.games })}` : ""}${notes ? ` ${notes}` : ""}${priced.inPlay ? "" : " The game has not started: prices count from the scheduled start."}` : String(a.body.error ?? "Not set."), `&game=${encodeURIComponent(game)}`);
  }

  private engineView(url: URL, given: { base: string; key: string; nav: string }): Parameters<typeof renderEngineHtml>[0] {
    const latest = this.store.getLatest();
    const ask = (name: string) => url.searchParams.get(name) || "";
    const view = this.standing.view();
    const report = this.tape.report();
    const finished = report.games.flatMap((g) => {
      const [away, home] = g.label.split(" at ");
      return [
        { value: `${g.event}|away`, label: `${et(g.startMs)} · ${g.league.toUpperCase()} · ${g.label} · ${away} to win` },
        { value: `${g.event}|home`, label: `${et(g.startMs)} · ${g.league.toUpperCase()} · ${g.label} · ${home} to win` },
      ];
    });
    const story = backStories(report.stories).find((s) => !s.won) ?? report.stories[0];
    const filled = {
      game: ask("game"),
      n: ask("n") || (story ? String(story.qty / 100) : "50"),
      paid: ask("paid") || (ask("run") || !story ? "" : String(story.price / 100)),
      limit: ask("limit") || "50",
      back: ask("back") !== "0",
      hold: ask("hold") || "0",
      run: ask("run") || (story ? `${story.event}|${story.side}` : ""),
      // the form for a game on the board starts from a round ticket at the price now, not from the finished game's ticket
      liveN: ask("run") ? "100" : ask("n") || "100",
      livePaid: ask("run") ? "" : ask("paid"),
    };
    const dkGames = dkexRunsListed(this.dkex?.runs ?? [], DKEX_RUN_LEAGUES);
    return {
      ...given,
      feeWords: this.feeWords,
      health: this.standing.health(),
      feed: this.books ? this.books.health() : "off",
      fine: this.fine ? { ...this.fine.health(), gamesInPlay: new Set([...this.inPlay.values()].map((x) => x.event)).size } : "off",
      instructions: view.instructions,
      signals: view.signals,
      nameOf: (contract) => {
        const info = this.contractInfo.get(contract);
        return info ? `${info.team} to win · ${info.label}` : contract;
      },
      live: latest ? lockChoices(latest.games, Date.now()) : [],
      boardNotRead: !!latest && latest.games.length === 0 && latest.health.kalshi?.ok === false,
      finished,
      finishedDk: dkGames.flatMap((g) =>
        (["away", "home"] as const).map((s) => ({ value: `${DK_RUN_PREFIX}${g.event}|${s}`, label: `${et(g.startMs)} · ${dkexLeague(g.league)} · ${g.names.away} v ${g.names.home} · ${g.names[s]} to win` })),
      ),
      dkThrough: this.dkex?.lastDay,
      dkFirst: dkGames[0] ? `${DK_RUN_PREFIX}${dkGames[0].event}|${dkGames[0].winner === "away" ? "home" : "away"}` : undefined,
      run: filled.run && (ask("run") || story) ? this.engineRun(filled) : null,
      runDk: filled.run.startsWith(DK_RUN_PREFIX),
      ask: filled,
      message: ask("msg") || undefined,
    };
  }

  /** An instruction over the bids of a finished game, the ticket bought before the start. A game of DraftKings' is named "dk:<event>|<side>". */
  private engineRun(ask: RunAsk & { run: string }): EngineRun | null {
    const [event, side] = ask.run.split("|");
    if (side !== "away" && side !== "home") return null;
    if (event.startsWith(DK_RUN_PREFIX)) {
      const game = this.dkex?.runs?.find((g) => g.event === event.slice(DK_RUN_PREFIX.length));
      return game && this.dkex ? runTicket(dkexRunSide(game, side), ask, this.dkex.fee, this.dkex.report.all) : null;
    }
    const game = this.finishedSide(event, side);
    return game ? runTicket(game, ask, this.feeTerms, this.tape.report().all) : null;
  }

  /** One side of a finished game of our own record, as a run needs it: its bids, and the last price paid before the start. */
  private finishedSide(event: string, side: "away" | "home"): (FinishedSide & { loser: "away" | "home" | null }) | null {
    const game = this.tape.capsule(event);
    if (!game) return null;
    const { points } = lockPoints(game.book[side], game.trades[side], this.feeTerms);
    const before = game.trades[side].filter((t) => t.buy && t.t < game.startMs);
    const name = (s: typeof game.winner): string | null => (s === "away" ? game.awayName : s === "home" ? game.homeName : null);
    return {
      label: `${game.awayName} at ${game.homeName}`,
      team: name(side) as string,
      startMs: game.startMs,
      won: game.winner === side,
      winnerName: name(game.winner),
      points,
      paidCents: (before[before.length - 1]?.price ?? 0) / 100,
      loser: game.winner === "away" ? "home" : game.winner === "home" ? "away" : null,
    };
  }

  /** The game and side the reader's set-once card opens on. Kept until another game closes: finding it reads a file per game. */
  private setOpensOn(games: ReadonlyArray<{ event: string }>): { event: string; side: "away" | "home" } | null {
    const stamp = `${games.length}|${games[0]?.event ?? ""}`;
    if (this.setOpens?.stamp === stamp) return this.setOpens.on;
    type On = { event: string; side: "away" | "home" } | null;
    let any = null as On;
    let withTicket = null as On;
    let on = null as On;
    for (const g of games.slice(0, SET_OPENS_GAMES)) {
      const side = this.finishedSide(g.event, "away")?.loser;
      const lost = side ? this.finishedSide(g.event, side) : null;
      if (!side || !lost) continue;
      any ??= { event: g.event, side };
      if (!(lost.paidCents > 0)) continue;
      withTicket ??= { event: g.event, side };
      if (lost.paidCents < SET_OPENS_PAID.from || lost.paidCents > SET_OPENS_PAID.to) continue;
      on = { event: g.event, side };
      break;
    }
    on ??= withTicket ?? any ?? (games[0] ? { event: games[0].event, side: "away" as const } : null);
    this.setOpens = { stamp, on };
    return on;
  }

  /**
   * The standing rule on a finished game, for the reader's page: the side the address names, at
   * the size and price it gives. With none named it opens by a fixed rule, as the page's two
   * tickets are picked: the latest game whose losing team was bought between 25¢ and 75¢ just
   * before the start. Failing that, the latest loser with any ticket before the start.
   */
  private audienceSet(url: URL): ProspectSet | null {
    const ask = (name: string) => url.searchParams.get(name) || "";
    const report = this.tape.report();
    const games = [...report.games].sort((a, b) => b.startMs - a.startMs);
    const [event, named] = ask("sg").split("|");
    const asked = named === "away" || named === "home" ? games.find((g) => g.event === event) : undefined;
    const first = asked ? { event: asked.event, side: named as "away" | "home" } : this.setOpensOn(games);
    const row = games.find((g) => g.event === first?.event);
    const game = row && first ? this.finishedSide(row.event, first.side) : null;
    if (!row || !first || !game) return null;
    const side = first.side;
    const unit = MOST_UNITS.find((u) => u.value === ask("su"))?.unit ?? "usd";
    const [contracts, paid, most] = [ask("sn") || SET_CONTRACTS, ask("sp"), ask("sm")];
    const run = runTicket(game, { n: contracts, paid, limit: "0", back: true, hold: "0", auto: true, most, unit }, this.feeTerms, report.all);
    return { selected: `${row.event}|${side}`, league: row.league, contracts, paid, most, unit, run };
  }

  /** The lock on a side of the board now, as the address asks for it; with nothing asked, the first side listed. */
  private lockView(url: URL): { choices: LockChoice[]; quote: LockQuote | null; selected: string; contracts: string; paid: string; at: string | null } {
    const latest = this.store.getLatest();
    const nowMs = Date.now();
    const choices = latest ? lockChoices(latest.games, nowMs) : [];
    const selected = url.searchParams.get("game") || choices[0]?.value || "";
    const contracts = url.searchParams.get("n") || "20";
    const paid = url.searchParams.get("paid") || "";
    const quote = latest && selected ? lockNow(latest.games, { game: selected, contracts, paid }, this.feeTerms, nowMs, this.tape.report().all) : null;
    return { choices, quote, selected, contracts, paid, at: latest?.at ?? null };
  }

  /**
   * The position the reader's page shows a lock on: a side on the board now, or a side of a
   * finished game at a moment of it. With nothing asked for, the latest real ticket the page
   * tells the story of, so the card under the story is that ticket.
   */
  private audienceLock(url: URL): ProspectLock {
    const latest = this.store.getLatest();
    const nowMs = Date.now();
    const live = latest ? lockChoices(latest.games, nowMs) : [];
    const ask = (name: string) => url.searchParams.get(name) || "";
    let selected = ask("game");
    let contracts = ask("n");
    let paid = ask("paid");
    let at = ask("at");
    if (!selected) {
      const stories = backStories(this.tape.report().stories);
      const story = stories.find((s) => !s.won) ?? stories[0];
      if (story) {
        selected = `${PAST_PREFIX}${story.event}|${story.side}`;
        contracts ||= String(story.qty / 100);
        paid ||= String(story.price / 100);
        at ||= String(story.atMs);
      } else selected = live[0]?.value ?? "";
    }
    contracts ||= "50";
    let quote: LockQuote | null = null;
    let moments: PastMoment[] = [];
    if (selected.startsWith(PAST_PREFIX)) {
      const [event, side] = selected.slice(PAST_PREFIX.length).split("|");
      const game = this.tape.capsule(event);
      if (game && (side === "away" || side === "home")) {
        quote = lockPast(game, { side, atMs: at ? Number(at) : undefined, contracts, paid }, this.feeTerms, this.tape.report().all);
        moments = pastMoments(game, side, this.feeTerms);
      }
    } else if (latest && selected) quote = lockNow(latest.games, { game: selected, contracts, paid }, this.feeTerms, nowMs, this.tape.report().all);
    return { live, moments, quote, selected, contracts, paid };
  }
}

/**
 * The collector as SPORTS_VENUES_* configures it; shared by the standalone script and the BTC
 * curve service's mount. `defaults` is what the host passes for a setting SPORTS_VENUES_* leaves
 * unset: the data dir under its own, its own retention setting so one window covers the disk,
 * and the hours of history it has the memory to hold.
 */
export function sportsCollectorFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  defaults: { dataDir?: string; retainDays?: string; retainSetting?: string; windowHours?: number } = {},
): SportsCollector {
  const own = (env.SPORTS_VENUES_RETAIN_DAYS ?? "").trim() !== "";
  return new SportsCollector({
    dataDir: env.SPORTS_VENUES_DATA_DIR || defaults.dataDir || "/tmp/sports-venues",
    intervalSec: Number(env.SPORTS_VENUES_INTERVAL_SEC || 60),
    horizonMs: Math.max(1, Number(env.SPORTS_VENUES_HORIZON_DAYS || 3)) * 86_400_000,
    sourceDeadlineMs: Number(env.SPORTS_VENUES_SOURCE_DEADLINE_MS || 45_000),
    windowHours: Number(env.SPORTS_VENUES_WINDOW_HOURS || defaults.windowHours || 72),
    retention:
      own || defaults.retainDays === undefined
        ? parseRetention(env.SPORTS_VENUES_RETAIN_DAYS, "SPORTS_VENUES_RETAIN_DAYS")
        : parseRetention(defaults.retainDays, defaults.retainSetting ?? "the host service's retention setting"),
    budget: parseBudgetMb(env.SPORTS_VENUES_DISK_BUDGET_MB, "SPORTS_VENUES_DISK_BUDGET_MB"),
    cryptocomFee: cryptocomFeeFromEnv(env),
    play: playFromEnv(env) ?? undefined,
    audienceKeys: Object.fromEntries(AUDIENCES.map((a) => [a.id, env[a.keyEnv]])),
    hostKeys: [env.BTC_CURVE_TOKEN, env.SPORTS_VENUES_TOKEN].flatMap((k) => (k ? [k] : [])),
    standing: {
      ...partnersFromEnv(env.SPORTS_STANDING_PARTNERS),
      pollSec: Number(env.SPORTS_STANDING_POLL_SEC) > 0 ? Number(env.SPORTS_STANDING_POLL_SEC) : undefined,
      fine: !/^(0|off|false|no)$/i.test((env.SPORTS_STANDING_FINE ?? "").trim()),
      fineKeepDays: /^\d+$/.test((env.SPORTS_STANDING_FINE_KEEP_DAYS ?? "").trim()) ? Number(env.SPORTS_STANDING_FINE_KEEP_DAYS) : undefined,
      ...(/^(0|off|false|no)$/i.test((env.SPORTS_STANDING_FEED ?? "").trim()) ? { source: null } : {}),
    },
  });
}

const told = (err: unknown): string => String((err as Error)?.message ?? err).slice(0, 200);

/** What a host holds of the sports collector: the same four calls, none of which can throw into the host. */
export interface SportsMount {
  /** null when the collector could not be built (its data dir, a setting) */
  readonly collector: SportsCollector | null;
  start(): void;
  stop(): void;
  health(): Record<string, unknown>;
  handle(req: IncomingMessage, res: ServerResponse, path: string, url: URL, opts?: { links?: PageLink[]; lockPages?: boolean }): boolean;
  /** a page made for one reader, under that reader's own key; true when the address is one of theirs */
  audience(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
}

/**
 * The collector behind a boundary for a host whose own pages must not depend on it. A fault in
 * building it, starting it, serving a request or reading its health becomes `mountError` on the
 * host's /healthz and a 500 on that one sports request; the host's own routes never see it.
 */
export function mountSports(make: () => SportsCollector, log: (line: string) => void = (line) => console.error(line)): SportsMount {
  let mountError = "";
  const fault = (what: string, err: unknown): void => {
    mountError = `${what}: ${told(err)} (${new Date().toISOString()})`;
    log(`[sports-venues] ${mountError}; the host's own pages are not affected`);
  };
  let collector: SportsCollector | null = null;
  try {
    collector = make();
  } catch (err) {
    fault("the sports collector could not be set up", err);
  }
  return {
    collector,
    start() {
      try {
        collector?.start();
      } catch (err) {
        fault("the sports collector could not be started", err);
      }
    },
    stop() {
      try {
        collector?.stop();
      } catch {
        // the host is shutting down either way
      }
    },
    health() {
      try {
        return { ...(collector ? collector.health() : { warm: false }), mountError: mountError || undefined };
      } catch (err) {
        fault("the sports health could not be read", err);
        return { warm: false, mountError };
      }
    },
    audience(req, res, url) {
      try {
        return collector ? collector.audience(req, res, url) : false;
      } catch (err) {
        fault(`a reader's page failed (${url.pathname})`, err);
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        if (!res.writableEnded) res.end("This page failed on this request.");
        return true;
      }
    },
    handle(req, res, path, url, opts) {
      try {
        if (collector) return collector.handle(req, res, path, url, opts);
        res.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ ok: false, error: `The sports page is not running. ${mountError}` }));
        return true;
      } catch (err) {
        fault(`a sports request failed (${path})`, err);
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: "The sports page failed on this request. The other pages of this service are not affected." }));
        return true;
      }
    },
  };
}
