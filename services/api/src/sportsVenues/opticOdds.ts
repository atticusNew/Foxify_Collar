/**
 * THE REFERENCE FEED, for the play record: what the sportsbooks price each watched game's winner
 * at, as it changes, from OpticOdds. Kept beside the venues' books so that the replay can ask
 * the one question it is here for: does a sharp book move before Kalshi and Polymarket US do,
 * and by how long.
 *
 * A SPORTSBOOK IS NOT A VENUE HERE. Nothing read from this feed is in a signal, a gap or a fair
 * price, and the live engine never sees it (playRecorder.ts hands it to the record alone). It
 * becomes more than a reference only when the record has shown that it leads.
 *
 * The wire, as OpticOdds' documents give it (developer.opticodds.com):
 *   the key         the header X-Api-Key. Their examples put it in the address (?key=); it is
 *                   never put there here, so that no logged address can carry it.
 *   the games       GET /fixtures/active?league=NBA: each game with its id, its two clubs and
 *                   its start. A watched game is matched by both clubs and the start.
 *   the stream      GET /stream/odds/{sport}?league=..&sportsbook=..&market=Moneyline
 *                   &is_main=true&odds_format=AMERICAN, Server-Sent Events: `connected`, a
 *                   `ping` every 5 seconds, `odds` (a price posted or changed), `locked-odds`
 *                   (a price taken off the board), `fixture-status`. At most 5 books a
 *                   connection; one connection a league.
 *   the check       GET /fixtures/odds?fixture_id=..&sportsbook=..&market=Moneyline&is_main=true,
 *                   at most 5 games a read: the prices as they stand.
 *
 * What is promised. A price is kept from here only while the league's stream is open and has
 * been heard from inside `silenceMs`. When it closes, breaks or goes silent a hole is said for
 * each of its games and it is opened again after a wait that grows from a second to a minute.
 * A key the feed refuses (401 or 403) is tried again every five minutes, in words that never
 * carry the key.
 *
 * What is not promised by the stream alone. It sends only the changes from the moment it opens
 * and no price as it stands (seen on the feed, 11 Dec 2026: a book that does not move before a
 * game says nothing for tens of minutes), and whether a change can go missing the documents do
 * not say. So the prices as they stand are read when a stream opens, when a game is first
 * matched, and every `checkMs` after: a price there that is later than the one held is written,
 * and counted (`laterAtTheCheck`) when the stream had been up long enough to have sent it.
 *
 * A book off its board when the stream is opened again. The feed closes each stream every 20
 * minutes or so. At that hole the prices held are let go, and the read that follows lists only
 * the books that have a price: a book that took the bet off its board during the hole, or had
 * it off before, would be in no row until its next price, and the record could not tell it
 * from a book whose price is not known. So the first read asked after a stream has come back
 * also writes a row, off the board (0) and marked as read, for each club's price at a book
 * that this run has written a row of for that game and that the read does not list. A book
 * that has had no row for the game is not one of them: a book the feed never priced the game
 * at is not made to look as if it had taken it off. And it is done only of an answer that
 * holds the game and lists some price, as with any price taken as gone: an answer that lists
 * nothing may be one this cannot read, and the next read is then the one that says it.
 * (`offAtAReopening` counts them. What a run before this one wrote is not known to this one:
 * after a restart of the service a book is seen from its first row of the new run.)
 *
 * What else the feed itself showed that day, which the code leans on:
 *   - A price's `timestamp` is OpticOdds' stamp of when IT took the price in, not the book's
 *     clock, the same number on the stream and on the check. It moves only when the price or the
 *     lock does, so an old stamp is not a stale price. It reached us 0.04 to 0.3 s after its
 *     stamp for Pinnacle in play. How late OpticOdds is on the book is not in the data: the
 *     spacing of updates suggests it reads Pinnacle about every second in play, DraftKings about
 *     every 5 seconds and FanDuel about every 10. A book's "move" is no finer than that.
 *   - `locked-odds` carries the old price with the time of the lock; the price coming back is an
 *     ordinary `odds`. On the check a locked book is left out of the list, with no flag.
 *   - A book's name the feed does not know is dropped without an error, on the stream and on
 *     the check alike (`noPriceYetFrom` in the health is the only sign).
 *   - The stream of a league carries its games of the coming days too; those not watched are
 *     counted (`notAGameRead`) and left.
 *   - A wrong key is 401 on the check and 403 on the stream.
 *
 * A price is kept as what $1 paid on the club costs at the book: 100 / (odds + 100) for odds
 * above zero, odds / (odds - 100) below. The book's margin is in it; the two clubs add to more
 * than $1. The replay takes the margin out, not this file.
 *
 * READ-ONLY. This reads prices. It places no bet anywhere and holds no code that could.
 */

