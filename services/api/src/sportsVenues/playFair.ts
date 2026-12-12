/**
 * THE FAIR PRICE, TESTED: the ways there are of saying what a club is worth at a moment, each
 * set against what the venues' prices did next and against how the game ended, so that the one
 * the live engine uses is chosen by the record and not by habit.
 *
 * The live engine (playLive.ts) calls a venue's offer cheap when it is under THE MIDDLE OF THE
 * OTHER VENUES' MIDDLES. That is one way. It gives every venue the same say, however wide its
 * book and however long since it moved, so when one venue leads, the middle does not move until
 * half the others have followed, and by then the offer that was cheap is gone. The ways tested:
 *
 *   median   the middle of the other venues' middles (the live engine's);
 *   mean     their average;
 *   tight    their average, each weighted by one over the width of its book: a middle inside a
 *            1 cent book says more than one inside a 6 cent book;
 *   fresh    their average, each weighted by how lately its middle changed (halved for every
 *            `FAIR_HALF_LIFE_MS` it is older than the latest): the venue that has just moved
 *            is the one with the news;
 *   keen     both of those together;
 *   weights  their average by a weight given to each venue by name (FairRules.weights), which
 *            is how a venue the record has shown to lead is given more say;
 *   each other venue's middle alone, and each sportsbook's price with its margin out (playRef.ts)
 *            alone. These are not offered to the live engine as a fair price: they are here
 *            because the same test, run on one venue at a time, is who follows whom.
 *
 * THE TEST, FIRST FORM: WHAT THE PRICE DID NEXT. Every `stepMs` of a game, for each venue an
 * order can be placed on and each way: x is the way's price less the venue's own middle, y is
 * how far the venue's middle moved over the next 1, 10 and 60 seconds. If the way knows
 * something the venue's price does not yet hold, y follows x. Two figures come of it:
 *   the share closed  the slope of y on x, worked inside each game so that a way that sits a
 *                     steady half cent from a venue all night is not credited or blamed for it:
 *                     0.30 at 10 seconds says the venue's middle covered 30% of the distance
 *                     to the way's price in ten seconds. A way that leads a venue has a high
 *                     share; the same test turned round (the venue as the way, the other as
 *                     the price that moves) has a low one;
 *   toward            over the moments the way stood a cent or more from the venue's middle:
 *                     how far the middle then moved toward it, in cents. No fee is in it: it is
 *                     the worth of the knowledge, not of a trade. The trade is the third form.
 * Moments a second apart are not separate pieces of evidence, so every give or take here is
 * worked game by game (a game is one piece) and means little under a few tens of games.
 * Only the away club's price is used: the home club's is the same news the other way up.
 *
 * SECOND FORM: HOW THE GAME ENDED. For each way, the square of its price less the result (1 if
 * the club won), averaged over the game's moments in play, beside the venue's own middle's at
 * the same moments. Lower is better. One game is one coin: this needs hundreds of games, and
 * the season's bars (playHistory.ts) say the same of Kalshi's price alone with a thousand.
 *
 * THIRD FORM: THE TRADE. The replay's own signal rule (playReplay.ts) run with each way as the
 * fair price, on the venues an order can be placed on: an offer `signalCents` or more under the
 * way's price after the fee, followed at each delay exactly as the replay follows its own, and
 * marked against the middle of every venue and against that venue's own bid less its fee. For
 * a sportsbook's price a third kind is kept apart, "level": the venue's offer did not come
 * down and the book's price did not go up inside the lookback. That is two prices that differ,
 * not one that is behind.
 *
 * WHAT THIS CANNOT SAY. A way that wins here predicts the venue's middle; whether an order can
 * be filled at the offer before it goes is the third form, and that is paper (no queue, the
 * size at the best price as read). A polled venue's price is late by up to its read gap, so a
 * polled venue cannot be shown to lead by less than that, and "fresh" gives it less than its
 * due. A sportsbook's time is late by the feed's reading of it (playRef.ts).
 *
 * The live engine's way is `median` until `PLAY_FAIR` names another (playLive.ts). Nothing here
 * changes it: this file measures, a person decides.
 *
 * Units inside: hundredths of a cent. Figures in a summary are cents and plain shares.
 * Read-only: this reads a file. Nothing here can place an order.
 */

import { buyFee } from "./lockMath";
import type { PlayGame } from "./playRecord";
import { bookLines, refOf, REF_RULES, type PlayBookLines, type RefRules } from "./playRef";
import { PLAY_RULES, analysePlay, lastAt, median, playBooks, playFollow, playMid, playScoreFacts, type PlayBooks, type PlayParts, type PlayRules, type PlaySignal, type PlayTrack } from "./playReplay";
import { SIDES, VENUES, VENUE_NAME, type Side, type Venue } from "./types";

