/**
 * THE BOOKS' LINES of games still to start: what each sportsbook charges for $1 paid on each
 * club, read once, for the price sheet (playPrice.ts) to set the venues' prices against.
 *
 * Two places they are read from:
 *
 *   OpticOdds   the sharp books (Pinnacle, Circa Sports, BookMaker) and two retail ones, when a
 *               key is set: the games by GET /fixtures/active and the prices as they stand by
 *               GET /fixtures/odds, as opticOdds.ts reads them for the play record. The key
 *               goes in the header X-Api-Key and never in an address.
 *   ESPN        the one book its public scoreboard carries beside each game (DraftKings as
 *               read on 11 Dec 2026), with no key: `odds[0].moneyline.{away,home}.close.odds`,
 *               which before a game is the line as it stands, with the opening line beside it.
 *               A retail book: softer than the sharp ones, and its margin is about twice theirs.
 *
 * A line is kept as opticOdds.ts keeps a price: what $1 paid on the club costs at the book,
 * hundredths of a cent, the book's margin in it. Taking the margin out is the sheet's work.
 *
 * A SPORTSBOOK IS NOT A VENUE. These lines go to a sheet a person reads before the games. They
 * are in no signal, gap or fair price of the live engine. READ-ONLY: nothing here places a bet.
 */

import { LEAGUE_TEMPLATES, type LeagueTemplate } from "../eventCollar/crossVenue/resolutionWhitelist";
import { clubNamed } from "../eventCollar/crossVenue/venueBooks";
import { fetchJsonOnce } from "../eventCollar/kalshiPublic";
import { OPTIC_BOOKS, OPTIC_FIXTURES_A_READ, OPTIC_LEAGUE, OPTIC_START_WITHIN_MS, OPTIC_URL, opticFixtureFor, opticFixturesOf, opticOddOf, opticPriceOf, opticSideOf, type OpticFixture } from "./opticOdds";
import { playBookId } from "./playRecord";
import type { Game, Side } from "./types";

export interface BookLine {
  /** the book's id as the record keeps it: "pinnacle", "draftkings" */
  book: string;
  /** what $1 paid on each club costs there, its margin in both; hundredths of a cent */
  away: number;
  home: number;
  from: "opticodds" | "espn";
}

export interface LinesRead {
  /** by the game's key: each book's line of it */
  lines: Map<string, BookLine[]>;
  /** what could not be read, in words that never carry a key */
  problems: string[];
}

export const LINES_ESPN_HOST = "https://site.api.espn.com";
const ESPN_PATH: Record<string, string> = { nfl: "football/nfl", nba: "basketball/nba", nhl: "hockey/nhl", mlb: "baseball/mlb" };
const PAGES_MOST = 10;

const templateOf = (league: string): LeagueTemplate | null => LEAGUE_TEMPLATES.find((t) => t.league === league) ?? null;
const str = (x: unknown): string => (typeof x === "string" ? x : "");

/** One game of the scoreboard with the line beside it. */
export interface EspnLine {
  startMs: number;
  names: Record<Side, string>;
  line: BookLine;
}

/** The games of one scoreboard answer that carry a line of both clubs. Anything else is passed over. */
export function espnLinesOf(body: unknown): EspnLine[] {
  const events = (body as { events?: unknown } | null)?.events;
  const out: EspnLine[] = [];
  for (const e of Array.isArray(events) ? events : []) {
    const ev = (e ?? {}) as { date?: unknown; competitions?: unknown };
    const comp = ((Array.isArray(ev.competitions) ? ev.competitions[0] : null) ?? {}) as { competitors?: unknown; odds?: unknown };
    const clubs = (Array.isArray(comp.competitors) ? comp.competitors : []) as Array<{ homeAway?: unknown; team?: { displayName?: unknown } }>;
    const away = str(clubs.find((c) => c?.homeAway === "away")?.team?.displayName);
    const home = str(clubs.find((c) => c?.homeAway === "home")?.team?.displayName);
    const startMs = Date.parse(str(ev.date));
    const odds = ((Array.isArray(comp.odds) ? comp.odds[0] : null) ?? {}) as { provider?: { name?: unknown }; moneyline?: Partial<Record<Side, { close?: { odds?: unknown } }>> };
    const book = playBookId(str(odds.provider?.name));
    const price = (side: Side): number => opticPriceOf(odds.moneyline?.[side]?.close?.odds);
    if (clubs.length !== 2 || !away || !home || !Number.isFinite(startMs) || !book || !price("away") || !price("home")) continue;
    out.push({ startMs, names: { away, home }, line: { book, away: price("away"), home: price("home"), from: "espn" } });
  }
  return out;
}