import { LEAGUE_TEMPLATES, type LeagueTemplate } from "../eventCollar/crossVenue/resolutionWhitelist";
import { clubNamed } from "../eventCollar/crossVenue/venueBooks";
import { playBookId, type PlayRefPrice } from "./playRecord";
import type { Game, Side } from "./types";

export const OPTIC_URL = "https://api.opticodds.com/api/v3";
/** the feed's sport and league for each league read here */
export const OPTIC_LEAGUE: Record<string, { sport: string; league: string }> = {
  nba: { sport: "basketball", league: "NBA" },
  nfl: { sport: "football", league: "NFL" },
  nhl: { sport: "hockey", league: "NHL" },
  mlb: { sport: "baseball", league: "MLB" },
};
/** the feed takes at most this many books in one connection, and this many games in one read of the prices */
export const OPTIC_BOOKS_MOST = 5;
export const OPTIC_FIXTURES_A_READ = 5;
/** the books followed unless SPORTS_PLAY_OPTIC_BOOKS names others: the sharp ones first */
export const OPTIC_BOOKS: readonly string[] = ["Pinnacle", "Circa Sports", "BookMaker", "DraftKings", "FanDuel"];
/** the feed pings every 5 seconds: open and not heard from for this long is dead */
export const OPTIC_SILENCE_MS = 20_000;
export const OPTIC_BACKOFF_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
export const OPTIC_REFUSED_MS = 5 * 60_000;
/** the prices as they stand are read this often beside the stream */
export const OPTIC_CHECK_MS = 60_000;
/** a watched game the feed did not list is looked for again this often */
export const OPTIC_FIXTURES_MS = 2 * 60_000;
/** a game is the feed's game when both clubs are named and the two starts are this close */
export const OPTIC_START_WITHIN_MS = 12 * 3_600_000;
/** a price the check does not list is taken as off the board only when the stream gave it this long before the check asked */
export const OPTIC_ABSENT_AFTER_MS = 10_000;
const HANDSHAKE_MS = 15_000;
const PAGES_MOST = 10;

const templateOf = (league: string): LeagueTemplate | null => LEAGUE_TEMPLATES.find((t) => t.league === league) ?? null;
const str = (x: unknown): string => (typeof x === "string" ? x : "");

/** What the reference feed hands on: to the play record, and nowhere else. */
export interface RefSink {
  game(key: string, f: { ms: number; id: string; away: string; home: string; startMs: number }): void;
  price(key: string, book: string, side: Side, p: PlayRefPrice): void;
  heard(key: string, ms: number): void;
  hole(key: string, ms: number, why: string): void;
}

export interface OpticSettings {
  /** the key; null when there is none, or the feed is switched off */
  key: string | null;
  books: string[];
  /** why there is no feed though a key was set, or what was left out of the settings; never any of the key */
  problem: string | null;
}

/**
 * The feed's settings from the environment.
 *   OPTIC_ODDS_KEY           the key (OPTICODDS_API_KEY and OPTIC_ODDS_API_KEY are read when it is not set)
 *   SPORTS_PLAY_OPTIC        0, off, false or no leaves the key alone
 *   SPORTS_PLAY_OPTIC_BOOKS  the books followed, by the feed's name or id, commas between; at most 5
 */
export function opticFromEnv(env: NodeJS.ProcessEnv = process.env): OpticSettings {
  const key = (env.OPTIC_ODDS_KEY ?? env.OPTICODDS_API_KEY ?? env.OPTIC_ODDS_API_KEY ?? "").trim();
  const named = (env.SPORTS_PLAY_OPTIC_BOOKS ?? "").split(",").map((b) => b.trim()).filter((b) => playBookId(b));
  const all = named.length ? named.filter((b, i) => named.findIndex((x) => playBookId(x) === playBookId(b)) === i) : [...OPTIC_BOOKS];
  const books = all.slice(0, OPTIC_BOOKS_MOST);
  if (!key) return { key: null, books, problem: null };
  if (/^(0|off|false|no)$/i.test((env.SPORTS_PLAY_OPTIC ?? "").trim())) return { key: null, books, problem: "switched off (SPORTS_PLAY_OPTIC)" };
  return { key, books, problem: all.length > books.length ? `only the first ${OPTIC_BOOKS_MOST} books of SPORTS_PLAY_OPTIC_BOOKS are followed: the feed takes no more in one connection` : null };
}

/**
 * American odds as what $1 paid costs, hundredths of a cent: +150 is 4000 (40 cents), -150 is
 * 6000. 0 for anything that is not American odds (they are never between -100 and 100).
 */
