/**
 * Kalshi's ladders on the stock indexes, gold and oil, from its public market listing.
 *
 * One request per series returns every open contract with its best bid, best offer and the
 * size at each. Kalshi serves that listing through a cache of up to 15 seconds, so a price
 * taken from it is a first read: the collector reads the live order book of a contract before
 * it says the price stands outside its fair band.
 *
 * Public endpoints, GET only.
 */

import { dollarsToCentsExact, fetchFeeTheta, fetchOpenMarkets, type RawMarket } from "../kalshiLadders";
import type { AssetSpec, SeriesSpec } from "./contracts";
import type { LadderRow, MacroLadder } from "./types";

export interface RawMacroMarket extends RawMarket {
  title?: string;
  subtitle?: string;
  rules_primary?: string;
  yes_bid_size_fp?: string | number;
  yes_ask_size_fp?: string | number;
  volume_24h_fp?: string | number;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const strike = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** One listed contract as a ladder row; null when its level cannot be read. */
export function rowFromMarket(m: RawMacroMarket): LadderRow | null {
  const type = String(m.strike_type ?? "");
  const floor = strike(m.floor_strike);
  const cap = strike(m.cap_strike);
  let kind: LadderRow["kind"];
  let lower: number | undefined;
  let upper: number | undefined;
  if (type === "between" && floor !== undefined && cap !== undefined && cap > floor) {
    kind = "range";
    lower = floor;
    upper = cap;
  } else if ((type === "greater" || type === "greater_or_equal") && floor !== undefined) {
    kind = "above";
    lower = floor;
  } else if ((type === "less" || type === "less_or_equal") && cap !== undefined) {
    kind = "below";
    upper = cap;
  } else {
    return null;
  }
  const bid = dollarsToCentsExact(m.yes_bid_dollars);
  const ask = dollarsToCentsExact(m.yes_ask_dollars);
  return {
    ticker: m.ticker,
    kind,
    lower,
    upper,
    label: String(m.yes_sub_title || m.subtitle || m.ticker),
    bidCents: bid > 0 && bid < 100 ? bid : 0,
    askCents: ask > 0 && ask < 100 ? ask : 100,
    bidQty: bid > 0 ? num(m.yes_bid_size_fp) : 0,
    askQty: ask > 0 && ask < 100 ? num(m.yes_ask_size_fp) : 0,
    volume24h: num(m.volume_24h_fp),
    openInterest: num(m.open_interest_fp),
  };
}

const rowOrder = (r: LadderRow): number => (r.kind === "below" ? -Infinity : (r.lower as number));

/**
 * Kalshi writes a bracket as 6,400 to 6,599.99 and the next as 6,600 to 6,799.99. The value
 * that settles them has two decimals, so the two meet at 6,600: a bracket's top is moved to
 * the next bracket's bottom when the two are a cent or so apart, and the brackets of one
 * ladder then cover every value once.
 */
export function joinBrackets(rows: LadderRow[]): void {
  const edges = rows.flatMap((r) => (r.kind !== "below" && r.lower !== undefined ? [r.lower] : [])).sort((a, b) => a - b);
  for (const r of rows) {
    if (r.kind !== "range" || r.upper === undefined) continue;
    const next = edges.find((e) => e > (r.upper as number) - 1e-9);
    if (next !== undefined && next - r.upper <= Math.max(0.011, r.upper * 1e-5)) r.upper = next;
  }
}

/** The open contracts of one series, grouped into one ladder per event, soonest first. */
export function laddersFromMarkets(asset: AssetSpec, series: SeriesSpec, markets: RawMacroMarket[], feeTheta: number, nowMs: number): MacroLadder[] {
  const byEvent = new Map<string, RawMacroMarket[]>();
  for (const m of markets) {
    if (m.status && m.status !== "active" && m.status !== "open") continue;
    const closes = Date.parse(m.close_time);
    if (!Number.isFinite(closes) || closes <= nowMs) continue;
    const list = byEvent.get(m.event_ticker) ?? [];
    list.push(m);
    byEvent.set(m.event_ticker, list);
  }
  const out: MacroLadder[] = [];
  for (const [event, list] of byEvent) {
    const rows = list.flatMap((m) => rowFromMarket(m) ?? []).sort((a, b) => rowOrder(a) - rowOrder(b));
    if (!rows.length) continue;
    joinBrackets(rows);
    const first = list[0];
    out.push({
      asset: asset.id,
      series: series.ticker,
      tenor: series.tenor,
      event,
      title: String(first.title ?? event),
      settlesAt: new Date(Date.parse(first.close_time)).toISOString(),
      feeTheta,
      rule: String(first.rules_primary ?? ""),
      exclusive: rows.some((r) => r.kind === "range"),
      rows,
    });
  }
  return out.sort((a, b) => Date.parse(a.settlesAt) - Date.parse(b.settlesAt));
}

/** Fees change rarely: one read per series an hour. */
export class FeeCache {
  private readonly held = new Map<string, { at: number; theta: number }>();

  async theta(series: string, fetchImpl: typeof fetch, nowMs: number): Promise<number> {
    const hit = this.held.get(series);
    if (hit && nowMs - hit.at < 3_600_000) return hit.theta;
    try {
      const theta = await fetchFeeTheta(series, fetchImpl);
      this.held.set(series, { at: nowMs, theta });
      return theta;
    } catch (err) {
      // the last value read, or Kalshi's standard 7%, when the fee read fails: the ladder is still shown
      if (hit) return hit.theta;
      return 0.07;
    }
  }
}

/** Every open ladder of one market. A series that fails is named in `failed`; the others still show. */
export async function readAssetLadders(
  asset: AssetSpec,
  opts: { fetchImpl?: typeof fetch; fees: FeeCache; nowMs: number },
): Promise<{ ladders: MacroLadder[]; failed: Array<{ series: string; detail: string }> }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const ladders: MacroLadder[] = [];
  const failed: Array<{ series: string; detail: string }> = [];
  await Promise.all(
    asset.series.map(async (s) => {
      try {
        const [markets, theta] = await Promise.all([fetchOpenMarkets(s.ticker, fetchImpl) as Promise<RawMacroMarket[]>, opts.fees.theta(s.ticker, fetchImpl, opts.nowMs)]);
        ladders.push(...laddersFromMarkets(asset, s, markets, theta, opts.nowMs));
      } catch (err) {
        failed.push({ series: s.ticker, detail: (err as Error).message.slice(0, 120) });
      }
    }),
  );
  ladders.sort((a, b) => Date.parse(a.settlesAt) - Date.parse(b.settlesAt) || a.series.localeCompare(b.series));
  return { ladders, failed };
}
