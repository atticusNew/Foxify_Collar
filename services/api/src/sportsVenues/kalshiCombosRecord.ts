/**
 * The replay of combos bought on Kalshi as one file that ships with the code:
 * kalshiCombosSeed/record.json. It is derived: scripts/sportsKalshiCombosBuild.ts reads a day of
 * Kalshi's public market data and writes it. The service only reads it.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PAYOUT } from "./lockMath";
import { COMBO_REPLAY_VERSION, comboGroup, type ComboData, type ComboFacts, type ComboGroup, type ComboReport, type ComboTally } from "./combosReplay";

/** Every combo of the exchange over some hours, counted from the trade feed: nothing sampled. */
export interface KalshiComboTotals {
  /** trades of the whole exchange, and those on combos */
  trades: number;
  comboTrades: number;
  /** takers' purchases of combos (the fills of one microsecond on one combo are one), their contracts (hundredths) and what was paid before fees (micro-dollars) */
  purchases: number;
  buyQty: number;
  buyMicro: number;
  /** takers' sales of combos, the same way */
  sales: number;
  sellQty: number;
  sellMicro: number;
}

/**
 * The combo of the sample with the most purchases, and the sample's figures with it left out.
 * Most combos are bought once or twice; a few are bought by thousands. A sample of one combo in
 * ten holds such a combo at ten times its weight or not at all, so the page says how far its
 * figures lean on the one it holds.
 */
export interface KalshiMostBought {
  /** its picks by name, a pick taken against marked so */
  picks: string[];
  group: ComboGroup;
  /** its tickets among those counted, and what was paid for them (micro-dollars) */
  tickets: number;
  stake: number;
  /** what it settled at, hundredths of a cent; null when it has not */
  value: number | null;
  without: { all: ComboFacts; same: ComboFacts; apartAll: ComboFacts; apart: ComboTally };
}

/** The most-bought combo of a day as handed to the replay; null when no combo has a purchase or none of its tickets is counted. */
export function kalshiMostBought(data: ComboData, report: ComboReport, replay: (d: ComboData) => ComboReport): KalshiMostBought | null {
  let ticker = "";
  let most = 0;
  for (const [symbol, fills] of data.trades) {
    const buys = fills.reduce((n, f) => n + (f.sell ? 0 : 1), 0);
    if (buys > most || (buys === most && buys > 0 && symbol < ticker)) {
      ticker = symbol;
      most = buys;
    }
  }
  const legs = data.combos.get(ticker);
  if (!legs) return null;
  const combos = new Map(data.combos);
  const trades = new Map(data.trades);
  combos.delete(ticker);
  trades.delete(ticker);
  const rest = replay({ ...data, combos, trades });
  const tickets = report.all.n - rest.all.n;
  if (tickets <= 0) return null;
  return {
    picks: legs.map((l) => `${l.sell ? "against " : ""}${data.names.get(l.symbol)?.name ?? l.symbol}`),
    group: comboGroup(legs, data.names),
    tickets,
    stake: report.all.stake - rest.all.stake,
    value: data.settled.get(ticker)?.value ?? null,
    without: { all: rest.all, same: rest.same, apartAll: rest.apartAll, apart: rest.apart },
  };
}

/**
 * How the picks did against their prices: each pick counted once for every purchase of a combo
 * that holds it, priced at the middle of its bid and offer when purchases began to be counted,
 * a pick taken against at a dollar less that. `implied` and `won` are sums over `picks`, so
 * implied / picks is the share the prices expected to come in and won / picks the share that
 * did. A day the favourites come in pays combo holders far more than they paid, and a day
 * they lose pays them far less: the page says which kind of day it reads.
 */
export interface KalshiPicksCameIn {
  picks: number;
  implied: number;
  won: number;
}

export function kalshiPicksCameIn(data: ComboData, atMs: number): KalshiPicksCameIn {
  const out: KalshiPicksCameIn = { picks: 0, implied: 0, won: 0 };
  let r = data.readings.findIndex((t) => t >= atMs);
  if (r < 0) r = data.readings.length - 1;
  const priced = new Map<string, number | null>();
  const priceOf = (symbol: string): number | null => {
    let p = priced.get(symbol);
    if (p !== undefined) return p;
    p = null;
    const ticks = data.ticks.get(symbol);
    const settled = data.settled.get(symbol);
    if (ticks && settled && settled.atMs >= atMs && (settled.value === 0 || settled.value === PAYOUT)) {
      let i = -1;
      while (i + 1 < ticks.at.length && ticks.at[i + 1] <= r) i += 1;
      if (i >= 0 && ticks.bid[i] > 0 && ticks.ask[i] > 0) p = (ticks.bid[i] + ticks.ask[i]) / 2 / PAYOUT;
    }
    priced.set(symbol, p);
    return p;
  };
  for (const [combo, fills] of data.trades) {
    const buys = fills.reduce((n, f) => n + (f.sell ? 0 : 1), 0);
    if (!buys) continue;
    for (const leg of data.combos.get(combo) ?? []) {
      const p = priceOf(leg.symbol);
      if (p === null) continue;
      const came = data.settled.get(leg.symbol)?.value === PAYOUT;
      out.picks += buys;
      out.implied += buys * (leg.sell ? 1 - p : p);
      out.won += leg.sell === came ? 0 : buys;
    }
  }
  return out;
}

export interface KalshiComboRecord extends ComboReport {
  venue: "kalshi";
  /** purchases are counted from here to here */
  buyFromMs: number;
  buyToMs: number;
  /** one combo in this many was followed, chosen by a hash of its ticker */
  oneIn: number;
  /** every combo of the exchange in the hours purchases are counted, and in the hours read after them */
  day: KalshiComboTotals;
  after: KalshiComboTotals;
  /** the sample's most-bought combo, and the figures without it */
  most: KalshiMostBought | null;
  /** how the picks did against their prices at the start of the day */
  cameIn: KalshiPicksCameIn | null;
}

export const KALSHI_COMBO_RECORD_PATH = fileURLToPath(new URL("./kalshiCombosSeed/record.json", import.meta.url));

/** The shipped record; null when the file is not there, is not JSON or is of another version. */
export function loadKalshiComboRecord(path: string = KALSHI_COMBO_RECORD_PATH): KalshiComboRecord | null {
  if (!existsSync(path)) return null;
  try {
    const r = JSON.parse(readFileSync(path, "utf8")) as KalshiComboRecord;
    return r && r.v === COMBO_REPLAY_VERSION && r.venue === "kalshi" && typeof r.all?.n === "number" && r.oneIn >= 1 ? r : null;
  } catch {
    return null;
  }
}
