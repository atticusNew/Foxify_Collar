/**
 * The sheet: the cleanest contracts on the reading, each with a short table, in one answer.
 *
 * The ladder call (feed.ts) hands over a whole ladder with a table fine enough that a straight
 * line between two entries is the curve: up to 81 entries for each of up to 41 contracts. That
 * is right for software and too much for hardware that holds a few rows a contract. The sheet
 * is the other end of the same trade: a set number of contracts, each with a set number of
 * entries, picked and laid out here so the platform does no picking of its own.
 *
 *   WHICH CONTRACTS   those on graded ladders with the highest clean score (report.ts), no more
 *                     than a few from one ladder, so ten contracts are not ten neighbours on
 *                     one hour. Only contracts clean enough to be handed to an engine at all
 *                     (CLEAN_MIN_PICK). When fewer qualify, fewer are given and the answer says
 *                     why. A short sheet is the reading; it is not padded.
 *   HOW MANY ENTRIES  the number asked for. Fewer entries over the same reach are wider apart,
 *                     and a straight line between two of them is then not quite the curve. How
 *                     far off it can be is measured for each contract, half way between each
 *                     pair of entries, and given as `readErrorCents`. The low and high ends in
 *                     the table are already moved out by it, so a band read off the table still
 *                     holds the band. Ask for more entries and the figure shrinks.
 *   THE REACH         a table here is good for a minute at the most, so it reaches as far as
 *                     the future goes in two, on top of the age of our own price. The ladder
 *                     call reaches a quarter hour and needs its 81 entries for it.
 *   THE OFFSET        at each entry, the offset futures to hold against 1,000 contracts bought.
 *   THE STOP RULES    ours, said once for the sheet, and the platform's own stop numbers for
 *                     each contract, blank until they are given (rules.ts).
 *
 * The two counts are not fixed here. They are settings with a default of ten, and the call
 * takes its own: `contracts`, `rows` and `perLadder` in the address.
 */

import { ASSETS, assetSpec } from "./contracts";
import { TABLE_COUNT_MIN, TABLE_MAX_POINTS, TABLE_VALID_MAX_SEC, ladderTable, partnerRow, readingGoodUntilMs, type LadderTable, type PartnerRow, type TableRow } from "./feed";
import { CLEAN_MIN_PICK, smilesOf, type AssetRead, type LadderView, type MacroReport, type RowView } from "./report";
import { KillBook, STANDING_RULES, type KillNumbers } from "./rules";
import type { AssetId, Tenor } from "./types";

export interface SheetAsk {
  /** contracts on the sheet */
  contracts: number;
  /** entries in each contract's table */
  rows: number;
  /** contracts taken from one ladder at the most */
  perLadder: number;
  /** the markets to rank among, and the kinds of contract; null is every one */
  markets: AssetId[] | null;
  kinds: Tenor[] | null;
  /** only contracts settling within this many minutes; null is any time */
  withinMin: number | null;
}

/** how far out `within` may reach, minutes: a week */
export const SHEET_WITHIN_MAX = 7 * 1440;

export const SHEET_LIMITS = {
  contracts: { fallback: 10, min: 1, max: 40 },
  rows: { fallback: 10, min: TABLE_COUNT_MIN, max: TABLE_MAX_POINTS },
  perLadder: { fallback: 3, min: 1, max: 40 },
} as const;

/**
 * What the sheet carries when a call does not say: the S&P 500 and Nasdaq 100 contracts that
 * settle in 15 minutes or on the hour, in their final hour. That is where the contracts trade
 * and where a fast price matters (most of an hourly ladder's volume is in its last hour); a
 * year-end contract scores clean because its book is tight, and nothing happens on it for a
 * fast engine to be first to. Any other set is one call away: markets, kinds and within.
 */
export const SHEET_DEFAULT: SheetAsk = { contracts: SHEET_LIMITS.contracts.fallback, rows: SHEET_LIMITS.rows.fallback, perLadder: SHEET_LIMITS.perLadder.fallback, markets: ["sp500", "nasdaq100"], kinds: ["fifteen", "hourly"], withinMin: 60 };
/** every market, every kind, any time left: the sheet as it was before it was pointed at the final hour */
export const SHEET_EVERYTHING: SheetAsk = { ...SHEET_DEFAULT, markets: null, kinds: null, withinMin: null };

