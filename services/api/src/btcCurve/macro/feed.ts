/**
 * What a partner's engine is handed: results only.
 *
 * A partner trades with these numbers on its own platform, at its own speed, and is not shown
 * how they are made. So everything here is a price, a size, a time or a plain reason. It
 * carries no input to the fair price and no figure of the method: not what the swing was, not
 * which quotes it came from or when they were made, not the gap measured for gold, not an
 * allowance. The operator's own calls (/indexes/api/*) still carry those.
 *
 * THE PROBLEM OF SPEED. A reading is made once a minute against a price that is itself minutes
 * old, and the partner's platform sees the futures price tick by tick. A single fair price
 * would be stale before it arrived. So a ladder is handed over as a TABLE: for each contract,
 * the fair price and its band at each of a row of futures prices around where the future is
 * now. The partner looks its own live futures price up in the table, between two entries, and
 * has the fair price for that instant with no call to this service. The table is good until
 * `validUntil` (the time left changes it, and so do the next reading's inputs); past that, or
 * with the future outside the table, there is no fair price and none should be assumed.
 *
 * Because the partner's futures price is live, the band in the table leaves out the allowance
 * the page makes for the age of the price it read. Everything else in the band is the same.
 *
 * The table names the futures contract it is laid out against: the near quarterly future for
 * the indexes, the active COMEX month for gold, the month the contract's own rule names for
 * oil.
 */

import { ASSETS, assetSpec, quarterlyFutures, type AssetSpec } from "./contracts";
import { MAX_BAND, fairRow, impliedRate, movementYears, smileFor, swingShare } from "./model";
import { atmIv } from "./options";
import { forwardAt, gapRatioAt } from "./prices";
import { GRADE_MIN_SECONDS, nearRows, smilesOf, type AssetRead, type LadderView, type MacroReport, type QuoteRoom, type RowView } from "./report";
import { gapAllowance } from "./settlementGap";
import type { AssetId, MacroSmile, Reference, Standout } from "./types";

const YEAR_MS = 365 * 86_400_000;

/** rows either side of the money a table carries */
export const TABLE_ROWS_EACH_SIDE = 20;
/** entries in a table, at the most and at the least */
export const TABLE_MAX_POINTS = 81;
export const TABLE_MIN_POINTS = 21;
/** the table reaches this many standard moves of the future, over the age of our own price read and the next quarter hour, either side */
const TABLE_REACH_MOVES = 4;
const TABLE_REACH_AHEAD_MS = 15 * 60_000;
/** and never less than this share of the price, nor more than this */
const TABLE_REACH_MIN = 0.0015;
const TABLE_REACH_MAX = 0.03;
/** a table is good for a sixtieth of the time left, between these seconds */
export const TABLE_VALID_MIN_SEC = 5;
export const TABLE_VALID_MAX_SEC = 60;

/**
 * How long a reading is current. A cycle that fails leaves the last reading in place, and a table
 * worked from it would still be stamped with the time it was asked for: an engine that pulls on a
 * timer would go on trading old inputs under a new stamp. So a reading has an end: this many of
 * its own intervals, and never less than this long. Past it the feed gives nothing.
 */
export const READING_GOOD_FOR_INTERVALS = 3;
export const READING_GOOD_FOR_MIN_SEC = 180;

export function readingGoodUntilMs(report: Pick<MacroReport, "at" | "intervalSec">): number {
  return Date.parse(report.at) + Math.max(READING_GOOD_FOR_MIN_SEC, READING_GOOD_FOR_INTERVALS * report.intervalSec) * 1000;
}

/** Why a ladder is not graded or has no fair price, in words that say nothing of how the fair price is made. */
export function partnerReason(l: Pick<LadderView, "noFair" | "notGraded" | "notGradedFor">, priced: boolean): string | null {
  if (l.noFair || !priced) return "No fair price is given for this ladder on this reading.";
  switch (l.notGradedFor) {
    case "settling":
      return "Within five minutes of settling: shown, not graded.";
    case "price":
      return "The price this ladder is set against is too old on this reading: shown, not graded.";
    case "options":
      return "The inputs behind these fair prices are too old on this reading: shown, not graded.";
    case "standIn":
      return "The price read and Kalshi's own prices disagree on where this market is: shown, not graded.";
    case "level":
      return "Our price for this market is delayed and Kalshi's own prices have moved away from it: nothing is marked on this reading. A table given with this ladder stands, since it is read with your own live price.";
    default:
      return l.notGraded ? "Shown, not graded on this reading." : null;
  }
}

