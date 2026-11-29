/**
 * The price of each market the Kalshi contracts are graded against.
 *
 * Read from Yahoo Finance's public chart data, one request per symbol, under this program's
 * own name. What that source is: the cash indexes as they print in New York hours, and CME,
 * COMEX and NYMEX futures delayed by about ten minutes. Each read carries the time the price
 * printed, so the page can say how old it is and widen its fair band by that much. It is a
 * free source good for a first look, not a licensed feed: a trading desk's own feed replaces
 * it by answering the same question (a price and the time it printed).
 *
 * What was tried and left out on 29 November 2026: CME's own site refuses programs by its
 * terms, and Pyth's prices (the source Kalshi names for gold) need a key we do not hold.
 */

import { assetSpec, etParts, quarterlyFutures, ruleMonthSymbol, type AssetSpec } from "./contracts";
import type { AssetId, MacroLadder, PriceRead, Reference } from "./types";

export const READER_NAME = "atticus-index-read/1.0 (+https://atticustrade.com)";
const DEFAULT_BASE = "https://query1.finance.yahoo.com";
const YEAR_MS = 365 * 86_400_000;

export function pricesBase(env: NodeJS.ProcessEnv = process.env): string {
  return (env.MACRO_PRICES_BASE || DEFAULT_BASE).replace(/\/$/, "");
}

export interface ReadOptions {
  fetchImpl?: typeof fetch;
  clock?: () => number;
  timeoutMs?: number;
  base?: string;
}