export function opticPriceOf(odds: unknown): number {
  const a = typeof odds === "number" ? odds : typeof odds === "string" && odds.trim() ? Number(odds) : NaN;
  if (!Number.isFinite(a) || Math.abs(a) < 100) return 0;
  const units = Math.round((a > 0 ? 100 / (a + 100) : -a / (100 - a)) * 10_000);
  return units > 0 && units < 10_000 ? units : 0;
}

/** One game as the feed lists it. */
export interface OpticFixture {
  id: string;
  startMs: number;
  /** the two clubs in the feed's words, and its ids of them */
  away: string;
  home: string;
  awayIds: string[];
  homeIds: string[];
  status: string;
}

/** The games of one answer of /fixtures/active. Anything that is not a game of two named clubs with an id and a start is passed over. */
export function opticFixturesOf(body: unknown): OpticFixture[] {
  const rows = (body as { data?: unknown } | null)?.data;
  const out: OpticFixture[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const f = (r ?? {}) as Record<string, unknown>;
    const ids = (list: unknown): string[] => (Array.isArray(list) ? list.map((c) => str((c as { id?: unknown } | null)?.id)).filter(Boolean) : []);
    const name = (display: unknown, list: unknown): string => str(display) || (Array.isArray(list) ? str((list[0] as { name?: unknown } | null)?.name) : "");
    const startMs = Date.parse(str(f.start_date));
    const away = name(f.away_team_display, f.away_competitors);
    const home = name(f.home_team_display, f.home_competitors);
    if (!str(f.id) || !Number.isFinite(startMs) || !away || !home) continue;
    out.push({ id: str(f.id), startMs, away, home, awayIds: ids(f.away_competitors), homeIds: ids(f.home_competitors), status: str(f.status) });
  }
  return out;
}

/** The feed's game for a watched game: both clubs named the same way round, and the starts close. Null with none or more than one. */
export function opticFixtureFor(g: Game, rows: OpticFixture[], template: LeagueTemplate): OpticFixture | null {
  const startMs = Date.parse(g.startsAt);
  const hits = rows.filter((r) => clubNamed(template, g.awayName, r.away) && clubNamed(template, g.homeName, r.home) && Math.abs(r.startMs - startMs) < OPTIC_START_WITHIN_MS);
  return hits.length === 1 ? hits[0] : null;
}

/** One price as the feed sends it, in the stream or in a read. */
export interface OpticOdd {
  fixture: string;
  /** the book's id as the record keeps it */
  book: string;
  teamId: string;
  name: string;
  /** hundredths of a cent; 0 when the price is not one */
  price: number;
  /** the feed's own stamp of the price, ms; 0 with none */
  bookMs: number;
}

/** A price of a game's winner at its main line; null for any other bet, or one that names no book or game. `fixture` is the game it was listed under, for a read that does not repeat it on each price. */
export function opticOddOf(raw: unknown, fixture = ""): OpticOdd | null {
  const o = (raw ?? {}) as Record<string, unknown>;
  const market = (str(o.market_id) || str(o.market)).trim().toLowerCase();
  if (market !== "moneyline" || o.is_main === false) return null;
  const book = playBookId(str(o.sportsbook));
  const id = str(o.fixture_id) || fixture;
  if (!book || !id) return null;
  const stamp = Number(o.timestamp);
  return { fixture: id, book, teamId: str(o.team_id), name: str(o.name) || str(o.selection), price: opticPriceOf(o.price), bookMs: Number.isFinite(stamp) && stamp > 0 ? Math.round(stamp * 1000) : 0 };
}

/** One event of a Server-Sent Events stream. */
export interface SseEvent {
  event: string;
  id: string;
  data: string;
}

/** Server-Sent Events as they arrive in pieces: an event is whole at its blank line. */
export class SseParser {
  private rest = "";
  private event = "";
  private id = "";
  private data: string[] = [];

  push(text: string): SseEvent[] {
    const out: SseEvent[] = [];
    this.rest += text;
    for (;;) {
      const at = this.rest.search(/\r\n|\n|\r/);
      // a lone \r at the very end may be the first half of \r\n: it waits for what follows
      if (at < 0 || (this.rest[at] === "\r" && at === this.rest.length - 1)) break;
      const line = this.rest.slice(0, at);
      this.rest = this.rest.slice(at + (this.rest[at] === "\r" && this.rest[at + 1] === "\n" ? 2 : 1));
      if (line === "") {
        if (this.event || this.data.length) out.push({ event: this.event || "message", id: this.id, data: this.data.join("\n") });
        this.event = "";
        this.id = "";
        this.data = [];
        continue;
      }
      if (line[0] === ":") continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") this.event = value;
      else if (field === "data") this.data.push(value);
      else if (field === "id") this.id = value;
    }
    return out;
  }
}