type Outside = Pick<Standout, "side" | "priceCents" | "qty" | "feeCents" | "pastBandCents" | "pastFairCents" | "dollarsAtSize">;

/**
 * One contract as a partner's engine is handed it. Version 2 of the message the page's Launch
 * sends: version 1 (report.ts) with the inputs to the fair price taken out.
 */
export interface PartnerRow {
  type: "atticus.kalshi_fair";
  version: 2;
  /** the reading the Kalshi prices and the fair price are from */
  at: string;
  market: string;
  ticker: string;
  event: string;
  label: string;
  settlesAt: string;
  kalshi: { bidCents: number; askCents: number; bidQty: number; askQty: number; feeTheta: number; fromOrderBook: boolean };
  /** the price the fair price was set against on this reading, and the value expected at settlement */
  reference: { symbol: string; name: string; price: number; printedAt: string; forward: number } | null;
  fair: { cents: number; bandLowCents: number; bandHighCents: number } | null;
  graded: boolean;
  notGraded: string | null;
  clean: number | null;
  room: QuoteRoom | null;
  outside: Outside[];
  offset: { contract: string; dollarsPerUnit: number; per1000IfBought: number } | null;
}

const c2 = (v: number): number => Math.round(v * 100) / 100;

/** The sides of a row past its band by at least `min` cents after the fee: the same rule as the list of rows outside. */
function outsideOf(r: RowView, min: number): Outside[] {
  return [r.buy, r.sell].flatMap((s) => (s && s.pastBandCents >= min ? [{ side: s.side, priceCents: s.priceCents, qty: s.qty, feeCents: c2(s.feeCents), pastBandCents: c2(s.pastBandCents), pastFairCents: c2(s.pastFairCents), dollarsAtSize: c2(s.dollarsAtSize) }] : []));
}

function referenceOf(l: LadderView): PartnerRow["reference"] {
  const read = l.read;
  return read && l.forward !== null ? { symbol: read.symbol, name: read.name, price: read.price, printedAt: new Date(read.atMs).toISOString(), forward: Number(l.forward.toFixed(4)) } : null;
}

function partnerRowOf(report: MacroReport, a: MacroReport["assets"][number], l: LadderView, r: RowView): PartnerRow {
  return {
    type: "atticus.kalshi_fair",
    version: 2,
    at: report.at,
    market: a.name,
    ticker: r.ticker,
    event: l.event,
    label: r.label,
    settlesAt: l.settlesAt,
    kalshi: { bidCents: r.bidCents, askCents: r.askCents, bidQty: r.bidQty, askQty: r.askQty, feeTheta: l.feeTheta, fromOrderBook: r.bookAtMs !== undefined },
    reference: referenceOf(l),
    fair: r.fair ? { cents: c2(r.fair.p * 100), bandLowCents: c2(r.fair.lo * 100), bandHighCents: c2(r.fair.hi * 100) } : null,
    graded: r.fair !== null && l.notGraded === null,
    notGraded: partnerReason(l, r.fair !== null),
    clean: r.clean,
    // a bid is rounded down and an offer up, so the rounded price is still outside the band
    room: r.room ? { bidUpToCents: r.room.bidUpToCents === null ? null : Math.floor(r.room.bidUpToCents * 100) / 100, offerFromCents: r.room.offerFromCents === null ? null : Math.ceil(r.room.offerFromCents * 100) / 100 } : null,
    outside: outsideOf(r, report.minPastBandCents),
    offset: r.fair ? { contract: a.offset.name, dollarsPerUnit: a.offset.dollarsPerUnit, per1000IfBought: Math.round(((-1000 * r.fair.deltaPerUnit) / a.offset.dollarsPerUnit) * 1000) / 1000 } : null,
  };
}

/** One contract by its Kalshi ticker; null when it is not on the reading. */
export function partnerRow(report: MacroReport, ticker: string): PartnerRow | null {
  for (const a of report.assets) {
    for (const l of a.ladders) {
      const r = l.rows.find((x) => x.ticker === ticker);
      if (r) return partnerRowOf(report, a, l, r);
    }
  }
  return null;
}