/** One symbol's last price and the time it printed. Throws in plain words when the source gives neither. */
export async function readPrice(symbol: string, name: string, opts: ReadOptions = {}): Promise<PriceRead> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const clock = opts.clock ?? Date.now;
  const url = `${opts.base ?? pricesBase()}/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  const res = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": READER_NAME }, signal: AbortSignal.timeout(opts.timeoutMs ?? 8000) });
  if (!res.ok) throw new Error(`${symbol}: the price source answered ${res.status}`);
  const data = (await res.json()) as { chart?: { result?: Array<{ meta?: { regularMarketPrice?: number; regularMarketTime?: number } }> } };
  const meta = data.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  const atMs = Number(meta?.regularMarketTime) * 1000;
  if (!(price > 0) || !(atMs > 0)) throw new Error(`${symbol}: the price source gave no price`);
  return { symbol, name, price, atMs, fetchedAtMs: clock() };
}

/** Reads made once a cycle and shared between the ladders that need the same symbol. */
export class PriceBook {
  private readonly reads = new Map<string, Promise<PriceRead | null>>();
  readonly failed: Array<{ symbol: string; detail: string }> = [];

  constructor(private readonly opts: ReadOptions = {}) {}

  get(symbol: string, name: string): Promise<PriceRead | null> {
    let p = this.reads.get(symbol);
    if (!p) {
      p = readPrice(symbol, name, this.opts).catch((err) => {
        this.failed.push({ symbol, detail: (err as Error).message.slice(0, 120) });
        return null;
      });
      this.reads.set(symbol, p);
    }
    return p;
  }
}

/** how recently the cash index must have printed to be taken as live */
const CASH_LIVE_MS = 20 * 60_000;

/**
 * The cash index is the price to use only while it is being calculated: a weekday between
 * 9:30 AM and 4 PM in New York, and printed within the last 20 minutes (so a holiday or an
 * early close falls back to the futures on its own).
 */
export function cashIsLive(cash: PriceRead, nowMs: number): boolean {
  const t = etParts(nowMs);
  const minutes = t.hh * 60 + t.mm;
  return t.dow >= 1 && t.dow <= 5 && minutes >= 9 * 60 + 30 && minutes < 16 * 60 && nowMs - cash.atMs <= CASH_LIVE_MS;
}

/**
 * The price a ladder is graded against.
 *
 *   index     the cash index while New York is open and it is printing; otherwise the near
 *             future. Either way the financing between the two nearest
 *             futures months says how the forward grows with time, so the index value expected
 *             at a contract's own settlement can be worked out from whichever was read.
 *   future    one futures symbol for every ladder (gold).
 *   ruleMonth the futures month the ladder's own rule names (oil).
 *
 * Null when nothing usable was read.
 */
export async function referenceFor(asset: AssetSpec, ladder: MacroLadder | null, book: PriceBook, nowMs: number): Promise<Reference | null> {
  const ref = asset.reference;
  if (ref.kind === "future") {
    const read = await book.get(ref.symbol, ref.name);
    if (!read) return null;
    return { asset: asset.id, read, what: `the ${ref.name}`, carryPerYear: 0, carryNote: "No carry is applied: the future read is the thing the ladders are graded against.", reads: [read] };
  }
  if (ref.kind === "ruleMonth") {
    const month = ladder ? ruleMonthSymbol(ref.root, ref.suffix, ladder.rule) : null;
    if (!month) return null;
    const read = await book.get(month.symbol, `${ref.name}, ${month.label}`);
    if (!read) return null;
    return { asset: asset.id, read, what: `the ${ref.name} for ${month.label}, the month the contract's rule names`, carryPerYear: 0, carryNote: "No carry is applied: the contract settles on this future's own settlement price.", reads: [read] };
  }
  const months = quarterlyFutures(ref.futuresRoot, ref.futuresSuffix, nowMs, 2);
  const [cash, near, far] = await Promise.all([
    book.get(ref.cash, ref.cashName),
    months[0] ? book.get(months[0].symbol, `${ref.futuresName}, ${months[0].label}`) : Promise.resolve(null),
    months[1] ? book.get(months[1].symbol, `${ref.futuresName}, ${months[1].label}`) : Promise.resolve(null),
  ]);
  const reads = [cash, near, far].filter((r): r is PriceRead => r !== null);
  let carryPerYear = 0;
  let carryNote = "The financing between two futures months could not be read this cycle, so no carry is applied.";
  if (near && far && months[0] && months[1]) {
    const years = (months[1].expiryMs - months[0].expiryMs) / YEAR_MS;
    const g = Math.log(far.price / near.price) / years;
    // a carry outside plus or minus 15% a year is a bad print, not a financing rate
    if (Number.isFinite(g) && Math.abs(g) < 0.15) {
      carryPerYear = g;
      carryNote = `Carry ${(g * 100).toFixed(2)}% a year, measured between the ${months[0].label} and ${months[1].label} futures.`;
    }
  }
  if (cash && (!near || cashIsLive(cash, nowMs))) {
    return { asset: asset.id, read: cash, what: `the ${ref.cashName} itself`, carryPerYear, carryNote, reads };
  }
  if (near && months[0]) {
    return { asset: asset.id, read: near, what: `the ${ref.futuresName} for ${months[0].label}, with the index out of hours`, carryPerYear, carryNote, reads };
  }
  if (cash) return { asset: asset.id, read: cash, what: `the ${ref.cashName} itself`, carryPerYear, carryNote, reads };
  return null;
}

/**
 * The value expected at `settleMs`, from the reference.
 *
 * A cash index read at its own print time grows at the carry until settlement. A future is
 * already the value expected at its own expiry, so it is moved by the carry over the time
 * between its expiry and the contract's settlement (backwards when the contract settles
 * first). With no carry measured the read itself is the forward.
 */
export function forwardAt(refr: Reference, settleMs: number, nowMs: number): number {
  const asset = assetSpec(refr.asset as AssetId);
  if (asset.reference.kind !== "index" || refr.carryPerYear === 0) return refr.read.price;
  if (refr.read.symbol === asset.reference.cash) {
    return refr.read.price * Math.exp((refr.carryPerYear * Math.max(0, settleMs - nowMs)) / YEAR_MS);
  }
  const month = quarterlyFutures(asset.reference.futuresRoot, asset.reference.futuresSuffix, nowMs, 2).find((m) => m.symbol === refr.read.symbol);
  if (!month) return refr.read.price;
  return refr.read.price * Math.exp((refr.carryPerYear * (settleMs - month.expiryMs)) / YEAR_MS);
}
