/**
 * Option quotes, and the implied swing at each level read off them.
 *
 * WHY OPTIONS. A Kalshi contract pays $1 when a market finishes above a level. Its fair price
 * is the chance of that, and the chance depends on how far the market is expected to move and
 * on which way the moves lean. One swing figure for the whole market (the VIX, say) gets the
 * lean wrong: on 27 November 2026 a flat figure priced the S&P 500 year-end bracket 7,400 to
 * 7,599 at 13.8 cents where option prices at each level put it at 24.7 and Kalshi stood at
 * 27.0. So the fair price here is only ever built from option quotes at each level, and with
 * no source of them connected the page shows no fair price at all.
 *
 * WHAT IS DONE WITH A CHAIN (the quotes of one expiry):
 *   1. The forward and the discount factor come from the quotes themselves: at every strike
 *      call minus put equals discount x (forward - strike), a straight line in the strike.
 *   2. Each strike's implied swing is solved from the out-of-the-money option (the put below
 *      the forward, the call above), the side that trades.
 *   3. The swings are smoothed across strikes. A fair price is the slope of the option price
 *      against the strike, and a slope taken through unsmoothed quotes magnifies their noise.
 *   4. The result is kept by distance from the forward, so it can be carried to the price as
 *      it stands now.
 *
 * SOURCES. No free source of index option quotes answers a program: Cboe's delayed files
 * answer browsers only and CME's site refuses programs by its terms (both tried 29 November
 * 2026), and this service does not pose as a browser. So a source is connected by a setting:
 *
 *   MACRO_OPTIONS_TRADIER_TOKEN   a Tradier API token (its free developer token gives quotes
 *                                 delayed 15 minutes): S&P 500 and Nasdaq 100 index options,
 *                                 and options on the gold and oil funds GLD and USO.
 *   MACRO_OPTIONS_FEED_URL        an https address that returns chains in the format below,
 *   MACRO_OPTIONS_FEED_FILE       or a file holding the same (a desk's own feed, written out).
 *
 * The feed format, one JSON document:
 *   { "source": "who made the quotes, in words",
 *     "chains": [ { "symbol": "SPX", "expiry": "2026-12-31T21:00:00Z", "asOf": "2026-11-27T21:15:00Z",
 *                   "rows": [ [7400, "C", 151.2, 152.0], [7400, "P", 228.1, 229.3] ] } ] }
 * A row is [strike, "C" or "P", bid, ask]. `expiry` is the instant the options settle.
 */

import { readFile } from "node:fs/promises";
import { black76Call } from "../model";
import { etToUtcMs } from "./contracts";
import type { ChainRow, MacroSmile, OptionChain } from "./types";

const YEAR_MS = 365 * 86_400_000;

/* ---- the forward the quotes imply ---- */

export function impliedForward(rows: ChainRow[]): { forward: number; discount: number; strikes: number } | null {
  const by = new Map<number, { c?: number; p?: number }>();
  for (const r of rows) {
    if (!(r.bid > 0) || !(r.ask >= r.bid) || !(r.strike > 0)) continue;
    const e = by.get(r.strike) ?? {};
    if (r.type === "C") e.c = (r.bid + r.ask) / 2;
    else e.p = (r.bid + r.ask) / 2;
    by.set(r.strike, e);
  }
  const pairs = [...by.entries()].flatMap(([k, e]) => (e.c !== undefined && e.p !== undefined ? [{ k, y: e.c - e.p }] : [])).sort((a, b) => a.k - b.k);
  if (pairs.length < 3) return null;
  // the forward sits beside the strike where the call and the put cost the same
  let at = 0;
  for (let i = 1; i < pairs.length; i += 1) if (Math.abs(pairs[i].y) < Math.abs(pairs[at].y)) at = i;
  const win = pairs.slice(Math.max(0, at - 10), at + 11);
  if (win.length < 3) return null;
  const n = win.length;
  const mk = win.reduce((a, p) => a + p.k, 0) / n;
  const my = win.reduce((a, p) => a + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const p of win) {
    sxx += (p.k - mk) ** 2;
    sxy += (p.k - mk) * (p.y - my);
  }
  if (!(sxx > 0)) return null;
  const slope = sxy / sxx;
  const discount = -slope;
  const forward = mk + my / discount;
  if (!(discount > 0.5 && discount < 1.1) || !(forward > 0)) return null;
  return { forward, discount, strikes: n };
}