/** The lines ESPN's scoreboard carries of these games: one read for each league and each Eastern date the games are filed under. Never throws. */
export async function readEspnLines(games: readonly Game[], fetchImpl: typeof fetch = fetch, host = LINES_ESPN_HOST): Promise<LinesRead> {
  const out: LinesRead = { lines: new Map(), problems: [] };
  const days = new Map<string, Game[]>();
  for (const g of games) {
    const day = g.key.split(":")[3] ?? "";
    if (!ESPN_PATH[g.league] || !templateOf(g.league) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const id = `${g.league}|${day}`;
    days.set(id, [...(days.get(id) ?? []), g]);
  }
  await Promise.all(
    [...days].map(async ([id, list]) => {
      const [league, day] = id.split("|");
      try {
        const rows = espnLinesOf(await fetchJsonOnce(`${host.replace(/\/+$/, "")}/apis/site/v2/sports/${ESPN_PATH[league]}/scoreboard?dates=${day.replace(/-/g, "")}&limit=100`, fetchImpl, 15_000));
        const template = templateOf(league) as LeagueTemplate;
        for (const g of list) {
          const startMs = Date.parse(g.startsAt);
          const hits = rows.filter((r) => clubNamed(template, g.awayName, r.names.away) && clubNamed(template, g.homeName, r.names.home) && Math.abs(r.startMs - startMs) < 86_400_000);
          if (hits.length === 1) out.lines.set(g.key, [hits[0].line]);
        }
      } catch (err) {
        out.problems.push(`ESPN's scoreboard of ${league} on ${day}: ${String((err as Error)?.message ?? err).slice(0, 140)}`);
      }
    }),
  );
  return out;
}

export interface OpticLinesOptions {
  key: string;
  /** the books asked for, by the feed's name; at most five are taken in one read */
  books?: readonly string[];
  base?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The books' lines of these games as OpticOdds holds them now: the games matched by both clubs and the start, then their prices five games a read. Never throws. */
export async function readOpticLines(games: readonly Game[], opts: OpticLinesOptions): Promise<LinesRead> {
  const out: LinesRead = { lines: new Map(), problems: [] };
  const base = (opts.base ?? OPTIC_URL).replace(/\/+$/, "");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const books = [...(opts.books ?? OPTIC_BOOKS)];
  const words = (x: unknown): string => String((x as Error)?.message ?? x).replace(/\s+/g, " ").split(opts.key).join("[key]").slice(0, 140);
  const get = async (path: string, q: URLSearchParams): Promise<unknown> => {
    const res = await fetchImpl(`${base}${path}?${q.toString()}`, { headers: { "x-api-key": opts.key, accept: "application/json" }, signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`${path} answered ${res.status}${text ? `: ${text.slice(0, 100)}` : ""}`);
    return JSON.parse(text) as unknown;
  };
  const day = (ms: number): string => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
  for (const league of new Set(games.map((g) => g.league))) {
    const template = templateOf(league);
    const list = games.filter((g) => g.league === league && Number.isFinite(Date.parse(g.startsAt)));
    if (!template || !OPTIC_LEAGUE[league] || !list.length) continue;
    try {
      const rows: OpticFixture[] = [];
      const starts = list.map((g) => Date.parse(g.startsAt));
      for (let page = 1; page <= PAGES_MOST; page += 1) {
        const q = new URLSearchParams({ league: OPTIC_LEAGUE[league].league, page: String(page), start_date_after: day(Math.min(...starts) - OPTIC_START_WITHIN_MS), start_date_before: day(Math.max(...starts) + OPTIC_START_WITHIN_MS) });
        const body = await get("/fixtures/active", q);
        rows.push(...opticFixturesOf(body));
        if ((body as { has_more?: unknown } | null)?.has_more !== true) break;
      }
      const matched = list.map((g) => ({ g, fixture: opticFixtureFor(g, rows, template) })).filter((m): m is { g: Game; fixture: OpticFixture } => m.fixture !== null);
      for (let i = 0; i < matched.length; i += OPTIC_FIXTURES_A_READ) {
        const batch = matched.slice(i, i + OPTIC_FIXTURES_A_READ);
        const q = new URLSearchParams();
        for (const m of batch) q.append("fixture_id", m.fixture.id);
        for (const b of books) q.append("sportsbook", b);
        q.append("market", "Moneyline");
        q.append("is_main", "true");
        q.append("odds_format", "AMERICAN");
        const body = await get("/fixtures/odds", q);
        for (const f of ((body as { data?: unknown } | null)?.data as unknown[] | undefined) ?? []) {
          const id = str((f as { id?: unknown } | null)?.id);
          const m = batch.find((x) => x.fixture.id === id);
          const odds = (f as { odds?: unknown } | null)?.odds;
          if (!m || !Array.isArray(odds)) continue;
          const byBook = new Map<string, Partial<Record<Side, number>>>();
          for (const raw of odds) {
            const o = opticOddOf(raw, id);
            const side = o && o.price > 0 ? opticSideOf(m.g, m.fixture, template, o) : null;
            if (o && side) byBook.set(o.book, { ...byBook.get(o.book), [side]: o.price });
          }
          const lines: BookLine[] = [];
          for (const [book, p] of byBook) if (p.away && p.home) lines.push({ book, away: p.away, home: p.home, from: "opticodds" });
          if (lines.length) out.lines.set(m.g.key, lines);
        }
      }
    } catch (err) {
      out.problems.push(`OpticOdds, the lines of ${league}: ${words(err)}`);
    }
  }
  return out;
}

/** Two readings as one: for each game the first's lines, then the second's of any book the first does not hold. */
export function mergeLines(first: LinesRead, second: LinesRead): LinesRead {
  const lines = new Map<string, BookLine[]>();
  for (const key of new Set([...first.lines.keys(), ...second.lines.keys()])) {
    const a = first.lines.get(key) ?? [];
    lines.set(key, [...a, ...(second.lines.get(key) ?? []).filter((l) => !a.some((x) => x.book === l.book))]);
  }
  return { lines, problems: [...first.problems, ...second.problems] };
}