/** Every row outside its band on the reading, as a partner is handed them. */
export function partnerOutside(report: MacroReport): PartnerRow[] {
  const tickers = [...new Set(report.standouts.map((s) => s.ticker))];
  return tickers.flatMap((t) => partnerRow(report, t) ?? []);
}

/* ---- the future a ladder's table is laid out against ---- */

export interface FutureLink {
  /** the futures contract */
  symbol: string;
  name: string;
  /** the value expected at the ladder's settlement is this many times the future's price */
  multiplier: number;
}

/**
 * The futures contract whose live price says where a ladder's market is, and what its price is
 * multiplied by to give the value expected at settlement. Null when that cannot be said: gold
 * with no gap measured, or an index with no carry measured between two futures months (the
 * future would be taken for the index, which it is not until the day it expires).
 */
export function futureLink(refr: Reference, settleMs: number, nowMs: number): FutureLink | null {
  const asset = assetSpec(refr.asset as AssetId);
  const kind = asset.reference;
  if (refr.noForward) return null;
  if (kind.kind === "measured") {
    return refr.gap ? { symbol: refr.read.symbol, name: refr.read.name, multiplier: gapRatioAt(refr.gap.ratio, nowMs, settleMs, refr.gap.closesAtMs) } : null;
  }
  if (kind.kind === "ruleMonth") return { symbol: refr.read.symbol, name: refr.read.name, multiplier: 1 };
  const near = quarterlyFutures(kind.futuresRoot, kind.futuresSuffix, nowMs, 2)[0];
  if (!near || refr.carryPerYear === 0) return null;
  const read = refr.reads.find((r) => r.symbol === near.symbol);
  return { symbol: near.symbol, name: read?.name ?? `${kind.futuresName}, ${near.label}`, multiplier: Math.exp((refr.carryPerYear * (settleMs - near.expiryMs)) / YEAR_MS) };
}

/* ---- a ladder as a table against the futures price ---- */

export interface TableRow {
  fair: Array<number | null>;
  low: Array<number | null>;
  high: Array<number | null>;
  /** the offset futures to hold against 1,000 contracts bought, with the future at that entry; null where there is no fair price */
  offset: Array<number | null>;
  /**
   * The most a straight line between two entries sits from the fair price or an end of its band,
   * cents, measured half way between each pair. Only for a table of a set number of entries
   * (TableOptions.count), whose low and high are already moved out by it.
   */
  readErrorCents?: number;
}

export interface TableOptions {
  /** exactly this many entries, in place of as many as a straight line between two needs to be the curve */
  count?: number;
  /** how far past now the table has to reach; a quarter hour when not given */
  aheadMs?: number;
  /** these contracts and no others, wherever they stand on the ladder */
  only?: ReadonlySet<string>;
}

/** the fewest entries a table of a set number may have: under three there is no middle to measure a straight line against */
export const TABLE_COUNT_MIN = 3;

export interface LadderTable {
  /** the futures contract the table is laid out against */
  future: { symbol: string; name: string };
  /** the first futures price in the table, the step between entries, and how many there are */
  from: number;
  step: number;
  count: number;
  /** where this service has the future on this reading: the middle of the table */
  center: number;
  /** when the table was worked out, and until when it holds */
  computedAt: string;
  validUntil: string;
  /** by ticker: the fair price, the low end of the band and the high end, in cents, at each futures price; null where there is no fair price at that futures price */
  rows: Map<string, TableRow>;
}

/** how many decimals a futures price in a table is written to, so the step is never rounded to nothing */
function decimalsFor(step: number): number {
  return Math.min(8, Math.max(2, Math.ceil(-Math.log10(step)) + 2));
}

/**
 * The table for one ladder as of `nowMs`, from the same inputs its reading was graded on. Null
 * when the ladder has no fair price, is within five minutes of settling, or has no future its
 * market can be read off.
 */
