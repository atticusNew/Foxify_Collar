/**
 * One reading as a report: every ladder graded, the Kalshi prices outside their fair band
 * after fees, and how long such prices have lasted. Pure arithmetic over what the collector
 * read; nothing here calls a venue.
 */

import { ASSETS, type AssetSpec } from "./contracts";
import { bandShare, fairRow, impliedRate, movementYears, smileFor, standoutOf, swingShare, type RowFair } from "./model";
import { forwardAt } from "./prices";
import type { AssetId, Episode, LadderRow, MacroLadder, MacroSmile, PriceRead, Reference, Side, Standout, Tenor } from "./types";

const YEAR_MS = 365 * 86_400_000;
/** a contract this close to its settlement is shown and not graded: its price is the last print, not a forecast */
export const GRADE_MIN_SECONDS = 300;
/** a price read older than this is shown and not graded against: the market has moved on, or is shut */
export const GRADE_MAX_PRICE_AGE_SEC = 1800;
/** a run of readings counts as an episode from this many */
export const EPISODE_MIN_CYCLES = 2;

export interface RowView extends LadderRow {
  fair: RowFair | null;
  buy: Standout | null;
  sell: Standout | null;
}

export interface LadderView {
  asset: AssetId;
  series: string;
  tenor: Tenor;
  event: string;
  title: string;
  settlesAt: string;
  secondsLeft: number;
  feeTheta: number;
  rule: string;
  exclusive: boolean;
  /** the price this ladder is graded against, as it was read; null when none was */
  read: PriceRead | null;
  /** the value expected at settlement; null when no price was read */
  forward: number | null;
  /** the expiry of the options the swing was taken from (ISO); null when no fair price is given */
  swingFrom: string | null;
  /** one standard move over the age of the price read plus the basis allowance, as a share of the price */
  band: number | null;
  /** the share the swing may be off by: more when the options read are for a different life than this ladder's */
  swingBand: number | null;
  /** cents of each dollar that the wait until settlement costs, at the rate the option prices imply; null when no fair price is given */
  moneyCostCents: number | null;
  /** why there is no fair price, when there is none and the reason is this ladder's own */
  noFair: string | null;
  /** why the fair prices are shown and nothing is graded against them, when that is so */
  notGraded: string | null;
  rows: RowView[];
}

export type OptionState =
  | { state: "none" }
  | { state: "read"; label: string; asOf: string; expiries: number; atmIv: number }
  | { state: "old"; label: string; asOf: string; hours: number }
  | { state: "failed"; label: string; detail: string };

export interface AssetView {
  id: AssetId;
  name: string;
  unit: string;
  decimals: number;
  settlesOn: string;
  basisNote: string;
  optionsWhat: string;
  offset: AssetSpec["offset"];
  /** the price most of its ladders are graded against; a ladder on another futures month has its own forward */
  reference: Reference | null;
  referenceAgeSec: number | null;
  options: OptionState;
  ladders: LadderView[];
  /** series that did not answer this cycle */
  failed: Array<{ series: string; detail: string }>;
}

export interface EpisodeSummary {
  /** episodes that ended in the last 24 hours */
  count: number;
  medianSeconds: number | null;
  longestSeconds: number | null;
  /** still going on this reading, two readings or more */
  open: number;
  latest: Episode[];
}

export interface MacroReport {
  at: string;
  intervalSec: number;
  collectingSince: string | null;
  /** null when no source of option quotes is connected */
  optionSource: { kind: string; label: string } | null;
  minPastBandCents: number;
  /** seconds past which a price read is not graded against */
  maxPriceAgeSec: number;
  assets: AssetView[];
  standouts: Standout[];
  episodes: EpisodeSummary;
  /** prices that did not answer this cycle */
  pricesFailed: Array<{ symbol: string; detail: string }>;
}

