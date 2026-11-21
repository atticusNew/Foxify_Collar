/**
 * The replay of combos bought on Kalshi as one file that ships with the code:
 * kalshiCombosSeed/record.json. It is derived: scripts/sportsKalshiCombosBuild.ts reads a day of
 * Kalshi's public market data and writes it. The service only reads it.
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { COMBO_REPLAY_VERSION, type ComboReport } from "./combosReplay";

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