export function ladderTable(asset: AssetSpec, l: LadderView, refr: Reference | null, smiles: MacroSmile[], nowMs: number, moneyRate: number | null, opts: TableOptions = {}): LadderTable | null {
  if (!refr || l.forward === null || l.noFair) return null;
  const settleMs = Date.parse(l.settlesAt);
  if (!(settleMs - nowMs >= GRADE_MIN_SECONDS * 1000)) return null;
  const smile = smileFor(smiles, nowMs, settleMs);
  if (!smile) return null;
  const link = futureLink(refr, settleMs, nowMs);
  if (!link || !(link.multiplier > 0)) return null;
  const tYears = movementYears(smile, nowMs, settleMs);
  if (!(tYears > 0)) return null;
  // the partner's futures price is live: no allowance for the age of a price read
  const band = Math.min(MAX_BAND, asset.basisBand + gapAllowance(refr, settleMs, nowMs));
  const rate = moneyRate ?? impliedRate(smile);
  const discount = Math.exp((-rate * (settleMs - nowMs)) / YEAR_MS);
  const swing = swingShare(smile, nowMs, settleMs);
  const center = forwardAt(refr, settleMs, nowMs) / link.multiplier;
  if (!(center > 0)) return null;
  const iv = atmIv(smile);
  const rowMove = iv * Math.sqrt(tYears);
  const reach = Math.min(TABLE_REACH_MAX, Math.max(TABLE_REACH_MIN, TABLE_REACH_MOVES * iv * Math.sqrt(movementYears(smile, Math.min(refr.read.atMs, nowMs), nowMs + (opts.aheadMs ?? TABLE_REACH_AHEAD_MS)))));
  // fine enough that a straight line between two entries is the curve: a quarter of the contract's own standard move
  const want = Math.ceil((2 * reach) / Math.max(1e-9, rowMove / 4)) + 1;
  // a set number of entries covers the same reach with wider steps: what that costs is measured below, not assumed away
  const set = opts.count !== undefined;
  const count = set ? Math.min(TABLE_MAX_POINTS, Math.max(TABLE_COUNT_MIN, Math.floor(opts.count as number))) : Math.min(TABLE_MAX_POINTS, Math.max(TABLE_MIN_POINTS, want % 2 === 0 ? want + 1 : want));
  const rawStep = (2 * reach * center) / (count - 1);
  const digits = decimalsFor(rawStep);
  const round = (v: number): number => Number(v.toFixed(digits));
  const step = round(rawStep);
  const from = round(center - (step * (count - 1)) / 2);
  const rows = new Map<string, TableRow>();
  // one point of the future is `multiplier` of the settlement value, which is what the slope of the fair price is taken against
  const offsetOf = (deltaPerUnit: number): number => Math.round(((-1000 * deltaPerUnit * link.multiplier) / asset.offset.dollarsPerUnit) * 1000) / 1000;
  // a caller that names its contracts is given each of them, however far from the money; otherwise the ones either side of it
  const only = opts.only;
  for (const r of only ? l.rows.filter((x) => only.has(x.ticker)) : nearRows(l, TABLE_ROWS_EACH_SIDE)) {
    if (!r.fair) continue;
    const row: TableRow = { fair: [], low: [], high: [], offset: [] };
    let any = false;
    for (let i = 0; i < count; i += 1) {
      const f = fairRow(smile, r, (from + i * step) * link.multiplier, tYears, band, discount, swing);
      // with the future there, the contract's level is past what a fair price can be worked from: none is given at that entry
      row.fair.push(f.beyond ? null : c2(f.p * 100));
      row.low.push(f.beyond ? null : c2(f.lo * 100));
      row.high.push(f.beyond ? null : c2(f.hi * 100));
      row.offset.push(f.beyond ? null : offsetOf(f.deltaPerUnit));
      if (!f.beyond) any = true;
    }
    if (!any) continue;
    if (set) {
      let worst = 0;
      for (let i = 0; i + 1 < count; i += 1) {
        if (row.fair[i] === null || row.fair[i + 1] === null) continue;
        const f = fairRow(smile, r, (from + (i + 0.5) * step) * link.multiplier, tYears, band, discount, swing);
        if (f.beyond) continue;
        const half = (a: Array<number | null>): number => ((a[i] as number) + (a[i + 1] as number)) / 2;
        worst = Math.max(worst, Math.abs(f.p * 100 - half(row.fair)), Math.abs(f.lo * 100 - half(row.low)), Math.abs(f.hi * 100 - half(row.high)));
      }
      // rounded up: the figure is a ceiling on what the straight line costs, and the band is moved out by all of it
      const err = Math.ceil(worst * 100 - 1e-9) / 100;
      row.readErrorCents = err;
      row.low = row.low.map((v) => (v === null ? null : c2(Math.max(0, v - err))));
      row.high = row.high.map((v) => (v === null ? null : c2(Math.min(100, v + err))));
    }
    rows.set(r.ticker, row);
  }
  if (!rows.size) return null;
  const secondsLeft = (settleMs - nowMs) / 1000;
  const validSec = Math.min(TABLE_VALID_MAX_SEC, Math.max(TABLE_VALID_MIN_SEC, Math.floor(secondsLeft / 60)));
  return { future: { symbol: link.symbol, name: link.name }, from, step, count, center: round(center), computedAt: new Date(nowMs).toISOString(), validUntil: new Date(nowMs + validSec * 1000).toISOString(), rows };
}