export type FairWay = "median" | "mean" | "tight" | "fresh" | "keen" | "weights";
export const FAIR_WAYS: readonly FairWay[] = ["median", "mean", "tight", "fresh", "keen", "weights"];
/** a middle this much older than the latest counts for half as much, in the ways that weigh by age */
export const FAIR_HALF_LIFE_MS = 5_000;
/** a book narrower than this is weighed as this wide, hundredths of a cent: a locked or crossed book is not worth the world */
export const FAIR_TIGHT_FLOOR = 50;

/** One venue's middle as a way of making a fair price takes it. */
export interface FairInput {
  venue: Venue;
  /** its middle, and the width of its book, hundredths of a cent */
  mid: number;
  spread: number;
  /** how long since its price last changed, bid or offer */
  ageMs: number;
}

/** The weight each venue is given by name, for the way "weights": a venue not named counts as 1, one given 0 is left out. */
export type FairWeights = Partial<Record<Venue, number>>;

/**
 * A club's fair price from the venues' middles, by one way. Null with fewer than `least`
 * venues, or with nothing weighed. The live engine and the replay both make it here, so what
 * is tested is what is used.
 */
export function fairFrom(way: FairWay, from: FairInput[], least: number, weights?: FairWeights): number | null {
  if (from.length < least || !from.length) return null;
  if (way === "median") return median(from.map((x) => x.mid));
  const youngest = way === "fresh" || way === "keen" ? from.reduce((m, x) => Math.min(m, x.ageMs), Infinity) : 0;
  let sum = 0;
  let total = 0;
  for (const x of from) {
    let w = 1;
    if (way === "tight" || way === "keen") w /= Math.max(FAIR_TIGHT_FLOOR, x.spread);
    if (way === "fresh" || way === "keen") w *= Math.pow(2, -(x.ageMs - youngest) / FAIR_HALF_LIFE_MS);
    if (way === "weights") w = Math.max(0, weights?.[x.venue] ?? 1);
    sum += w * x.mid;
    total += w;
  }
  return total > 0 ? sum / total : null;
}

/** The way a setting names, or null: "median" when nothing is set. */
export function fairWayFrom(raw: string | null | undefined): FairWay | null {
  const name = (raw ?? "").trim().toLowerCase();
  if (!name) return "median";
  return (FAIR_WAYS as readonly string[]).includes(name) ? (name as FairWay) : null;
}

/**
 * The weights a setting gives, as `kalshi:3,novig:1,prophetx:0`. Null when it does not read as
 * that (a name that is no venue, a weight that is no number or below zero).
 */