/** One ladder graded against its reference and the option swing. */
export function gradeLadder(asset: AssetSpec, ladder: MacroLadder, refr: Reference | null, smiles: MacroSmile[], nowMs: number, maxPriceAgeSec = GRADE_MAX_PRICE_AGE_SEC): LadderView {
  const settleMs = Date.parse(ladder.settlesAt);
  const secondsLeft = Math.max(0, Math.round((settleMs - nowMs) / 1000));
  const view: LadderView = {
    asset: ladder.asset,
    series: ladder.series,
    tenor: ladder.tenor,
    event: ladder.event,
    title: ladder.title,
    settlesAt: ladder.settlesAt,
    secondsLeft,
    feeTheta: ladder.feeTheta,
    rule: ladder.rule,
    exclusive: ladder.exclusive,
    read: refr?.read ?? null,
    forward: null,
    swingFrom: null,
    band: null,
    swingBand: null,
    moneyCostCents: null,
    noFair: null,
    notGraded: null,
    rows: ladder.rows.map((r) => ({ ...r, fair: null, buy: null, sell: null })),
  };
  if (!refr) {
    view.noFair = "No price for this market was read on this reading.";
    return view;
  }
  view.forward = forwardAt(refr, settleMs, nowMs);
  if (!smiles.length) return view;
  if (!(settleMs > nowMs)) return view;
  const smile = smileFor(smiles, nowMs, settleMs);
  if (!smile) {
    view.noFair = "No option expiry that was read has a life near this contract's own, so no fair price is given.";
    return view;
  }
  const tYears = movementYears(smile, nowMs, settleMs);
  const band = bandShare(asset, smile, refr.read.atMs, nowMs);
  const discount = Math.exp((-impliedRate(smile) * (settleMs - nowMs)) / YEAR_MS);
  view.swingFrom = new Date(smile.expiryMs).toISOString();
  const swing = swingShare(smile, nowMs, settleMs);
  view.band = band;
  view.swingBand = swing;
  view.moneyCostCents = (1 - discount) * 100;
  const ageSec = (nowMs - refr.read.atMs) / 1000;
  if (secondsLeft < GRADE_MIN_SECONDS) view.notGraded = "Within five minutes of settling: shown, not graded.";
  else if (ageSec > maxPriceAgeSec) view.notGraded = `The price this ladder is set against printed ${ageWords(ageSec)} ago. Past ${Math.round(maxPriceAgeSec / 60)} minutes a price is not graded against: the fair prices are as of that print.`;
  const grade = view.notGraded === null;
  for (const row of view.rows) {
    const fair = fairRow(smile, row, view.forward, tYears, band, discount, swing);
    // past the last option strike read there is nothing to build a fair price from
    if (fair.beyond) continue;
    row.fair = fair;
    row.buy = grade ? standoutOf(asset, ladder, row, fair, "buy") : null;
    row.sell = grade ? standoutOf(asset, ladder, row, fair, "sell") : null;
  }
  return view;
}

function ageWords(sec: number): string {
  if (sec < 5400) return `${Math.round(sec / 60)} minutes`;
  if (sec < 48 * 3600) return `${(sec / 3600).toFixed(1)} hours`;
  return `${(sec / 86400).toFixed(1)} days`;
}

/** The level a row sits at, for placing it against the forward. */
export function rowLevel(r: Pick<LadderRow, "kind" | "lower" | "upper">): number {
  if (r.kind === "range") return ((r.lower as number) + (r.upper as number)) / 2;
  return (r.kind === "above" ? r.lower : r.upper) as number;
}

/**
 * The rows of a ladder around the money: `each` rows either side of the row nearest the
 * forward. With no forward, the rows with both a bid and an offer. A row that stands out is
 * always kept.
 */
export function nearRows(l: LadderView, each: number): RowView[] {
  if (l.forward === null) {
    const quoted = l.rows.filter((r) => r.bidCents > 0 && r.askCents < 100);
    return (quoted.length ? quoted : l.rows).slice(0, each * 2 + 1);
  }
  let at = 0;
  for (let i = 1; i < l.rows.length; i += 1) {
    if (Math.abs(rowLevel(l.rows[i]) - l.forward) < Math.abs(rowLevel(l.rows[at]) - l.forward)) at = i;
  }
  return l.rows.filter((r, i) => Math.abs(i - at) <= each || r.buy !== null || r.sell !== null);
}