/** One ladder as a partner's engine is handed it: its contracts, and the table when there is one. */
export interface LadderFeed {
  type: "atticus.kalshi_ladder";
  version: 1;
  /** the reading the Kalshi prices are from */
  at: string;
  market: string;
  marketId: AssetId;
  event: string;
  title: string;
  settlesAt: string;
  secondsLeft: number;
  feeTheta: number;
  /** the price the fair prices in this message were set against, and when it printed; the table does not depend on it */
  reference: PartnerRow["reference"];
  graded: boolean;
  notGraded: string | null;
  /** how to read `table`, in one line */
  use: string;
  table: (Omit<LadderTable, "rows"> & { rows: number }) | null;
  rows: Array<
    Pick<PartnerRow, "ticker" | "label" | "kalshi" | "fair" | "clean" | "room" | "outside" | "offset"> & {
      kind: RowView["kind"];
      lower: number | null;
      upper: number | null;
      /** fair price, low end of the band and high end, in cents, at each futures price of `table`; null at an entry with no fair price; absent when this contract is not in the table */
      fairAt?: Array<number | null>;
      lowAt?: Array<number | null>;
      highAt?: Array<number | null>;
    }
  >;
}

export const TABLE_USE =
  "fairAt[i], lowAt[i] and highAt[i] are the fair price and its band, in cents, with table.future at table.from + i * table.step. Take your own live price of that future, read between the two nearest entries in a straight line, and use the result until table.validUntil. Outside the table, after validUntil, or where either entry is null, there is no fair price: ask again.";

function ladderOf(report: MacroReport, event: string): { a: MacroReport["assets"][number]; l: LadderView } | null {
  for (const a of report.assets) {
    const l = a.ladders.find((x) => x.event === event);
    if (l) return { a, l };
  }
  return null;
}

/**
 * One ladder for a partner, with its table as of `nowMs`. `reads` is what the reading was
 * graded on (the collector keeps it); without it the ladder is given with no table.
 */
export function ladderFeed(report: MacroReport, reads: Map<AssetId, AssetRead> | null, event: string, nowMs: number): LadderFeed | null {
  const hit = ladderOf(report, event);
  if (!hit) return null;
  const { a, l } = hit;
  const read = reads?.get(a.id);
  const graded = l.notGraded === null && l.noFair === null && l.rows.some((r) => r.fair);
  // A table is only handed over for a ladder that is graded: what is shown and not graded is not to be traded on.
  // The one exception is a ladder left ungraded because our own delayed price has fallen behind the market:
  // the table is read with the partner's live price, which is the cure for exactly that.
  const tabled = graded || (l.notGradedFor === "level" && l.noFair === null && l.rows.some((r) => r.fair));
  const goodUntilMs = readingGoodUntilMs(report);
  const made = tabled && read && nowMs <= goodUntilMs ? ladderTable(assetSpec(a.id), l, read.references.get(l.event) ?? null, smilesOf(read, l.event), nowMs, report.moneyRate?.perYear ?? null) : null;
  // a table does not outlive the reading it was worked from
  const table = made && Date.parse(made.validUntil) > goodUntilMs ? { ...made, validUntil: new Date(goodUntilMs).toISOString() } : made;
  const priced = l.rows.some((r) => r.fair);
  return {
    type: "atticus.kalshi_ladder",
    version: 1,
    at: report.at,
    market: a.name,
    marketId: a.id,
    event: l.event,
    title: l.title,
    settlesAt: l.settlesAt,
    secondsLeft: Math.max(0, Math.round((Date.parse(l.settlesAt) - nowMs) / 1000)),
    feeTheta: l.feeTheta,
    reference: referenceOf(l),
    graded,
    notGraded: graded ? null : partnerReason(l, priced),
    use: TABLE_USE,
    table: table ? { future: table.future, from: table.from, step: table.step, count: table.count, center: table.center, computedAt: table.computedAt, validUntil: table.validUntil, rows: table.rows.size } : null,
    rows: nearRows(l, TABLE_ROWS_EACH_SIDE).map((r) => {
      const p = partnerRowOf(report, a, l, r);
      const t = table?.rows.get(r.ticker);
      return { ticker: r.ticker, label: r.label, kind: r.kind, lower: r.lower ?? null, upper: r.upper ?? null, kalshi: p.kalshi, fair: p.fair, clean: p.clean, room: p.room, outside: p.outside, offset: p.offset, ...(t ? { fairAt: t.fair, lowAt: t.low, highAt: t.high } : {}) };
    }),
  };
}