interface StreamOptions {
  base: string;
  sport: string;
  league: string;
  books: string[];
  key: string;
  fetchImpl: typeof fetch;
  now: () => number;
  log: (line: string) => void;
  backoffMs: readonly number[];
  silenceMs: number;
  refusedMs: number;
  onEvent: (e: SseEvent, atMs: number) => void;
  onUp: () => void;
  onDown: (why: string, atMs: number) => void;
}

/** One league's stream of prices: opened, kept open, and opened again when it drops. */
class OpticStream {
  private generation = 0;
  private stopped = true;
  private open = false;
  private attempt = 0;
  private ctl: AbortController | null = null;
  private retry: NodeJS.Timeout | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private heardMs = 0;
  private openedMs: number | null = null;
  private refused: string | null = null;
  private connects = 0;
  private drops = 0;
  lastError = "";

  constructor(private readonly o: StreamOptions) {}

  /** Open, and heard from lately: what it has sent is how the books stand. */
  get live(): boolean {
    return this.open && this.o.now() - this.heardMs <= this.o.silenceMs;
  }

  /** How long it has been open, ms; 0 when it is not. */
  upForMs(): number {
    return this.open && this.openedMs !== null ? this.o.now() - this.openedMs : 0;
  }

  /** When it was opened, ms; null while it is not open. */
  openedAt(): number | null {
    return this.open ? this.openedMs : null;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.close("stopped");
  }

  status(): Record<string, unknown> {
    return {
      state: this.refused ? "refused" : this.live ? "live" : this.open ? "silent" : this.stopped ? "idle: no game to watch" : "connecting",
      ...(this.openedMs !== null ? { openSince: new Date(this.openedMs).toISOString() } : {}),
      lastHeardAt: this.heardMs ? new Date(this.heardMs).toISOString() : null,
      connects: this.connects,
      drops: this.drops,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  /** the key is never in what is said: should the feed ever send it back in an answer, it is taken out */
  private words(x: unknown): string {
    const text = String((x as Error)?.message ?? x).replace(/\s+/g, " ");
    return (this.o.key ? text.split(this.o.key).join("[key]") : text).slice(0, 140);
  }

  private close(why: string): void {
    this.generation += 1;
    if (this.retry) clearTimeout(this.retry);
    if (this.watchdog) clearInterval(this.watchdog);
    this.retry = null;
    this.watchdog = null;
    const ctl = this.ctl;
    this.ctl = null;
    const was = this.open;
    this.open = false;
    this.openedMs = null;
    try {
      ctl?.abort();
    } catch {
      // already gone
    }
    if (was) {
      this.drops += 1;
      this.o.onDown(why, this.o.now());
    }
  }

  private again(why: string, waitMs?: number): void {
    const was = this.open;
    this.lastError = why;
    this.close(why);
    if (this.stopped) return;
    const wait = waitMs ?? this.o.backoffMs[Math.min(this.attempt, this.o.backoffMs.length - 1)];
    this.attempt += 1;
    if (was || this.attempt === 1) this.o.log(`[sports-venues] play record, the reference feed's ${this.o.league} stream: ${why}; again in ${Math.round(wait / 1000)}s`);
    this.retry = setTimeout(() => {
      this.retry = null;
      if (!this.stopped) void this.connect();
    }, wait);
    this.retry.unref?.();
  }

  private async connect(): Promise<void> {
    this.generation += 1;
    const mine = this.generation;
    this.connects += 1;
    const q = new URLSearchParams();
    q.append("league", this.o.league);
    for (const b of this.o.books) q.append("sportsbook", b);
    q.append("market", "Moneyline");
    q.append("is_main", "true");
    q.append("odds_format", "AMERICAN");
    q.append("include_fixture_updates", "true");
    const ctl = new AbortController();
    this.ctl = ctl;
    const slow = setTimeout(() => ctl.abort(), HANDSHAKE_MS);
    slow.unref?.();
    let res: Response;
    try {
      // the key goes in a header and never in the address
      res = await this.o.fetchImpl(`${this.o.base}/stream/odds/${this.o.sport}?${q.toString()}`, { headers: { "x-api-key": this.o.key, accept: "text/event-stream", "cache-control": "no-cache" }, signal: ctl.signal });
    } catch (err) {
      clearTimeout(slow);
      if (mine === this.generation) this.again(`the connection failed (${this.words(err)})`);
      return;
    }
    clearTimeout(slow);
    if (mine !== this.generation) {
      ctl.abort();
      return;
    }
    const kind = res.headers.get("content-type") ?? "";
    if (!res.ok || !res.body || !/event-stream/i.test(kind)) {
      const said = this.words(await res.text().catch(() => ""));
      if (mine !== this.generation) return;
      if (res.status === 401 || res.status === 403) {
        this.refused = `the feed refused the key (${res.status}${said ? `: ${said}` : ""})`;
        this.again(this.refused, this.o.refusedMs);
      } else this.again(`the feed answered ${res.status}${res.ok ? ` with ${kind || "no content type"}, not a stream` : ""}${said ? `: ${said}` : ""}`);
      return;
    }
    this.open = true;
    this.openedMs = this.o.now();
    this.heardMs = this.openedMs;
    this.attempt = 0;
    this.refused = null;
    this.lastError = "";
    this.o.log(`[sports-venues] play record, the reference feed's ${this.o.league} stream: open, ${this.o.books.length} book${this.o.books.length === 1 ? "" : "s"} asked for`);
    this.watchdog = setInterval(
      () => {
        if (mine !== this.generation) return;
        const silent = this.o.now() - this.heardMs;
        if (silent > this.o.silenceMs) this.again(`nothing heard for ${Math.round(silent / 1000)}s`);
      },
      Math.max(50, Math.min(1_000, Math.floor(this.o.silenceMs / 4))),
    );
    this.watchdog.unref?.();
    this.o.onUp();
    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (mine !== this.generation) return;
        if (done) break;
        this.heardMs = this.o.now();
        for (const e of parser.push(decoder.decode(value, { stream: true }))) this.o.onEvent(e, this.heardMs);
      }
    } catch (err) {
      if (mine === this.generation) this.again(`the stream broke (${this.words(err)})`);
      return;
    }
    if (mine === this.generation) this.again("the feed closed the stream");
  }
}