export function fairWeightsFrom(raw: string | null | undefined): FairWeights | null {
  const out: FairWeights = {};
  for (const part of (raw ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
    const [name, value] = part.split(":").map((x) => x.trim());
    const w = Number(value);
    if (!(VENUES as readonly string[]).includes(name) || value === undefined || value === "" || !Number.isFinite(w) || w < 0) return null;
    out[name as Venue] = w;
  }
  return out;
}

export interface FairRules {
  /** a moment of the test this often */
  stepMs: number;
  /** how far ahead the venue's middle is looked at */
  horizonsMs: number[];
  /** "toward" counts the moments a way stood at least this far from the venue's middle, hundredths of a cent */
  towardMin: number;
  /** the ways made of the other venues' middles that are tested */
  ways: FairWay[];
  /** the weights of the way "weights"; the way is left out when none are given */
  weights?: FairWeights;
  /** the venues an order can be placed on: whose prices are the ones to be foretold */
  tradable: readonly Venue[];
}
export const FAIR_RULES: FairRules = { stepMs: 1_000, horizonsMs: [1_000, 10_000, 60_000], towardMin: 100, ways: ["median", "mean", "tight", "fresh", "keen"], tradable: REF_RULES.tradable };

/** The sums a slope is made of, for one way, one venue, one part of the game and one horizon. */
export interface FairSums {
  n: number;
  sx: number;
  sy: number;
  sxx: number;
  sxy: number;
  syy: number;
  /** the moments the way stood `towardMin` or more from the venue's middle: how many, and how far the middle then moved toward it, summed and summed squared */
  tn: number;
  ts: number;
  tss: number;
}
const noSums = (): FairSums => ({ n: 0, sx: 0, sy: 0, sxx: 0, sxy: 0, syy: 0, tn: 0, ts: 0, tss: 0 });

/** Sums of a mark, enough for its mean and its give or take. */
export interface MarkSums {
  n: number;
  s: number;
  ss: number;
}
const noMark = (): MarkSums => ({ n: 0, s: 0, ss: 0 });
const mark = (m: MarkSums, x: number | null): void => {
  if (x === null) return;
  m.n += 1;
  m.s += x;
  m.ss += x * x;
};

export type FairPhase = "before" | "play";

/** The test's first form for one game: `source` is a way, "venue:<name>" or "book:<name>"; `target` a venue's name or "book:<name>". */
export interface FairCell {
  source: string;
  target: string;
  phase: FairPhase;
  /** by horizon */
  sums: FairSums[];
}

/** The second form for one game: a way's price against the result, beside the venue's own middle at the same moments. */
export interface FairResult {
  source: string;
  target: string;
  n: number;
  /** the squared miss summed, the way's and the venue's own, as shares of a dollar */
  way: number;
  own: number;
}

/** The third form for one game: the signals a way would have raised, added up. */
export interface FairTrade {
  source: string;
  venue: Venue;
  kind: "stale" | "moved" | "level";
  count: number;
  /** by delay: those known then, those still there, and by horizon the marks of those */
  byDelay: Array<{ known: number; filled: number; toFair: MarkSums[]; toExit: MarkSums[] }>;
  /** bought at the soonest delay the record can speak for, against the result: only in a game that is over */
  result: MarkSums;
}

export interface PlayFairParts {
  rules: { stepMs: number; horizonsMs: number[]; towardCents: number; delaysMs: number[]; markHorizonsMs: number[]; signalCents: number };
  /** the moments of the game the test stood on, before the start and in play */
  moments: Record<FairPhase, number>;
  cells: FairCell[];
  results: FairResult[];
  trades: FairTrade[];
}

/** When a venue's price of a side changed, bid or offer, for the ways that weigh by age: what the live engine keeps as `movedMs`. */
function priceChanges(tr: PlayTrack): number[] {
  const out: number[] = [];
  for (let i = 0; i < tr.ms.length; i += 1) if (i === 0 || tr.bid[i] !== tr.bid[i - 1] || tr.ask[i] !== tr.ask[i - 1]) out.push(tr.ms[i]);
  return out;
}

/**
 * One game's fair prices tested (PlayFairParts). `set` is the game's sportsbook prices set out
 * (playRef.ts), when its record holds any.
 */
export function fairOf(game: PlayGame, b: PlayBooks, play: PlayRules = PLAY_RULES, rules: FairRules = FAIR_RULES, set: PlayBookLines | null = null): PlayFairParts {
  const { fromMs, toMs, venues } = b;
  const ways = rules.ways.filter((w) => w !== "weights" || rules.weights);
  const tradable = rules.tradable.filter((v) => b.tracks.has(v));
  const { begunMs, winner } = playScoreFacts(game);
  const startMs = begunMs ?? (game.head?.startMs || null);
  const phaseOf = (t: number): FairPhase => (startMs !== null && t >= startMs ? "play" : "before");
  const changes = new Map<Venue, Record<Side, number[]>>();
  for (const v of venues) {
    const tr = b.tracks.get(v) as Record<Side, PlayTrack>;
    changes.set(v, { away: priceChanges(tr.away), home: priceChanges(tr.home) });
  }
  /** every venue's middle of a side at `t`, with the width of its book and the age of the middle */
  const inputsAt = (side: Side, t: number): FairInput[] => {
    const out: FairInput[] = [];
    for (const v of venues) {
      const q = b.quoteAt(v, side, t);
      const mid = playMid(q);
      if (mid === null || !q) continue;
      const ch = (changes.get(v) as Record<Side, number[]>)[side];
      const i = lastAt(ch, t);
      out.push({ venue: v, mid, spread: q.ask - q.bid, ageMs: i < 0 ? 0 : t - ch[i] });
    }
    return out;
  };
  const books = set ? set.books : [];
  const sharp = set?.sharp ?? null;

  // ---- first and second forms: every step of the game ----
  const cells = new Map<string, FairCell>();
  const results = new Map<string, FairResult>();
  const moments: Record<FairPhase, number> = { before: 0, play: 0 };
  const cellOf = (source: string, target: string, phase: FairPhase): FairCell => {
    const id = `${source}|${target}|${phase}`;
    let c = cells.get(id);
    if (!c) {
      c = { source, target, phase, sums: rules.horizonsMs.map(noSums) };
      cells.set(id, c);
    }
    return c;
  };
  const add = (source: string, target: string, phase: FairPhase, x: number, moved: Array<number | null>): void => {
    const c = cellOf(source, target, phase);
    moved.forEach((y, h) => {
      if (y === null) return;
      const s = c.sums[h];
      s.n += 1;
      s.sx += x;
      s.sy += y;
      s.sxx += x * x;
      s.sxy += x * y;
      s.syy += y * y;
      if (Math.abs(x) >= rules.towardMin) {
        const gain = x > 0 ? y : -y;
        s.tn += 1;
        s.ts += gain;
        s.tss += gain * gain;
      }
    });
  };
  const won = winner === null ? null : winner === "away" ? 1 : 0;
  const score = (source: string, target: string, way: number, own: number): void => {
    if (won === null) return;
    const id = `${source}|${target}`;
    let r = results.get(id);
    if (!r) {
      r = { source, target, n: 0, way: 0, own: 0 };
      results.set(id, r);
    }
    r.n += 1;
    r.way += (way / 10_000 - won) ** 2;
    r.own += (own / 10_000 - won) ** 2;
  };
  if (Number.isFinite(fromMs) && venues.length) {
    for (let t = fromMs; t <= toMs; t += rules.stepMs) {
      const phase = phaseOf(t);
      const inputs = inputsAt("away", t);
      if (!inputs.length) continue;
      moments[phase] += 1;
      const bookAt = new Map<string, number>();
      for (const book of books) {
        const f = (set as PlayBookLines).fairAt(book, "away", t);
        if (f !== null) bookAt.set(book, f);
      }
      for (const v of tradable) {
        const own = inputs.find((x) => x.venue === v);
        if (!own) continue;
        const others = inputs.filter((x) => x.venue !== v);
        const moved = rules.horizonsMs.map((h) => {
          const later = t + h > toMs ? null : playMid(b.quoteAt(v, "away", t + h));
          return later === null ? null : later - own.mid;
        });
        const say = (source: string, price: number | null): void => {
          if (price === null) return;
          add(source, v, phase, price - own.mid, moved);
          if (phase === "play") score(source, v, price, own.mid);
        };
        for (const way of ways) say(way, fairFrom(way, others, play.minOthers, rules.weights));
        for (const o of others) say(`venue:${o.venue}`, o.mid);
        for (const [book, f] of bookAt) say(`book:${book}`, f);
      }
      // the test turned round: the sharp book's price as the one that moves, each venue an order can be placed on as the way
      if (sharp !== null && bookAt.has(sharp)) {
        const own = bookAt.get(sharp) as number;
        const moved = rules.horizonsMs.map((h) => {
          const later = t + h > toMs ? null : (set as PlayBookLines).fairAt(sharp, "away", t + h);
          return later === null ? null : later - own;
        });
        for (const v of tradable) {
          const x = inputs.find((i) => i.venue === v);
          if (x) add(`venue:${v}`, `book:${sharp}`, phase, x.mid - own, moved);
        }
        const all = fairFrom("median", inputs, play.minOthers);
        if (all !== null) add("median", `book:${sharp}`, phase, all - own, moved);
      }
    }
  }

  // ---- third form: the replay's signal rule with each way as the fair price ----
  const theta = play.signalCents * 100;
  const sources: string[] = [...ways, ...(sharp !== null ? [`book:${sharp}`] : [])];
  const trades = new Map<string, FairTrade>();
  const open = new Map<string, PlaySignal>();
  const isOn = new Map<string, boolean>();
  const offAt = new Map<string, number>();
  const kindOf = new Map<PlaySignal, FairTrade["kind"]>();
  const sourceOf = new Map<PlaySignal, string>();
  const made: PlaySignal[] = [];
  let times = b.times;
  if (sharp !== null && tradable.length) {
    const line = (set as PlayBookLines).lines.get(sharp);
    const extra = (line?.ms ?? []).filter((ms) => ms >= fromMs && ms <= toMs);
    if (extra.length) {
      const all = [...times, ...extra].sort((x, y) => x - y);
      times = all.filter((t, i) => i === 0 || t !== all[i - 1]);
    }
  }
  if (tradable.length && sources.length) {
    for (const t of times) {
      for (const side of SIDES) {
        const inputs = inputsAt(side, t);
        for (const v of tradable) {
          const own = b.quoteAt(v, side, t);
          const priced = !!own && own.ask > 0;
          const cost = priced ? own.ask + buyFee(b.feeOf(v, t), own.ask) : 0;
          const others = priced ? inputs.filter((x) => x.venue !== v) : [];
          for (const source of sources) {
            const id = `${source}|${v}|${side}`;
            let fair: number | null = null;
            if (priced) fair = source.startsWith("book:") ? (set as PlayBookLines).fairAt(source.slice(5), side, t) : fairFrom(source as FairWay, others, play.minOthers, rules.weights);
            const on = fair !== null && fair - cost >= theta;
            const was = isOn.get(id) ?? false;
            if (on && !was) {
              const off = offAt.get(id);
              if (off === undefined || t - off >= play.rearmMs) {
                const ask = (own as { ask: number }).ask;
                const before = b.quoteAt(v, side, t - play.lookbackMs);
                let kind: FairTrade["kind"] = before && before.ask > ask ? "moved" : "stale";
                if (kind === "stale" && source.startsWith("book:")) {
                  const then = (set as PlayBookLines).fairAt(source.slice(5), side, t - play.lookbackMs);
                  if (then === null || !((fair as number) > then)) kind = "level";
                }
                const s: PlaySignal = { key: b.key, venue: v, side, ms: t, ask, cost, fair: fair as number, edge: (fair as number) - cost, askQty: (own as { askQty: number }).askQty, kind: kind === "moved" ? "moved" : "stale", needMs: b.gapAt(v, t), lifeMs: 0, fills: [] };
                made.push(s);
                kindOf.set(s, kind);
                sourceOf.set(s, source);
                open.set(id, s);
              }
            } else if (!on && was) {
              offAt.set(id, t);
              const s = open.get(id);
              if (s) s.lifeMs = t - s.ms;
              open.delete(id);
            }
            isOn.set(id, on);
          }
        }
      }
    }
  }
  for (const s of open.values()) s.lifeMs = Math.max(0, toMs - s.ms);
  for (const s of made) {
    playFollow(b, play, s);
    const source = sourceOf.get(s) as string;
    const kind = kindOf.get(s) as FairTrade["kind"];
    const id = `${source}|${s.venue}|${kind}`;
    let tr = trades.get(id);
    if (!tr) {
      tr = { source, venue: s.venue, kind, count: 0, byDelay: play.delaysMs.map(() => ({ known: 0, filled: 0, toFair: play.horizonsMs.map(noMark), toExit: play.horizonsMs.map(noMark) })), result: noMark() };
      trades.set(id, tr);
    }
    tr.count += 1;
    let first = true;
    s.fills.forEach((f, d) => {
      const row = (tr as FairTrade).byDelay[d];
      if (f === "unknown") return;
      row.known += 1;
      // the result, once: at the soonest delay the record can speak for, when the offer was still there
      const soonest = first;
      first = false;
      if (f === "gone") return;
      row.filled += 1;
      f.toFair.forEach((x, h) => mark(row.toFair[h], x));
      f.toExit.forEach((x, h) => mark(row.toExit[h], x));
      if (soonest && winner !== null) mark((tr as FairTrade).result, (winner === s.side ? 10_000 : 0) - f.cost);
    });
  }

  return {
    rules: { stepMs: rules.stepMs, horizonsMs: rules.horizonsMs, towardCents: rules.towardMin / 100, delaysMs: play.delaysMs, markHorizonsMs: play.horizonsMs, signalCents: play.signalCents },
    moments,
    cells: [...cells.values()],
    results: [...results.values()],
    trades: [...trades.values()],
  };
}

// ---------------------------------------------------------------------------
// the summary
// ---------------------------------------------------------------------------

/** Under this many games a give or take worked game by game is not to be leaned on. */
export const FAIR_FEW_GAMES = 20;
/** Under this many fills a trade's averages are a handful of games' luck. */
export const FAIR_FEW_FILLS = 30;
/** Under this many games a result says little: one game is one coin. */
export const FAIR_FEW_RESULTS = 300;

export interface FairRow {
  source: string;
  target: string;
  phase: FairPhase;
  games: number;
  /** by horizon */
  at: Array<{
    horizonMs: number;
    moments: number;
    /** the share of the distance to the way's price the venue's middle covered, worked inside each game; null with nothing to work it from */
    closed: number | null;
    /** its give or take, game by game; null under two games */
    closedSe: number | null;
    /** how much of the venue's movement the way's distance accounts for, a share */
    explains: number | null;
    /** the moments the way stood a cent or more away, and how far the middle then moved toward it, cents */
    apart: number;
    towardCents: number | null;
    towardSe: number | null;
  }>;
}

export interface FairResultRow {
  source: string;
  target: string;
  games: number;
  moments: number;
  /** the mean squared miss of the way's price and of the venue's own middle, each game counted once; lower is better */
  way: number | null;
  own: number | null;
  /** the way's less the venue's own, with its give or take over the games: below zero by more than twice it is a way that says the result better */
  less: number | null;
  lessSe: number | null;
}

export interface FairTradeRow {
  source: string;
  kind: FairTrade["kind"];
  count: number;
  /** by delay */
  byDelay: Array<{
    delayMs: number;
    known: number;
    filled: number;
    /** by horizon: the mean mark against every venue's middle and against the venue's own bid less its fee, cents, each with its give or take */
    toFairCents: Array<number | null>;
    toFairSe: Array<number | null>;
    toExitCents: Array<number | null>;
    toExitSe: Array<number | null>;
  }>;
  result: { count: number; meanCents: number | null; seCents: number | null };
}

export interface PlayFairSum {
  games: number;
  rules: PlayFairParts["rules"] | null;
  moments: Record<FairPhase, number>;
  /** the first form: the ways first, then the single venues and books, for each venue an order can be placed on; then the test turned round */
  rows: FairRow[];
  results: FairResultRow[];
  trades: FairTradeRow[];
  /** what the record says so far, in words */
  reading: string[];
}

const r2 = (x: number | null, places = 2): number | null => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10 ** places) / 10 ** places);
const meanOf = (m: MarkSums): number | null => (m.n ? m.s / m.n : null);
const seOf = (m: MarkSums): number | null => {
  if (m.n < 2) return null;
  const v = (m.ss - (m.s * m.s) / m.n) / (m.n - 1);
  return Math.sqrt(Math.max(0, v) / m.n);
};
const sourceRank = (s: string): number => {
  const i = (FAIR_WAYS as readonly string[]).indexOf(s);
  return i >= 0 ? i : s.startsWith("book:") ? 200 : 100;
};