/** Every row outside its band by at least `minCents`, largest dollars at the size on the book first. */
export function standoutsOf(ladders: LadderView[], minCents: number): Standout[] {
  const out: Standout[] = [];
  for (const l of ladders) {
    for (const r of l.rows) {
      for (const s of [r.buy, r.sell]) if (s && s.pastBandCents >= minCents) out.push(s);
    }
  }
  return out.sort((a, b) => b.dollarsAtSize - a.dollarsAtSize || b.pastBandCents - a.pastBandCents);
}

/* ---- how long a price outside its band lasts ---- */

export interface OpenRun {
  ticker: string;
  asset: AssetId;
  label: string;
  side: Side;
  startMs: number;
  lastMs: number;
  cycles: number;
  peak: number;
  minQty: number;
}

export const runKey = (s: Pick<Standout, "ticker" | "side">): string => `${s.ticker}|${s.side}`;

export function episodeOf(r: OpenRun): Episode {
  return {
    ticker: r.ticker,
    asset: r.asset,
    label: r.label,
    side: r.side,
    startedAt: new Date(r.startMs).toISOString(),
    endedAt: new Date(r.lastMs).toISOString(),
    cycles: r.cycles,
    seconds: Math.round((r.lastMs - r.startMs) / 1000),
    peakPastBandCents: Math.round(r.peak * 100) / 100,
    minQty: r.minQty,
  };
}

/**
 * One reading's standouts against the runs still going. A run goes on while the same contract
 * stands out on the same side reading after reading; when it does not, the run ends and is
 * returned if it lasted EPISODE_MIN_CYCLES readings. `open` is changed in place.
 */
export function stepRuns(open: Map<string, OpenRun>, standouts: Standout[], atMs: number): Episode[] {
  const now = new Set<string>();
  for (const s of standouts) {
    const key = runKey(s);
    now.add(key);
    const run = open.get(key);
    if (run) {
      run.lastMs = atMs;
      run.cycles += 1;
      run.peak = Math.max(run.peak, s.pastBandCents);
      run.minQty = Math.min(run.minQty, s.qty);
    } else {
      open.set(key, { ticker: s.ticker, asset: s.asset, label: s.label, side: s.side, startMs: atMs, lastMs: atMs, cycles: 1, peak: s.pastBandCents, minQty: s.qty });
    }
  }
  const finished: Episode[] = [];
  for (const [key, run] of open) {
    if (now.has(key)) continue;
    open.delete(key);
    if (run.cycles >= EPISODE_MIN_CYCLES) finished.push(episodeOf(run));
  }
  return finished;
}

export function summariseEpisodes(finished: Episode[], open: Map<string, OpenRun>, nowMs: number): EpisodeSummary {
  const day = finished.filter((e) => nowMs - Date.parse(e.endedAt) <= 86_400_000);
  const secs = day.map((e) => e.seconds).sort((a, b) => a - b);
  return {
    count: day.length,
    medianSeconds: secs.length ? secs[Math.floor((secs.length - 1) / 2)] : null,
    longestSeconds: secs.length ? secs[secs.length - 1] : null,
    open: [...open.values()].filter((r) => r.cycles >= EPISODE_MIN_CYCLES).length,
    latest: [...day].sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt)).slice(0, 10),
  };
}

/* ---- the reading as a whole ---- */

export interface AssetRead {
  ladders: MacroLadder[];
  failed: Array<{ series: string; detail: string }>;
  /** by ladder event */
  references: Map<string, Reference | null>;
  smiles: MacroSmile[];
  options: OptionState;
}

/** The reference most of an asset's ladders share: the one of its soonest ladder that has one. */
function sharedReference(read: AssetRead): Reference | null {
  for (const l of read.ladders) {
    const r = read.references.get(l.event);
    if (r) return r;
  }
  return null;
}