export const SHEET_KINDS: readonly Tenor[] = ["fifteen", "hourly", "daily", "weekly", "monthly", "yearly"];
const SHEET_MARKETS: readonly AssetId[] = ASSETS.map((a) => a.id);
type CountField = "contracts" | "rows" | "perLadder";

/** a sheet's table reaches as far past now as the future goes in twice the longest a table holds */
export const SHEET_AHEAD_MS = 2 * TABLE_VALID_MAX_SEC * 1000;

const ASK_WORDS: Record<CountField, string> = { contracts: "contracts on the sheet", rows: "entries in a table", perLadder: "contracts from one ladder" };

/** A whole number inside its limits, or why it is not one. `raw` null or empty is the fallback given. */
function askNumber(field: CountField, raw: string | null | undefined, fallback: number): number | string {
  if (raw === null || raw === undefined || raw.trim() === "") return fallback;
  const { min, max } = SHEET_LIMITS[field];
  if (!/^[0-9]+$/.test(raw.trim())) return `${field}: a whole number from ${min} to ${max} (${ASK_WORDS[field]})`;
  const n = Number(raw.trim());
  return n >= min && n <= max ? n : `${field}: from ${min} to ${max} (${ASK_WORDS[field]}); ${n} was asked for`;
}

/**
 * A list of names out of the ones there are, in their own order with none twice, or why it is
 * not one. `raw` null or empty is the fallback given; `all` is every one.
 */
function askList<T extends string>(field: "markets" | "kinds", raw: string | null | undefined, known: readonly T[], fallback: T[] | null): T[] | null | string {
  if (raw === null || raw === undefined || raw.trim() === "") return fallback;
  const names = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (names.length === 1 && names[0] === "all") return null;
  const lower = new Map(known.map((k) => [k.toLowerCase(), k] as const));
  // what was written is not said back: it is a caller's text, and the answer says what can be asked
  if (!names.length || names.some((n) => !lower.has(n))) return `${field}: one or more of ${known.join(", ")}, with commas between, or all`;
  const picked = new Set(names.map((n) => lower.get(n) as T));
  return picked.size === known.length ? null : known.filter((k) => picked.has(k));
}

/** Minutes a contract may have left, or null for any time. `raw` null or empty is the fallback given; `any` is no limit. A string is why it cannot be read. */
function askWithin(raw: string | null | undefined, fallback: number | null): number | null | string {
  if (raw === null || raw === undefined || raw.trim() === "") return fallback;
  const text = raw.trim().toLowerCase();
  if (text === "any" || text === "all") return null;
  const n = Number(text);
  return /^[0-9]+$/.test(text) && n >= 1 && n <= SHEET_WITHIN_MAX ? n : `within: a whole number of minutes from 1 to ${SHEET_WITHIN_MAX} (contracts settling within that long), or any`;
}

/** What a call asks for, read off its address over the service's own defaults. A string is why it cannot be read. */
export function sheetAsk(params: URLSearchParams, defaults: SheetAsk = SHEET_DEFAULT): SheetAsk | string {
  const out = { ...defaults };
  for (const field of ["contracts", "rows", "perLadder"] as const) {
    const got = askNumber(field, params.get(field), defaults[field]);
    if (typeof got === "string") return got;
    out[field] = got;
  }
  const markets = askList("markets", params.get("markets"), SHEET_MARKETS, defaults.markets);
  if (typeof markets === "string") return markets;
  const kinds = askList("kinds", params.get("kinds"), SHEET_KINDS, defaults.kinds);
  if (typeof kinds === "string") return kinds;
  const withinMin = askWithin(params.get("within"), defaults.withinMin);
  if (typeof withinMin === "string") return withinMin;
  return { ...out, markets, kinds, withinMin };
}