const fold = (into: MarkSums, m: MarkSums): void => {
  into.n += m.n;
  into.s += m.s;
  into.ss += m.ss;
};

/** One horizon of a cell as it adds up: the games' sums about their own means, and what the give or take over the games is made of. */
interface FairAt {
  n: number;
  sxx: number;
  sxy: number;
  syy: number;
  tn: number;
  ts: number;
  /** the games with a moment in it, and over them the squares and the product of each game's own two sums */
  games: number;
  xx2: number;
  xyxx: number;
  xy2: number;
  /** the same of the games in which the way stood apart */
  apartGames: number;
  ts2: number;
  tstn: number;
  tn2: number;
}

/**
 * The games' tests added up a game at a time: a game is handed in and let go, and what is
 * kept is one set of sums for each row of the tables, however many games there are. So a
 * season can be added up from the cards kept of its games (playCard.ts) without being held.
 *
 * The give or take of a slope over the games is the root of the sum of each game's
 * (xy - slope * xx) squared, over the sum of xx. The slope is not known until the last game,
 * so that square is kept opened out: the sums of xy squared, of xy times xx and of xx squared.
 */
export class FairAdder {
  private games = 0;
  private rules: PlayFairParts["rules"] | null = null;
  private readonly moments: Record<FairPhase, number> = { before: 0, play: 0 };
  private readonly cells = new Map<string, { source: string; target: string; phase: FairPhase; games: number; at: FairAt[] }>();
  private readonly results = new Map<string, { source: string; target: string; games: number; moments: number; way: number; own: number; less: MarkSums }>();
  private readonly trades = new Map<string, { source: string; kind: FairTrade["kind"]; count: number; byDelay: Array<{ known: number; filled: number; toFair: MarkSums[]; toExit: MarkSums[] }>; result: MarkSums }>();