export interface OpticOddsOptions {
  key: string;
  books?: string[];
  to: RefSink;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  /** test seams */
  base?: string;
  checkMs?: number;
  fixturesMs?: number;
  silenceMs?: number;
  backoffMs?: readonly number[];
  refusedMs?: number;
  tickMs?: number;
}

interface Matched {
  g: Game;
  league: string;
  fixture: OpticFixture;
  template: LeagueTemplate;
}

/** The sportsbooks' prices of the games being played, for the play record. */
export class OpticOddsPlay {
  readonly what = "reference" as const;
  readonly streaming = true;
  private readonly key: string;
  private readonly books: string[];
  private readonly bookIds: Set<string>;
  private readonly base: string;
  private readonly to: RefSink;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly checkMs: number;
  private readonly fixturesMs: number;
  private games: Game[] = [];
  private readonly matched = new Map<string, Matched>();
  private readonly keyOfFixture = new Map<string, string>();
  private readonly held = new Map<string, { price: number; bookMs: number; atMs: number }>();
  /**
   * By game, each club's price at a book ("pinnacle|away") that a row has been written of in
   * this run. Kept across a hole, unlike `held`: one that is seen and not held was let go at a
   * hole and has had no row since.
   */
  private readonly seen = new Map<string, Set<string>>();
  private readonly streams = new Map<string, OpticStream>();
  /** the books a price has come from. The feed drops a book it does not know without a word, so silence is the only sign of a misspelt one */
  private readonly booksHeard = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private looking = false;
  private checking = false;
  private lookedMs = 0;
  private checkedMs = 0;
  private checkDue = false;
  private readonly counts = { prices: 0, offTheBoard: 0, offAtAReopening: 0, laterAtTheCheck: 0, olderThanHeld: 0, notAGameRead: 0, notABookAsked: 0, clubNotKnown: 0, otherEvents: 0, checks: 0, checksFailed: 0, looks: 0, looksFailed: 0 };
  private lastOther = "";
  private lastError = "";

  constructor(private readonly opts: OpticOddsOptions) {
    this.key = opts.key;
    this.books = (opts.books?.length ? opts.books : [...OPTIC_BOOKS]).slice(0, OPTIC_BOOKS_MOST);
    this.bookIds = new Set(this.books.map((b) => playBookId(b) ?? ""));
    this.base = (opts.base ?? OPTIC_URL).replace(/\/+$/, "");
    this.to = opts.to;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((line) => console.log(line));
    this.checkMs = Math.max(1_000, opts.checkMs ?? OPTIC_CHECK_MS);
    this.fixturesMs = Math.max(1_000, opts.fixturesMs ?? OPTIC_FIXTURES_MS);
  }

  private words(x: unknown): string {
    const text = String((x as Error)?.message ?? x).replace(/\s+/g, " ");
    return (this.key ? text.split(this.key).join("[key]") : text).slice(0, 140);
  }