const KIND_WORDS: Record<Tenor, string> = { fifteen: "15 minute", hourly: "hourly", daily: "daily", weekly: "weekly", monthly: "monthly", yearly: "year-end" };
const listWords = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** What a sheet is pointed at, in words: its markets, its kinds of contract and how long they may have left. */
export function sheetWords(ask: Pick<SheetAsk, "markets" | "kinds" | "withinMin">): string {
  const markets = ask.markets ? listWords(ask.markets.map((id) => ASSETS.find((a) => a.id === id)?.name ?? id)) : "every market";
  const kinds = ask.kinds ? `${listWords(ask.kinds.map((k) => KIND_WORDS[k]))} contracts` : "every kind of contract";
  return `${markets}, ${kinds}${ask.withinMin === null ? "" : `, settling within ${ask.withinMin} minutes`}`;
}

/** one sheet's asking as a key: the same asking is the same key */
export const sheetKey = (ask: SheetAsk): string => `${ask.contracts}|${ask.rows}|${ask.perLadder}|${ask.markets?.join(",") ?? "all"}|${ask.kinds?.join(",") ?? "all"}|${ask.withinMin ?? "any"}`;

/** The service's own defaults as the environment sets them; a setting that cannot be read is named and the fallback stands. */
export function sheetDefaultsFromEnv(env: NodeJS.ProcessEnv): { ask: SheetAsk; problems: string[] } {
  const problems: string[] = [];
  const ask = { ...SHEET_DEFAULT };
  for (const [field, name] of [["contracts", "MACRO_SHEET_CONTRACTS"], ["rows", "MACRO_SHEET_ROWS"], ["perLadder", "MACRO_SHEET_PER_LADDER"]] as const) {
    const got = askNumber(field, env[name], SHEET_DEFAULT[field]);
    if (typeof got === "string") problems.push(`${name} is not ${got.slice(field.length + 2)}: ${SHEET_DEFAULT[field]} is used`);
    else ask[field] = got;
  }
  const markets = askList("markets", env.MACRO_SHEET_MARKETS, SHEET_MARKETS, SHEET_DEFAULT.markets);
  if (typeof markets === "string") problems.push(`MACRO_SHEET_MARKETS is not ${markets.slice("markets: ".length)}: ${SHEET_DEFAULT.markets?.join(", ") ?? "every market"} is used`);
  else ask.markets = markets;
  const kinds = askList("kinds", env.MACRO_SHEET_KINDS, SHEET_KINDS, SHEET_DEFAULT.kinds);
  if (typeof kinds === "string") problems.push(`MACRO_SHEET_KINDS is not ${kinds.slice("kinds: ".length)}: ${SHEET_DEFAULT.kinds?.join(", ") ?? "every kind"} is used`);
  else ask.kinds = kinds;
  const withinMin = askWithin(env.MACRO_SHEET_WITHIN_MIN, SHEET_DEFAULT.withinMin);
  if (typeof withinMin === "string") problems.push(`MACRO_SHEET_WITHIN_MIN is not ${withinMin.slice("within: ".length)}: ${SHEET_DEFAULT.withinMin ?? "any"} is used`);
  else ask.withinMin = withinMin;
  return { ask, problems };
}

export interface SheetContract extends Pick<PartnerRow, "ticker" | "event" | "market" | "label" | "settlesAt" | "kalshi" | "fair" | "clean" | "room" | "outside" | "offset"> {
  /** 1 is the cleanest */
  rank: number;
  marketId: AssetId;
  series: string;
  tenor: Tenor;
  kind: RowView["kind"];
  lower: number | null;
  upper: number | null;
  secondsLeft: number;
  table: Omit<LadderTable, "rows"> & { readErrorCents: number };
  /** fair price, low end of the band and high end, cents, at each futures price of `table`; null at an entry with no fair price */
  fairAt: TableRow["fair"];
  lowAt: TableRow["low"];
  highAt: TableRow["high"];
  /** the offset futures to hold against 1,000 contracts bought, at each futures price of `table`; under 0 is sold */
  offsetAt: TableRow["offset"];
  /** the platform's own stop numbers for this kind of contract; `set` is false while any is blank */
  rules: KillNumbers & { set: boolean };
}