  add(g: PlayFairParts | null | undefined): void {
    if (!g) return;
    this.games += 1;
    this.rules ??= g.rules;
    const rules = this.rules;
    this.moments.before += g.moments.before;
    this.moments.play += g.moments.play;

    // ---- first form: inside each game, its sums about its own means ----
    for (const c of g.cells) {
      const id = `${c.source}|${c.target}|${c.phase}`;
      let cell = this.cells.get(id);
      if (!cell) {
        cell = { source: c.source, target: c.target, phase: c.phase, games: 0, at: rules.horizonsMs.map((): FairAt => ({ n: 0, sxx: 0, sxy: 0, syy: 0, tn: 0, ts: 0, games: 0, xx2: 0, xyxx: 0, xy2: 0, apartGames: 0, ts2: 0, tstn: 0, tn2: 0 })) };
        this.cells.set(id, cell);
      }
      cell.games += 1;
      cell.at.forEach((at, h) => {
        const s = c.sums[h];
        if (!s || !s.n) return;
        const xx = s.sxx - (s.sx * s.sx) / s.n;
        const xy = s.sxy - (s.sx * s.sy) / s.n;
        at.sxx += xx;
        at.sxy += xy;
        at.syy += s.syy - (s.sy * s.sy) / s.n;
        at.n += s.n;
        at.tn += s.tn;
        at.ts += s.ts;
        at.games += 1;
        at.xx2 += xx * xx;
        at.xyxx += xy * xx;
        at.xy2 += xy * xy;
        if (s.tn > 0) {
          at.apartGames += 1;
          at.ts2 += s.ts * s.ts;
          at.tstn += s.ts * s.tn;
          at.tn2 += s.tn * s.tn;
        }
      });
    }

    // ---- second form: each game counted once ----
    for (const r of g.results) {
      const id = `${r.source}|${r.target}`;
      let row = this.results.get(id);
      if (!row) {
        row = { source: r.source, target: r.target, games: 0, moments: 0, way: 0, own: 0, less: noMark() };
        this.results.set(id, row);
      }
      row.moments += r.n;
      if (r.n <= 0) continue;
      const way = r.way / r.n;
      const own = r.own / r.n;
      row.games += 1;
      row.way += way;
      row.own += own;
      mark(row.less, way - own);
    }

    // ---- third form: over every venue an order can be placed on ----
    for (const t of g.trades) {
      const id = `${t.source}|${t.kind}`;
      let row = this.trades.get(id);
      if (!row) {
        row = { source: t.source, kind: t.kind, count: 0, byDelay: rules.delaysMs.map(() => ({ known: 0, filled: 0, toFair: rules.markHorizonsMs.map(noMark), toExit: rules.markHorizonsMs.map(noMark) })), result: noMark() };
        this.trades.set(id, row);
      }
      row.count += t.count;
      fold(row.result, t.result);
      row.byDelay.forEach((into, d) => {
        const from = t.byDelay[d];
        if (!from) return;
        into.known += from.known;
        into.filled += from.filled;
        into.toFair.forEach((m, h) => from.toFair[h] && fold(m, from.toFair[h]));
        into.toExit.forEach((m, h) => from.toExit[h] && fold(m, from.toExit[h]));
      });
    }
  }