  private async get(path: string, q: URLSearchParams): Promise<unknown> {
    const ctl = new AbortController();
    const slow = setTimeout(() => ctl.abort(), HANDSHAKE_MS);
    slow.unref?.();
    try {
      const res = await this.fetchImpl(`${this.base}${path}?${q.toString()}`, { headers: { "x-api-key": this.key, accept: "application/json" }, signal: ctl.signal });
      const text = await res.text();
      if (!res.ok) throw new Error(`${path} answered ${res.status}${text ? `: ${text.slice(0, 100)}` : ""}`);
      return JSON.parse(text) as unknown;
    } finally {
      clearTimeout(slow);
    }
  }

  /** The games to follow from now on: those being played, in a league the feed is read for. */
  watch(games: Game[]): void {
    this.games = games.filter((g) => OPTIC_LEAGUE[g.league] && templateOf(g.league));
    const keys = new Set(this.games.map((g) => g.key));
    for (const key of [...this.matched.keys()]) if (!keys.has(key)) this.drop(key);
    for (const g of this.games) {
      const m = this.matched.get(g.key);
      if (m) m.g = g;
    }
    this.streamsFor();
    if (this.running && this.games.some((g) => !this.matched.has(g.key)) && this.now() - this.lookedMs >= Math.min(this.fixturesMs, 15_000)) void this.look();
  }

  private drop(key: string): void {
    const m = this.matched.get(key);
    if (!m) return;
    this.matched.delete(key);
    this.keyOfFixture.delete(m.fixture.id);
    this.seen.delete(key);
    for (const id of [...this.held.keys()]) if (id.startsWith(`${key}|`)) this.held.delete(id);
  }

  /** A stream for each league with a game the feed lists, and none for a league without. */
  private streamsFor(): void {
    const wanted = new Set([...this.matched.values()].map((m) => m.league));
    for (const [league, s] of this.streams) if (!wanted.has(league)) s.stop();
    if (!this.running) return;
    for (const league of wanted) {
      let s = this.streams.get(league);
      if (!s) {
        s = new OpticStream({
          base: this.base,
          sport: OPTIC_LEAGUE[league].sport,
          league: OPTIC_LEAGUE[league].league,
          books: this.books,
          key: this.key,
          fetchImpl: this.fetchImpl,
          now: this.now,
          log: this.log,
          backoffMs: this.opts.backoffMs ?? OPTIC_BACKOFF_MS,
          silenceMs: this.opts.silenceMs ?? OPTIC_SILENCE_MS,
          refusedMs: this.opts.refusedMs ?? OPTIC_REFUSED_MS,
          onEvent: (e, atMs) => this.event(league, e, atMs),
          onUp: () => {
            this.checkDue = true;
          },
          onDown: (why, atMs) => this.down(league, why, atMs),
        });
        this.streams.set(league, s);
      }
      s.start();
    }
  }

  private down(league: string, why: string, atMs: number): void {
    for (const [key, m] of this.matched) {
      if (m.league !== league) continue;
      for (const id of [...this.held.keys()]) if (id.startsWith(`${key}|`)) this.held.delete(id);
      this.to.hole(key, atMs, `the reference feed's stream: ${why}`);
    }
  }

  /** Which club of the watched game a price is of: by the feed's id of the club, else by its name. */
  private sideOf(m: Matched, o: OpticOdd): Side | null {
    if (o.teamId) {
      if (m.fixture.awayIds.includes(o.teamId)) return "away";
      if (m.fixture.homeIds.includes(o.teamId)) return "home";
    }
    const away = o.name === m.fixture.away || clubNamed(m.template, m.g.awayName, o.name);
    const home = o.name === m.fixture.home || clubNamed(m.template, m.g.homeName, o.name);
    return away === home ? null : away ? "away" : "home";
  }

  /** A price as the stream or the check gave it, kept when it is the later word on that club at that book. */
  private take(o: OpticOdd, price: number, atMs: number, from: "stream" | "check"): void {
    const key = this.keyOfFixture.get(o.fixture);
    const m = key ? this.matched.get(key) : undefined;
    if (!key || !m) {
      this.counts.notAGameRead += 1;
      return;
    }
    if (!this.bookIds.has(o.book)) {
      this.counts.notABookAsked += 1;
      return;
    }
    const side = this.sideOf(m, o);
    if (!side) {
      this.counts.clubNotKnown += 1;
      return;
    }
    const id = `${key}|${o.book}|${side}`;
    const had = this.held.get(id);
    if (from === "check") {
      // the check says how the books stand; it changes what is held only with a later stamp than the stream's
      if (had && (o.bookMs <= had.bookMs || had.price === price)) return;
      if (had && (this.streams.get(m.league)?.upForMs() ?? 0) > OPTIC_ABSENT_AFTER_MS) this.counts.laterAtTheCheck += 1;
    } else if (had && price > 0 && o.bookMs > 0 && o.bookMs < had.bookMs) {
      // an older price than the one held (the check had the later one first). A price taken off the board is
      // never passed over this way: whatever stamp it carries, the stream said it now
      this.counts.olderThanHeld += 1;
      return;
    }
    this.held.set(id, { price, bookMs: Math.max(o.bookMs, had?.bookMs ?? 0), atMs });
    this.sawOf(key).add(`${o.book}|${side}`);
    this.booksHeard.add(o.book);
    if (price > 0) this.counts.prices += 1;
    else this.counts.offTheBoard += 1;
    this.to.price(key, o.book, side, { ms: atMs, bookMs: o.bookMs, price, ...(from === "check" ? { read: true as const } : {}) });
  }