/** Every ladder on the reading in one line each, and the rows outside their band: where a partner's engine starts. */
export interface IndexesFeed {
  type: "atticus.kalshi_ladders";
  version: 1;
  at: string;
  /** seconds between readings */
  everySec: number;
  /** this list is current until then; a new one is due every `everySec`. Past it, show nothing here as current */
  goodUntil: string;
  markets: Array<{ id: AssetId; name: string; price: { symbol: string; name: string; price: number; printedAt: string } | null }>;
  ladders: Array<{
    event: string;
    marketId: AssetId;
    title: string;
    tenor: string;
    settlesAt: string;
    secondsLeft: number;
    graded: boolean;
    notGraded: string | null;
    /** contracts with a fair price, how many of them have room for a resting order on both sides, and how many stand outside their band */
    priced: number;
    roomBothSides: number;
    outside: number;
    /** the cleanest contract on the ladder and its score out of 100; null when none is clean enough */
    cleanest: string | null;
    score: number | null;
    /** the typical width of Kalshi's own books near the money, cents */
    kalshiSpreadCents: number | null;
  }>;
  /** a price counts as outside its band from this many cents past it, after the fee: one rule for a ladder's count, a row's `outside` and the list */
  minPastBandCents: number;
  /** the rows outside their band, largest dollars at the size on the book first, OUTSIDE_LISTED at the most; `outsideTotal` is how many there are */
  outside: PartnerRow[];
  outsideTotal: number;
}

/** how many rows outside their band the list of ladders carries */
export const OUTSIDE_LISTED = 60;

export function indexesFeed(report: MacroReport): IndexesFeed {
  const listed = partnerOutside(report);
  return {
    type: "atticus.kalshi_ladders",
    version: 1,
    at: report.at,
    everySec: report.intervalSec,
    goodUntil: new Date(readingGoodUntilMs(report)).toISOString(),
    markets: report.assets.map((a) => ({ id: a.id, name: a.name, price: a.reference ? { symbol: a.reference.read.symbol, name: a.reference.read.name, price: a.reference.read.price, printedAt: new Date(a.reference.read.atMs).toISOString() } : null })),
    ladders: report.assets.flatMap((a) =>
      a.ladders.map((l) => {
        const priced = l.rows.filter((r) => r.fair).length;
        const graded = l.notGraded === null && l.noFair === null && priced > 0;
        return {
          event: l.event,
          marketId: a.id,
          title: l.title,
          tenor: l.tenor,
          settlesAt: l.settlesAt,
          secondsLeft: l.secondsLeft,
          graded,
          notGraded: graded ? null : partnerReason(l, priced > 0),
          priced,
          roomBothSides: l.roomBoth,
          outside: l.rows.filter((r) => outsideOf(r, report.minPastBandCents).length > 0).length,
          cleanest: l.cleanest,
          score: l.score,
          kalshiSpreadCents: l.spreadCents,
        };
      }),
    ),
    minPastBandCents: report.minPastBandCents,
    outside: listed.slice(0, OUTSIDE_LISTED),
    outsideTotal: listed.length,
  };
}

/** every market's id, for a feed's own index of what it can be asked */
export const FEED_MARKETS: readonly AssetId[] = ASSETS.map((a) => a.id);