  sum(): PlayFairSum {
    const rules = this.rules;
    const rows: FairRow[] = [...this.cells.values()].map(
      (cell): FairRow => ({
        source: cell.source,
        target: cell.target,
        phase: cell.phase,
        games: cell.games,
        at: (rules?.horizonsMs ?? []).map((horizonMs, h) => {
          const at = cell.at[h];
          const closed = at.sxx > 0 ? at.sxy / at.sxx : null;
          const closedSe = closed !== null && at.games >= 2 ? Math.sqrt(Math.max(0, at.xy2 - 2 * closed * at.xyxx + closed * closed * at.xx2)) / at.sxx : null;
          const toward = at.tn ? at.ts / at.tn : null;
          const towardSe = toward !== null && at.apartGames >= 2 ? Math.sqrt(Math.max(0, at.ts2 - 2 * toward * at.tstn + toward * toward * at.tn2)) / at.tn : null;
          return {
            horizonMs,
            moments: at.n,
            closed: r2(closed, 3),
            closedSe: r2(closedSe, 3),
            explains: closed !== null && at.syy > 0 ? r2((closed * at.sxy) / at.syy, 3) : null,
            apart: at.tn,
            towardCents: r2(toward === null ? null : toward / 100, 3),
            towardSe: r2(towardSe === null ? null : towardSe / 100, 3),
          };
        }),
      }),
    );
    rows.sort((a, b) => Number(a.target.startsWith("book:")) - Number(b.target.startsWith("book:")) || a.target.localeCompare(b.target) || (a.phase === b.phase ? 0 : a.phase === "play" ? -1 : 1) || sourceRank(a.source) - sourceRank(b.source) || a.source.localeCompare(b.source));

    const results: FairResultRow[] = [...this.results.values()].map(
      (row): FairResultRow => ({
        source: row.source,
        target: row.target,
        games: row.games,
        moments: row.moments,
        way: r2(row.games ? row.way / row.games : null, 4),
        own: r2(row.games ? row.own / row.games : null, 4),
        less: r2(meanOf(row.less), 5),
        lessSe: r2(seOf(row.less), 5),
      }),
    );
    results.sort((a, b) => a.target.localeCompare(b.target) || sourceRank(a.source) - sourceRank(b.source) || a.source.localeCompare(b.source));

    const cents = (m: MarkSums): number | null => r2(meanOf(m) === null ? null : (meanOf(m) as number) / 100);
    const centsSe = (m: MarkSums): number | null => r2(seOf(m) === null ? null : (seOf(m) as number) / 100);
    const trades: FairTradeRow[] = [...this.trades.values()].map(
      (row): FairTradeRow => ({
        source: row.source,
        kind: row.kind,
        count: row.count,
        byDelay: (rules?.delaysMs ?? []).map((delayMs, d) => {
          const at = row.byDelay[d];
          return { delayMs, known: at.known, filled: at.filled, toFairCents: at.toFair.map(cents), toFairSe: at.toFair.map(centsSe), toExitCents: at.toExit.map(cents), toExitSe: at.toExit.map(centsSe) };
        }),
        result: { count: row.result.n, meanCents: cents(row.result), seCents: centsSe(row.result) },
      }),
    );
    const kindRank = { stale: 0, moved: 1, level: 2 } as const;
    trades.sort((a, b) => sourceRank(a.source) - sourceRank(b.source) || a.source.localeCompare(b.source) || kindRank[a.kind] - kindRank[b.kind]);

    return { games: this.games, rules, moments: { ...this.moments }, rows, results, trades, reading: readingOf(this.games, rows, trades) };
  }
}