  private sawOf(key: string): Set<string> {
    let saw = this.seen.get(key);
    if (!saw) {
      saw = new Set();
      this.seen.set(key, saw);
    }
    return saw;
  }

  private event(league: string, e: SseEvent, atMs: number): void {
    // anything the stream sends, its ping too, says the stream is up for every game of the league
    for (const [key, m] of this.matched) if (m.league === league) this.to.heard(key, atMs);
    if (e.event === "ping" || e.event === "connected") return;
    if (e.event !== "odds" && e.event !== "locked-odds") {
      if (e.event !== "fixture-status") {
        this.counts.otherEvents += 1;
        this.lastOther = e.event.slice(0, 40);
      }
      return;
    }
    let rows: unknown;
    try {
      rows = (JSON.parse(e.data) as { data?: unknown } | null)?.data;
    } catch {
      this.counts.otherEvents += 1;
      this.lastOther = `${e.event} that could not be read`;
      return;
    }
    for (const raw of Array.isArray(rows) ? rows : []) {
      const o = opticOddOf(raw);
      if (o) this.take(o, e.event === "locked-odds" ? 0 : o.price, atMs, "stream");
    }
  }

  /** The watched games the feed has not been matched to yet are looked for in its list of games, a league at a time. Never throws. */
  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    this.lookedMs = this.now();
    try {
      const leagues = new Set(this.games.filter((g) => !this.matched.has(g.key)).map((g) => g.league));
      for (const league of leagues) {
        this.counts.looks += 1;
        try {
          const rows: OpticFixture[] = [];
          // a league's whole list runs to hundreds of games, a hundred a page: only those that start near ours are asked for
          const starts = this.games.filter((g) => g.league === league && !this.matched.has(g.key)).map((g) => Date.parse(g.startsAt)).filter(Number.isFinite);
          const day = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
          for (let page = 1; page <= PAGES_MOST; page += 1) {
            const q = new URLSearchParams({ league: OPTIC_LEAGUE[league].league, page: String(page) });
            if (starts.length) {
              q.set("start_date_after", day(Math.min(...starts) - OPTIC_START_WITHIN_MS));
              q.set("start_date_before", day(Math.max(...starts) + OPTIC_START_WITHIN_MS));
            }
            const body = await this.get("/fixtures/active", q);
            rows.push(...opticFixturesOf(body));
            if ((body as { has_more?: unknown } | null)?.has_more !== true) break;
          }
          const template = templateOf(league) as LeagueTemplate;
          for (const g of this.games) {
            if (g.league !== league || this.matched.has(g.key)) continue;
            const fixture = opticFixtureFor(g, rows, template);
            if (!fixture || this.keyOfFixture.has(fixture.id)) continue;
            this.matched.set(g.key, { g, league, fixture, template });
            this.keyOfFixture.set(fixture.id, g.key);
            this.to.game(g.key, { ms: this.now(), id: fixture.id, away: fixture.away, home: fixture.home, startMs: fixture.startMs });
            this.checkDue = true;
          }
        } catch (err) {
          this.counts.looksFailed += 1;
          this.lastError = `the games of ${league}: ${this.words(err)}`;
        }
      }
    } finally {
      this.looking = false;
      this.streamsFor();
    }
  }

  /** The prices as they stand, for the games whose stream is up, at most five games a read. Never throws. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    this.checkDue = false;
    this.checkedMs = this.now();
    try {
      const live = [...this.matched.entries()].filter(([, m]) => this.streams.get(m.league)?.live);
      for (let i = 0; i < live.length; i += OPTIC_FIXTURES_A_READ) {
        const batch = live.slice(i, i + OPTIC_FIXTURES_A_READ);
        const q = new URLSearchParams();
        for (const [, m] of batch) q.append("fixture_id", m.fixture.id);
        for (const b of this.books) q.append("sportsbook", b);
        q.append("market", "Moneyline");
        q.append("is_main", "true");
        q.append("odds_format", "AMERICAN");
        this.counts.checks += 1;
        const askedMs = this.now();
        try {
          const body = await this.get("/fixtures/odds", q);
          const atMs = this.now();
          const listed = new Set<string>();
          const answered = new Set<string>();
          for (const f of ((body as { data?: unknown } | null)?.data as unknown[] | undefined) ?? []) {
            const fixture = str((f as { id?: unknown } | null)?.id);
            if (fixture) answered.add(fixture);
            const odds = (f as { odds?: unknown } | null)?.odds;
            for (const raw of Array.isArray(odds) ? odds : []) {
              const o = opticOddOf(raw, fixture);
              if (!o) continue;
              const key = this.keyOfFixture.get(o.fixture);
              const m = key ? this.matched.get(key) : undefined;
              const side = m ? this.sideOf(m, o) : null;
              if (key && side) listed.add(`${key}|${o.book}|${side}`);
              // a stream that dropped while the read was out has said its hole: what the read holds is not written after it
              if (m && this.streams.get(m.league)?.live) this.take(o, o.price, atMs, "check");
            }
          }
          // a price held that the books no longer list was taken off the board, when the stream gave it well before the
          // read went out. Only on an answer that listed some price: one that lists none may be one this cannot read
          for (const [key, m] of batch) {
            if (!listed.size || !this.streams.get(m.league)?.live) continue;
            for (const [id, had] of this.held) {
              if (!id.startsWith(`${key}|`) || listed.has(id) || had.price === 0 || had.atMs > askedMs - OPTIC_ABSENT_AFTER_MS) continue;
              const [, book, side] = id.slice(key.length).split("|");
              this.held.set(id, { price: 0, bookMs: had.bookMs, atMs });
              this.counts.offTheBoard += 1;
              this.counts.laterAtTheCheck += 1;
              this.to.price(key, book, side as Side, { ms: atMs, bookMs: 0, price: 0, read: true });
            }
          }
          // After a hole nothing is held, so the rule above cannot find a book that is off its board when the stream comes
          // back. The first read asked after it came back says so itself (the header): a price this run has written a row
          // of for the game and does not hold (let go at the hole, and not given by the stream since), that the read does
          // not list, is off the board. Once written it is held, so it is said once.
          for (const [key, m] of batch) {
            const stream = this.streams.get(m.league);
            const openedMs = stream?.openedAt() ?? null;
            if (!stream?.live || openedMs === null || askedMs < openedMs) continue;
            if (!listed.size || !answered.has(m.fixture.id)) continue;
            for (const of of this.seen.get(key) ?? []) {
              const id = `${key}|${of}`;
              if (listed.has(id) || this.held.has(id)) continue;
              const [book, side] = of.split("|");
              this.held.set(id, { price: 0, bookMs: 0, atMs });
              this.counts.offTheBoard += 1;
              this.counts.offAtAReopening += 1;
              this.to.price(key, book, side as Side, { ms: atMs, bookMs: 0, price: 0, read: true });
            }
          }
        } catch (err) {
          this.counts.checksFailed += 1;
          this.lastError = `the prices as they stand: ${this.words(err)}`;
        }
      }
    } finally {
      this.checking = false;
    }
  }

  /** `sink` is the venues' sink and is not used: the reference goes to its own (`to`), never to where a venue's book goes. */
  start(_sink?: unknown): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      const now = this.now();
      if (this.games.some((g) => !this.matched.has(g.key)) && now - this.lookedMs >= this.fixturesMs) void this.look();
      if (this.matched.size && (this.checkDue || now - this.checkedMs >= this.checkMs)) void this.check();
    }, this.opts.tickMs ?? 1_000);
    this.timer.unref?.();
    this.streamsFor();
    if (this.games.some((g) => !this.matched.has(g.key))) void this.look();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const s of this.streams.values()) s.stop();
  }

  health(): Record<string, unknown> {
    const notFound = this.games.filter((g) => !this.matched.has(g.key)).map((g) => g.key);
    const noPrice = this.books.filter((b) => !this.booksHeard.has(playBookId(b) ?? ""));
    return {
      feed: "OpticOdds: the sportsbooks' prices of each game's winner, by stream. A reference only: in no signal, gap or fair price",
      books: this.books,
      ...(this.counts.checks > this.counts.checksFailed && noPrice.length ? { noPriceYetFrom: noPrice } : {}),
      games: this.games.length,
      found: this.matched.size,
      ...(notFound.length ? { notFoundInTheFeed: notFound.slice(0, 12) } : {}),
      streams: Object.fromEntries([...this.streams].map(([league, s]) => [league, s.status()])),
      pricesHeld: [...this.held.values()].filter((h) => h.price > 0).length,
      ...this.counts,
      lastCheckAt: this.checkedMs ? new Date(this.checkedMs).toISOString() : null,
      ...(this.lastOther ? { lastOtherEvent: this.lastOther } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }
}