export interface IndexSheet {
  type: "atticus.kalshi_sheet";
  version: 1;
  /** the reading the Kalshi prices and the scores are from */
  at: string;
  /** when the tables were worked out */
  computedAt: string;
  /** the sheet is current until then; each table has its own, shorter, validUntil */
  goodUntil: string;
  everySec: number;
  asked: SheetAsk;
  use: string;
  /** what stops a fair price being one, for every contract here */
  standing: readonly string[];
  contracts: SheetContract[];
  /** contracts with a score on this reading among the markets and kinds asked for, and how many of them score `minScore` or more */
  scored: number;
  cleanEnough: number;
  minScore: number;
  /** why the sheet carries fewer contracts than were asked for; null when it is full */
  short: string | null;
}

export const SHEET_USE =
  "Each contract has its own table. fairAt[i], lowAt[i] and highAt[i] are the fair price and its band, in cents, and offsetAt[i] the offset futures to hold against 1,000 contracts bought (under 0 is sold), with table.future at table.from + i * table.step. Take your own live price of that future, read between the two nearest entries in a straight line, and use the result until table.validUntil. lowAt and highAt are already moved out by table.readErrorCents, the most a straight line between two entries can be off by with this many entries: ask for more rows and it shrinks. Outside the table, after validUntil, or where either entry is null, there is no fair price: ask again.";

interface Candidate {
  marketId: AssetId;
  l: LadderView;
  r: RowView;
}

const graded = (l: LadderView): boolean => l.notGraded === null && l.noFair === null;
const depth = (r: RowView): number => Math.min(r.bidQty, r.askQty);

/**
 * The sheet as of `nowMs`. `reads` is what the reading was graded on (the collector keeps it):
 * without it no table can be worked out and the sheet is empty, in words.
 */