/** Add the games' tests up. */
export function summariseFair(parts: Array<{ fair?: PlayFairParts | null }>): PlayFairSum {
  const adder = new FairAdder();
  for (const p of parts) adder.add(p.fair);
  return adder.sum();
}

/** A venue, a book or a way as a sentence names it. */
const named = (s: string): string => {
  if (s.startsWith("book:")) return s.slice(5).split("_").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
  const v = s.startsWith("venue:") ? s.slice(6) : s;
  return VENUE_NAME[v as Venue] ?? v;
};

/** What the tests say so far, in words a person can act on: which way foretells a venue's price best, and whether that is enough games to lean on. */
function readingOf(games: number, rows: FairRow[], trades: FairTradeRow[]): string[] {
  const out: string[] = [];
  if (!games) return ["No game has been tested yet."];
  const few = games < FAIR_FEW_GAMES;
  const pick = (r: FairRow): FairRow["at"][number] | undefined => r.at.find((a) => a.horizonMs === 10_000) ?? r.at[Math.min(1, r.at.length - 1)];
  const has = (r: FairRow): boolean => typeof pick(r)?.closed === "number";
  const pct = (x: number | null): string => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
  const targets = [...new Set(rows.filter((r) => !r.target.startsWith("book:")).map((r) => r.target))];
  for (const target of targets) {
    const inPlay = rows.filter((r) => r.target === target && r.phase === "play");
    const ways = inPlay.filter((r) => (FAIR_WAYS as readonly string[]).includes(r.source) && has(r));
    if (!ways.length) continue;
    const best = [...ways].sort((a, b) => (pick(b)?.closed ?? 0) - (pick(a)?.closed ?? 0))[0];
    const now = ways.find((r) => r.source === "median");
    const b = pick(best) as FairRow["at"][number];
    const sec = b.horizonMs / 1000;
    let line = `${named(target)}, in play: its middle covered ${pct(b.closed)} of the distance to the "${best.source}" price in ${sec} seconds`;
    if (now && now !== best) {
      const n = pick(now) as FairRow["at"][number];
      const gap = (b.closed ?? 0) - (n.closed ?? 0);
      const se = Math.sqrt((b.closedSe ?? 0) ** 2 + (n.closedSe ?? 0) ** 2);
      line += `, against ${pct(n.closed)} for the middle of the others that the live engine uses`;
      line += b.closedSe === null || n.closedSe === null ? "" : gap > 2 * se ? ": more than chance would give over these games" : ": no more than chance would give over these games";
    } else if (now === best) line += ", and no other way did better than the middle of the others that the live engine uses";
    out.push(`${line}.`);
    const singles = inPlay.filter((r) => (r.source.startsWith("venue:") || r.source.startsWith("book:")) && has(r));
    if (singles.length) {
      const lead = [...singles].sort((a, b) => (pick(b)?.closed ?? 0) - (pick(a)?.closed ?? 0))[0];
      out.push(`${named(target)}, in play: of single prices it followed ${named(lead.source)} most (${pct((pick(lead) as FairRow["at"][number]).closed)} of the distance in ${sec} seconds).`);
    }
  }
  for (const r of rows.filter((x) => x.target.startsWith("book:") && x.phase === "play" && x.source.startsWith("venue:"))) {
    const book = named(r.target);
    const venue = named(r.source);
    const back = rows.find((x) => x.target === r.source.slice(6) && x.phase === "play" && x.source === r.target);
    const a = pick(r);
    const z = back ? pick(back) : undefined;
    if (!a || !z || a.closed === null || z.closed === null) continue;
    // who follows whom is said only of a difference chance would not give, and of a price that did go toward the other
    const se = a.closedSe === null || z.closedSe === null ? null : Math.sqrt(a.closedSe ** 2 + z.closedSe ** 2);
    const who =
      se === null || Math.abs(z.closed - a.closed) <= 2 * se
        ? "The two are no further apart than chance would give over these games: neither is shown to follow the other"
        : Math.max(a.closed, z.closed) <= 0
          ? "Neither went toward the other's price"
          : z.closed > a.closed
            ? `${venue} follows ${book} more than ${book} follows ${venue}`
            : `${book} follows ${venue} more than ${venue} follows ${book}`;
    out.push(`${book} and ${venue}, in play: in ${a.horizonMs / 1000} seconds ${venue} covered ${pct(z.closed)} of the distance to ${book}, and ${book} covered ${pct(a.closed)} of the distance to ${venue}. ${who}.`);
  }
  const filled = trades.reduce((n, t) => n + (t.byDelay[0]?.filled ?? 0), 0);
  if (few) out.push(`${games} game${games === 1 ? "" : "s"} so far: under ${FAIR_FEW_GAMES}, every figure here is a handful of games' luck, and the live engine's way is not to be changed on it.`);
  else if (filled < FAIR_FEW_FILLS) out.push("Too few trades were filled to say which way pays: the first form says which way knows more, not which makes money.");
  return out;
}