export function buildMacroReport(input: {
  nowMs: number;
  intervalSec: number;
  collectingSince: string | null;
  optionSource: { kind: string; label: string } | null;
  minPastBandCents: number;
  maxPriceAgeSec?: number;
  reads: Map<AssetId, AssetRead>;
  pricesFailed: Array<{ symbol: string; detail: string }>;
  episodes: EpisodeSummary;
}): MacroReport {
  const assets: AssetView[] = [];
  for (const spec of ASSETS) {
    const read = input.reads.get(spec.id);
    if (!read) continue;
    const reference = sharedReference(read);
    assets.push({
      id: spec.id,
      name: spec.name,
      unit: spec.unit,
      decimals: spec.decimals,
      settlesOn: spec.settlesOn,
      basisNote: spec.basisNote,
      optionsWhat: spec.options.what,
      offset: spec.offset,
      reference,
      referenceAgeSec: reference ? Math.max(0, Math.round((input.nowMs - reference.read.atMs) / 1000)) : null,
      options: read.options,
      ladders: read.ladders.map((l) => gradeLadder(spec, l, read.references.get(l.event) ?? null, read.smiles, input.nowMs, input.maxPriceAgeSec)),
      failed: read.failed,
    });
  }
  return {
    at: new Date(input.nowMs).toISOString(),
    intervalSec: input.intervalSec,
    collectingSince: input.collectingSince,
    optionSource: input.optionSource,
    minPastBandCents: input.minPastBandCents,
    maxPriceAgeSec: input.maxPriceAgeSec ?? GRADE_MAX_PRICE_AGE_SEC,
    assets,
    standouts: standoutsOf(assets.flatMap((a) => a.ladders), input.minPastBandCents),
    episodes: input.episodes,
    pricesFailed: input.pricesFailed,
  };
}

/** What an engine is handed for one contract: the Kalshi price, the fair price, and the offset. Fields are only ever added. */
export interface RowPayload {
  type: "atticus.kalshi_fair";
  version: 1;
  at: string;
  market: string;
  ticker: string;
  event: string;
  label: string;
  settlesAt: string;
  kalshi: { bidCents: number; askCents: number; bidQty: number; askQty: number; feeTheta: number; fromOrderBook: boolean };
  reference: { symbol: string; name: string; price: number; printedAt: string; forward: number } | null;
  fair: { cents: number; bandLowCents: number; bandHighCents: number; swing: number; optionsExpiry: string | null; beyondStrikes: boolean } | null;
  outside: Array<Pick<Standout, "side" | "priceCents" | "qty" | "feeCents" | "pastBandCents" | "pastFairCents" | "dollarsAtSize">>;
  offset: { contract: string; dollarsPerUnit: number; per1000IfBought: number } | null;
}

export function rowPayload(report: MacroReport, ticker: string): RowPayload | null {
  for (const a of report.assets) {
    for (const l of a.ladders) {
      const r = l.rows.find((x) => x.ticker === ticker);
      if (!r) continue;
      const read = l.read;
      return {
        type: "atticus.kalshi_fair",
        version: 1,
        at: report.at,
        market: a.name,
        ticker: r.ticker,
        event: l.event,
        label: r.label,
        settlesAt: l.settlesAt,
        kalshi: { bidCents: r.bidCents, askCents: r.askCents, bidQty: r.bidQty, askQty: r.askQty, feeTheta: l.feeTheta, fromOrderBook: r.bookAtMs !== undefined },
        reference: read && l.forward !== null ? { symbol: read.symbol, name: read.name, price: read.price, printedAt: new Date(read.atMs).toISOString(), forward: l.forward } : null,
        fair: r.fair ? { cents: r.fair.p * 100, bandLowCents: r.fair.lo * 100, bandHighCents: r.fair.hi * 100, swing: r.fair.iv, optionsExpiry: l.swingFrom, beyondStrikes: r.fair.beyond } : null,
        outside: [r.buy, r.sell].flatMap((s) => (s ? [{ side: s.side, priceCents: s.priceCents, qty: s.qty, feeCents: s.feeCents, pastBandCents: s.pastBandCents, pastFairCents: s.pastFairCents, dollarsAtSize: s.dollarsAtSize }] : [])),
        offset: r.fair ? { contract: a.offset.name, dollarsPerUnit: a.offset.dollarsPerUnit, per1000IfBought: (-1000 * r.fair.deltaPerUnit) / a.offset.dollarsPerUnit } : null,
      };
    }
  }
  return null;
}