/* ---- implied swing ---- */

/**
 * The swing a price implies, Black-76 on the forward. `price` is undiscounted. Null when the
 * price is at or under what the option is worth if nothing moves, or too small to solve.
 */
export function impliedVol(forward: number, strike: number, tYears: number, price: number, type: "C" | "P"): number | null {
  if (!(tYears > 0) || !(forward > 0) || !(strike > 0)) return null;
  const intrinsic = type === "C" ? Math.max(forward - strike, 0) : Math.max(strike - forward, 0);
  if (!(price > intrinsic + 3e-6 * forward)) return null;
  // a put's price as the call at the same strike, by parity
  const call = type === "C" ? price : price + forward - strike;
  let lo = 0.0005;
  let hi = 6;
  if (black76Call(forward, strike, hi, tYears) < call || black76Call(forward, strike, lo, tYears) > call) return null;
  for (let i = 0; i < 70; i += 1) {
    const mid = (lo + hi) / 2;
    if (black76Call(forward, strike, mid, tYears) < call) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---- smoothing ---- */

/** how far from the forward the curve is kept, in standard moves over the options' life */
export const SMILE_REACH = 12;

const tricube = (u: number): number => (u >= 1 ? 0 : (1 - u ** 3) ** 3);

/** Solve a 3x3 system; null when it has no single answer. */
function solve3(a: number[][], b: number[]): number[] | null {
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col += 1) {
    let piv = col;
    for (let r = col + 1; r < 3; r += 1) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    if (Math.abs(m[piv][col]) < 1e-12) return null;
    [m[col], m[piv]] = [m[piv], m[col]];
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue;
      const f = m[r][col] / m[col][col];
      for (let c = col; c < 4; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

/**
 * The swings smoothed onto an even grid: at each grid point a curve (a quadratic) is fitted to
 * the strikes around it, nearer strikes counting for more. `scale` is one standard move over
 * the options' life, as a share of the price; the window is about a third of it wide and never
 * fewer than six strikes.
 */
export function smoothSmile(points: Array<{ k: number; iv: number }>, scale: number): Array<{ k: number; iv: number }> {
  const pts = [...points].sort((a, b) => a.k - b.k);
  if (pts.length < 5) return pts;
  const gaps = pts.slice(1).map((p, i) => p.k - pts[i].k).sort((a, b) => a - b);
  const spacing = gaps[Math.floor(gaps.length / 2)] || (pts[pts.length - 1].k - pts[0].k) / pts.length;
  const base = Math.max(0.35 * scale, 6 * spacing);
  const n = Math.min(241, Math.max(41, pts.length * 2));
  const k0 = pts[0].k;
  const k1 = pts[pts.length - 1].k;
  const out: Array<{ k: number; iv: number }> = [];
  for (let i = 0; i < n; i += 1) {
    const k = k0 + ((k1 - k0) * i) / (n - 1);
    let h = base;
    let near = pts.filter((p) => Math.abs(p.k - k) < h);
    for (let widen = 0; near.length < 6 && widen < 12; widen += 1) {
      h *= 1.5;
      near = pts.filter((p) => Math.abs(p.k - k) < h);
    }
    const a = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    const b = [0, 0, 0];
    let sw = 0;
    let swy = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of near) {
      const x = (p.k - k) / h;
      const w = tricube(Math.abs(x));
      if (!(w > 0)) continue;
      const basis = [1, x, x * x];
      for (let r = 0; r < 3; r += 1) {
        for (let c = 0; c < 3; c += 1) a[r][c] += w * basis[r] * basis[c];
        b[r] += w * basis[r] * p.iv;
      }
      sw += w;
      swy += w * p.iv;
      lo = Math.min(lo, p.iv);
      hi = Math.max(hi, p.iv);
    }
    if (!(sw > 0)) continue;
    const fit = solve3(a, b);
    let iv = fit ? fit[0] : swy / sw;
    // the fitted value stays inside what the strikes around it said, with a little room
    if (!(iv > lo * 0.9 && iv < hi * 1.1)) iv = Math.min(hi, Math.max(lo, swy / sw));
    out.push({ k, iv });
  }
  return out;
}

/** The swing at a distance from the forward; `beyond` when that is past the last strike read. */
export function ivAt(smile: MacroSmile, k: number): { iv: number; beyond: boolean } {
  const p = smile.points;
  if (k <= p[0].k) return { iv: p[0].iv, beyond: k < p[0].k - 1e-9 };
  const last = p[p.length - 1];
  if (k >= last.k) return { iv: last.iv, beyond: k > last.k + 1e-9 };
  let lo = 0;
  let hi = p.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (p[mid].k <= k) lo = mid;
    else hi = mid;
  }
  const w = (k - p[lo].k) / (p[hi].k - p[lo].k);
  return { iv: p[lo].iv + w * (p[hi].iv - p[lo].iv), beyond: false };
}

export function atmIv(smile: MacroSmile): number {
  return ivAt(smile, 0).iv;
}

/** years from when the quotes were made to when the options settle */
export function smileYears(smile: Pick<MacroSmile, "expiryMs" | "asOfMs">): number {
  return (smile.expiryMs - smile.asOfMs) / YEAR_MS;
}

/** One expiry's quotes as a smoothed swing curve; null when the quotes cannot carry one. */
export function buildSmile(chain: OptionChain): MacroSmile | null {
  const t = (chain.expiryMs - chain.asOfMs) / YEAR_MS;
  if (!(t > 0)) return null;
  const fwd = impliedForward(chain.rows);
  if (!fwd) return null;
  const raw: Array<{ k: number; iv: number }> = [];
  const seen = new Set<number>();
  for (const r of chain.rows) {
    const otm = r.strike < fwd.forward ? "P" : "C";
    if (r.type !== otm || seen.has(r.strike)) continue;
    if (!(r.bid > 0) || !(r.ask >= r.bid)) continue;
    const mid = (r.bid + r.ask) / 2;
    // a quote wider than 70% of its own middle says too little about the price
    if ((r.ask - r.bid) / mid > 0.7) continue;
    const iv = impliedVol(fwd.forward, r.strike, t, mid / fwd.discount, r.type);
    if (iv === null) continue;
    seen.add(r.strike);
    raw.push({ k: Math.log(r.strike / fwd.forward), iv });
  }
  raw.sort((a, b) => a.k - b.k);
  if (raw.length < 5 || !(raw[0].k < 0) || !(raw[raw.length - 1].k > 0)) return null;
  const nearest = raw.reduce((a, p) => (Math.abs(p.k) < Math.abs(a.k) ? p : a), raw[0]);
  const scale = nearest.iv * Math.sqrt(t);
  // strikes more than twelve standard moves away say nothing a ladder needs and would thin the grid
  const used = raw.filter((p) => Math.abs(p.k) <= SMILE_REACH * scale);
  if (used.length < 5) return null;
  const points = smoothSmile(used, scale);
  if (points.length < 5) return null;
  return { symbol: chain.symbol, expiryMs: chain.expiryMs, asOfMs: chain.asOfMs, forward: fwd.forward, discount: fwd.discount, points };
}

/* ---- sources ---- */

export interface OptionWant {
  symbol: string;
  /** option roots that settle at the 4 PM close, preferred where a date has more than one */
  pmRoots: string[];
  /** the instants the Kalshi ladders settle */
  settleMs: number[];
}

export interface OptionSource {
  kind: "tradier" | "feed";
  /** who the quotes come from, in words, for the page */
  label: string;
  read(want: OptionWant, nowMs: number): Promise<OptionChain[]>;
}

/**
 * Which expiries to read: for each ladder, the one whose time left is nearest the ladder's own
 * (nearest as a ratio, so a week against a month is not "close"). At most `max`.
 */
export function pickExpiries(expiryMs: number[], settleMs: number[], nowMs: number, max = 6): number[] {
  const open = [...new Set(expiryMs)].filter((e) => e > nowMs).sort((a, b) => a - b);
  const picked: number[] = [];
  for (const w of [...new Set(settleMs)].filter((s) => s > nowMs).sort((a, b) => a - b)) {
    let best: number | null = null;
    let bestD = Infinity;
    for (const e of open) {
      const d = Math.abs(Math.log((e - nowMs) / (w - nowMs)));
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (best !== null && !picked.includes(best)) picked.push(best);
    if (picked.length >= max) break;
  }
  return picked.sort((a, b) => a - b);
}

const asArray = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);

interface TradierOption {
  strike?: number;
  option_type?: string;
  bid?: number | null;
  ask?: number | null;
  root_symbol?: string;
  bid_date?: number;
  ask_date?: number;
}

/** "2026-12-31" as the instant of a New York wall-clock time on that day. */
function dateAtEt(date: string, hh: number, mm: number): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? etToUtcMs(Number(m[1]), Number(m[2]), Number(m[3]), hh, mm) : null;
}

/**
 * Tradier's market data API (https://documentation.tradier.com/brokerage-api/markets): the
 * expiry dates of an underlying, then the chain of each date wanted. GET only; the token is
 * sent as a header and is never logged. Written to Tradier's published format; it has not
 * been run against a live token (none was available when this was built).
 */
export class TradierSource implements OptionSource {
  readonly kind = "tradier" as const;
  readonly label: string;
  private readonly token: string;
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly dates = new Map<string, { at: number; dates: string[] }>();

  constructor(opts: { token: string; base?: string; fetchImpl?: typeof fetch }) {
    this.token = opts.token;
    this.base = (opts.base || "https://sandbox.tradier.com/v1").replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.label = this.base.includes("sandbox") ? "Tradier, delayed 15 minutes (developer token)" : "Tradier";
  }

  private async get(path: string): Promise<unknown> {
    const res = await this.fetchImpl(`${this.base}${path}`, { headers: { accept: "application/json", authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401 || res.status === 403) throw new Error("the option source refused the token");
    if (!res.ok) throw new Error(`the option source answered ${res.status}`);
    return res.json();
  }

  private async expiryDates(symbol: string, nowMs: number): Promise<string[]> {
    const hit = this.dates.get(symbol);
    if (hit && nowMs - hit.at < 6 * 3_600_000) return hit.dates;
    const data = (await this.get(`/markets/options/expirations?symbol=${encodeURIComponent(symbol)}&includeAllRoots=true`)) as {
      expirations?: { date?: string | string[]; expiration?: Array<{ date?: string }> | { date?: string } } | null;
    };
    const e = data.expirations ?? {};
    const dates = [...asArray(e.date), ...asArray(e.expiration).flatMap((x) => (x?.date ? [x.date] : []))].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    this.dates.set(symbol, { at: nowMs, dates });
    return dates;
  }

  async read(want: OptionWant, nowMs: number): Promise<OptionChain[]> {
    const dates = await this.expiryDates(want.symbol, nowMs);
    // every date is taken as settling at the 4 PM close to choose which to read; the chain itself says which root it is
    const at = new Map<number, string>();
    for (const d of dates) {
      const ms = dateAtEt(d, 16, 0);
      if (ms !== null) at.set(ms, d);
    }
    const chains: OptionChain[] = [];
    for (const ms of pickExpiries([...at.keys()], want.settleMs, nowMs)) {
      const date = at.get(ms) as string;
      const data = (await this.get(`/markets/options/chains?symbol=${encodeURIComponent(want.symbol)}&expiration=${date}&greeks=false`)) as { options?: { option?: TradierOption | TradierOption[] } | null };
      const all = asArray(data.options?.option);
      const pm = all.filter((o) => want.pmRoots.includes(String(o.root_symbol ?? "")));
      // an index date can list a morning-settled root beside the 4 PM one: the 4 PM one is the one Kalshi's close matches
      const use = pm.length ? pm : all;
      const morning = want.pmRoots.length > 0 && pm.length === 0;
      const expiryMs = morning ? (dateAtEt(date, 9, 30) as number) : ms;
      const rows: ChainRow[] = [];
      let quoted = 0;
      for (const o of use) {
        const strike = Number(o.strike);
        const type = o.option_type === "call" ? "C" : o.option_type === "put" ? "P" : null;
        if (!(strike > 0) || !type) continue;
        rows.push({ strike, type, bid: Number(o.bid ?? 0) || 0, ask: Number(o.ask ?? 0) || 0 });
        quoted = Math.max(quoted, Number(o.bid_date ?? 0) || 0, Number(o.ask_date ?? 0) || 0);
      }
      if (rows.length) chains.push({ symbol: want.symbol, expiryMs, asOfMs: quoted > 0 && quoted <= nowMs ? quoted : nowMs, rows });
    }
    return chains;
  }
}

/** A feed document as chains. Throws in plain words when it holds none that can be read. */
export function parseFeed(doc: unknown, nowMs: number): { source: string; chains: OptionChain[] } {
  const d = (doc ?? {}) as { source?: unknown; asOf?: unknown; chains?: unknown };
  const top = Date.parse(String(d.asOf ?? ""));
  const chains: OptionChain[] = [];
  for (const c of asArray(d.chains as unknown[])) {
    const ch = (c ?? {}) as { symbol?: unknown; expiry?: unknown; asOf?: unknown; rows?: unknown };
    const expiryMs = Date.parse(String(ch.expiry ?? ""));
    const own = Date.parse(String(ch.asOf ?? ""));
    const asOfMs = Number.isFinite(own) ? own : Number.isFinite(top) ? top : nowMs;
    if (typeof ch.symbol !== "string" || !Number.isFinite(expiryMs)) continue;
    const rows: ChainRow[] = [];
    for (const r of asArray(ch.rows as unknown[])) {
      const [strike, type, bid, ask] = Array.isArray(r) ? r : [(r as ChainRow)?.strike, (r as ChainRow)?.type, (r as ChainRow)?.bid, (r as ChainRow)?.ask];
      const t = String(type ?? "").toUpperCase().slice(0, 1);
      if (!(Number(strike) > 0) || (t !== "C" && t !== "P") || !Number.isFinite(Number(bid)) || !Number.isFinite(Number(ask))) continue;
      rows.push({ strike: Number(strike), type: t, bid: Number(bid), ask: Number(ask) });
    }
    if (rows.length) chains.push({ symbol: ch.symbol.toUpperCase(), expiryMs, asOfMs, rows });
  }
  if (!chains.length) throw new Error("the option feed holds no chain that can be read");
  return { source: typeof d.source === "string" && d.source.trim() ? d.source.trim().slice(0, 160) : "a connected option feed", chains };
}

/** Chains from an address or a file in the feed format. Read at most once every 30 seconds. */
export class FeedSource implements OptionSource {
  readonly kind = "feed" as const;
  label = "a connected option feed";
  private readonly url: string;
  private readonly file: string;
  private readonly fetchImpl: typeof fetch;
  private held: { at: number; chains: OptionChain[] } | null = null;

  constructor(opts: { url?: string; file?: string; fetchImpl?: typeof fetch }) {
    this.url = opts.url ?? "";
    this.file = opts.file ?? "";
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async load(nowMs: number): Promise<OptionChain[]> {
    if (this.held && nowMs - this.held.at < 30_000) return this.held.chains;
    let doc: unknown;
    if (this.file) {
      doc = JSON.parse(await readFile(this.file, "utf8"));
    } else {
      const res = await this.fetchImpl(this.url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`the option feed answered ${res.status}`);
      doc = await res.json();
    }
    const parsed = parseFeed(doc, nowMs);
    this.label = parsed.source;
    this.held = { at: nowMs, chains: parsed.chains };
    return parsed.chains;
  }

  async read(want: OptionWant, nowMs: number): Promise<OptionChain[]> {
    const mine = (await this.load(nowMs)).filter((c) => c.symbol === want.symbol.toUpperCase());
    const keep = new Set(pickExpiries(mine.map((c) => c.expiryMs), want.settleMs, nowMs));
    return mine.filter((c) => keep.has(c.expiryMs));
  }
}

/** The source the settings connect, or null with none. A token wins over a feed. */
export function optionSourceFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): OptionSource | null {
  const token = (env.MACRO_OPTIONS_TRADIER_TOKEN ?? "").trim();
  if (token) return new TradierSource({ token, base: env.MACRO_OPTIONS_TRADIER_BASE, fetchImpl });
  const url = (env.MACRO_OPTIONS_FEED_URL ?? "").trim();
  const file = (env.MACRO_OPTIONS_FEED_FILE ?? "").trim();
  if (file) return new FeedSource({ file, fetchImpl });
  if (/^https:\/\//.test(url)) return new FeedSource({ url, fetchImpl });
  return null;
}