// ---------------------------------------------------------------------------
// a game worked whole
// ---------------------------------------------------------------------------

/** What a game is worked with beyond the replay's own rules. */
export interface PlayWholeRules {
  ref: RefRules;
  fair: FairRules;
}
export const PLAY_WHOLE_RULES: PlayWholeRules = { ref: REF_RULES, fair: FAIR_RULES };

/**
 * One game worked whole: the replay (playReplay.ts), then the books beside the venues
 * (playRef.ts) when the record holds any, then the fair prices tested. The record is set out
 * once and all three read it.
 */
export function playWhole(game: PlayGame, rules: PlayRules = PLAY_RULES, more: PlayWholeRules = PLAY_WHOLE_RULES): PlayParts {
  const b = playBooks(game, rules);
  const parts = analysePlay(game, rules, b);
  const set = bookLines(game, more.ref);
  parts.ref = refOf(game, b, parts, rules, more.ref, set);
  parts.fair = fairOf(game, b, rules, more.fair, set.books.length ? set : null);
  return parts;
}

/** The tests of one game for a reader: the same tables as the summary, of this game alone. */
export function fairView(p: { fair?: PlayFairParts | null }): Record<string, unknown> | null {
  if (!p.fair) return null;
  const s = summariseFair([p]);
  return { rules: s.rules, moments: s.moments, rows: s.rows, results: s.results, trades: s.trades };
}