export function indexSheet(report: MacroReport, reads: Map<AssetId, AssetRead> | null, nowMs: number, ask: SheetAsk = SHEET_DEFAULT, rules: KillBook = new KillBook(), minScore: number = CLEAN_MIN_PICK): IndexSheet {
  const goodUntilMs = readingGoodUntilMs(report);
  const inTime = (l: LadderView): boolean => ask.withinMin === null || (Date.parse(l.settlesAt) > nowMs && Date.parse(l.settlesAt) - nowMs <= ask.withinMin * 60_000);
  const wanted = (id: AssetId, l: LadderView): boolean => (!ask.markets || ask.markets.includes(id)) && (!ask.kinds || ask.kinds.includes(l.tenor)) && inTime(l);
  // ladders of the markets and kinds asked for that settle in time, graded or not: none at all means the market is shut, and that is said
  const listed = report.assets.flatMap((a) => a.ladders.filter((l) => wanted(a.id, l))).length;
  const scored: Candidate[] = report.assets.flatMap((a) => a.ladders.filter((l) => graded(l) && wanted(a.id, l)).flatMap((l) => l.rows.filter((r) => r.clean !== null && r.fair !== null).map((r) => ({ marketId: a.id, l, r }))));
  const among = ask.withinMin !== null ? " among the markets, kinds and time left asked for" : ask.markets || ask.kinds ? " among the markets and kinds asked for" : "";
  const clean = scored
    .filter((c) => (c.r.clean as number) >= minScore)
    .sort((x, y) => (y.r.clean as number) - (x.r.clean as number) || depth(y.r) - depth(x.r) || Date.parse(x.l.settlesAt) - Date.parse(y.l.settlesAt) || x.r.ticker.localeCompare(y.r.ticker));

  // one table a ladder, for the contracts of it that could be picked, worked out the first time one of them comes up
  const tables = new Map<string, LadderTable | null>();
  const tableOf = (c: Candidate): LadderTable | null => {
    if (tables.has(c.l.event)) return tables.get(c.l.event) ?? null;
    const read = reads?.get(c.marketId);
    const only = new Set(clean.filter((x) => x.l.event === c.l.event).map((x) => x.r.ticker));
    const made = read && nowMs <= goodUntilMs ? ladderTable(assetSpec(c.marketId), c.l, read.references.get(c.l.event) ?? null, smilesOf(read, c.l.event), nowMs, report.moneyRate?.perYear ?? null, { count: ask.rows, aheadMs: SHEET_AHEAD_MS, only }) : null;
    // a table does not outlive the reading it was worked from
    const table = made && Date.parse(made.validUntil) > goodUntilMs ? { ...made, validUntil: new Date(goodUntilMs).toISOString() } : made;
    tables.set(c.l.event, table);
    return table;
  };

  const contracts: SheetContract[] = [];
  const taken = new Map<string, number>();
  let overLimit = 0;
  let noTable = 0;
  for (const c of clean) {
    if (contracts.length >= ask.contracts) break;
    if ((taken.get(c.l.event) ?? 0) >= ask.perLadder) {
      overLimit += 1;
      continue;
    }
    const table = tableOf(c);
    const row = table?.rows.get(c.r.ticker);
    const p = row ? partnerRow(report, c.r.ticker) : null;
    if (!table || !row || !p) {
      noTable += 1;
      continue;
    }
    taken.set(c.l.event, (taken.get(c.l.event) ?? 0) + 1);
    const { kill, set } = rules.of(c.marketId, c.l.tenor, c.l.series);
    contracts.push({
      rank: contracts.length + 1,
      ticker: p.ticker,
      event: p.event,
      market: p.market,
      marketId: c.marketId,
      series: c.l.series,
      tenor: c.l.tenor,
      label: p.label,
      kind: c.r.kind,
      lower: c.r.lower ?? null,
      upper: c.r.upper ?? null,
      settlesAt: p.settlesAt,
      secondsLeft: Math.max(0, Math.round((Date.parse(c.l.settlesAt) - nowMs) / 1000)),
      kalshi: p.kalshi,
      fair: p.fair,
      clean: p.clean,
      room: p.room,
      outside: p.outside,
      offset: p.offset,
      table: { future: table.future, from: table.from, step: table.step, count: table.count, center: table.center, computedAt: table.computedAt, validUntil: table.validUntil, readErrorCents: row.readErrorCents ?? 0 },
      fairAt: row.fair,
      lowAt: row.low,
      highAt: row.high,
      offsetAt: row.offset,
      rules: { ...kill, set },
    });
  }

  const missing = ask.contracts - contracts.length;
  const why: string[] = [];
  if (missing > 0) {
    if (nowMs > goodUntilMs) why.push("the reading is past its time");
    else if (!reads) why.push("the inputs of this reading are not held, so no table can be worked out");
    else if (!listed && ask.withinMin !== null) why.push(`no contract of the markets and kinds asked for settles within ${ask.withinMin} minutes of this reading. The 15 minute and hourly index contracts settle in the New York session, 9:30 AM to 4 PM on a weekday. For any time left ask with within=any, and for every market and kind with markets=all and kinds=all`);
    else {
      why.push(`${clean.length} of the ${scored.length} contracts with a score on this reading${among} score ${minScore} or more`);
      if (overLimit) why.push(`${overLimit} more ${overLimit === 1 ? "was" : "were"} left out by the limit of ${ask.perLadder} a ladder`);
      if (noTable) why.push(`${noTable} ${noTable === 1 ? "has" : "have"} no table (no future its market can be read off on this reading, within five minutes of settling, or no fair price at any entry)`);
    }
  }
  return {
    type: "atticus.kalshi_sheet",
    version: 1,
    at: report.at,
    computedAt: new Date(nowMs).toISOString(),
    goodUntil: new Date(goodUntilMs).toISOString(),
    everySec: report.intervalSec,
    asked: ask,
    use: SHEET_USE,
    standing: STANDING_RULES,
    contracts,
    scored: scored.length,
    cleanEnough: clean.length,
    minScore,
    short: missing > 0 ? `${contracts.length} of the ${ask.contracts} asked for: ${why.join("; ")}.` : null,
  };
}
