/**
 * The first page under a brand (brand.ts): the short version of the three market pages, for
 * someone who opens the firm's analytics and wants what the books say now before the tables.
 *
 * Every figure here is taken from a report the service already builds: the BTC pairs report,
 * the BTC curve report, the sports report. Nothing is priced again and no venue is read for it.
 * A part whose report is not ready says so and the rest of the page still shows.
 *
 * What it says and does not say. It shows prices after fees, gaps, and what both sides of one
 * contract cost across two books. It does not call anything an opportunity or an edge, and a
 * pair that costs money to hold says what it costs. No em dashes in copy.
 */

import { locksNow, pairId, type HorizonSet, type PairsReport, type StrikePair } from "./pairs";
import { horizonLabel, pickLabel } from "./pairsHtml";
import type { ReportData as CurveReport } from "./report";
import type { ReportData as SportsReport } from "../sportsVenues/report";
import { SPORTS_PAGE_STYLE } from "../sportsVenues/reportHtml";
import { SIDES, VENUES, VENUE_NAME, type Venue } from "../sportsVenues/types";

const esc = (s: unknown): string =>
  String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] as string);
const has = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
const cents = (v: number | null | undefined, digits = 1): string => (has(v) ? `${v.toFixed(digits)}¢` : "–");
const signed = (v: number | null | undefined, digits = 1, unit = "¢"): string => {
  if (!has(v)) return "–";
  const zero = Math.abs(v) < 0.5 * 10 ** -digits;
  return `${zero ? "" : v > 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}${unit}`;
};
const usd = (v: number | null | undefined, digits = 0): string =>
  has(v) ? `$${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}` : "–";
const num = (v: number, digits = 0): string => v.toLocaleString("en-US", { maximumFractionDigits: digits });
const pct = (v: number | null | undefined): string => (has(v) ? `${v.toFixed(1)}%` : "–");
const px = (x: number): string => (Number.isInteger(x) ? x.toFixed(0) : x.toFixed(2).replace(/0$/, ""));
const etTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return `${d.toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })} ET`;
};
const etDay = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return `${d.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET`;
};
const left = (sec: number): string => (sec >= 5400 ? `${(sec / 3600).toFixed(1)} h` : `${Math.max(0, Math.floor(sec / 60))} min`);
const venueWord = (v: string): string => (v === "kalshi" ? "Kalshi" : v === "polymarket_us" ? "Polymarket US" : v);
const wait = (what: string): string => `<p class="dim">${esc(what)}</p>`;

const SOURCE_NAME: Record<string, string> = { kalshi: "Kalshi", "kalshi 15m": "Kalshi (15-minute)", polymarket_us: "Polymarket US", deribit: "Deribit", deribit_index: "Deribit index", brti: "BRTI", "fifteen books": "15-minute books", "hourly books": "hourly books", "daily books": "daily books", novig: "Novig", prophetx: "ProphetX", cryptocom: "Crypto.com" };
/** the sources of the sections that are not on these pages */
const SOURCES_NOT_SHOWN = new Set(["okx"]);

/**
 * A source that did not answer this cycle, said where its figures would be: a board with no
 * games because a venue timed out must not read like a day with no games.
 */
export function notAnswering(health: Record<string, { ok: boolean }> | undefined): string {
  const down = Object.entries(health ?? {}).filter(([name, h]) => !h.ok && !SOURCES_NOT_SHOWN.has(name)).map(([name]) => SOURCE_NAME[name] ?? name);
  if (!down.length) return "";
  return `<p class="warm">Did not answer on this reading: ${esc(down.join(", "))}. Figures that need ${down.length === 1 ? "it" : "them"} are missing or short until the next reading.</p>`;
}

// ── Bitcoin: one contract on two books ───────────────────────────────────────

/**
 * The row a tenor is shown by: the pair whose two sides cost least to own across the two books,
 * among those both venues quote two-sided on a read that is not stale, and of those the ones
 * with size at the prices taken before any without. With none, the tenor's own pick, then the
 * money. Null when the tenor has no pair at all.
 */
export function overviewPair(set: HorizonSet | null): StrikePair | null {
  if (!set || !set.pairs.length) return null;
  const judged = set.pairs.filter((p) => p.twoSided && p.lock && p.freshness !== "stale");
  // a price a book shows no size at cannot be taken, so a pair with size comes first
  const sized = judged.filter((p) => (p.lock?.qty ?? 0) > 0);
  if (sized.length) return sized.reduce((a, b) => ((b.lock?.edgeCents ?? -Infinity) > (a.lock?.edgeCents ?? -Infinity) ? b : a));
  if (judged.length) return judged.reduce((a, b) => ((b.lock?.edgeCents ?? -Infinity) > (a.lock?.edgeCents ?? -Infinity) ? b : a));
  return set.pairs.find((p) => set.pick !== null && pairId(p) === set.pick) ?? set.pairs.find((p) => p.place === "atm") ?? set.pairs[0];
}

function legCell(l: StrikePair["kalshi"]): string {
  if (!l) return '<td class="dim">no book</td>';
  const bid = l.bidCents > 0 ? px(l.bidCents) : "–";
  const ask = l.askCents > 0 && l.askCents < 100 ? px(l.askCents) : "–";
  return `<td><b>${bid}</b> / <b>${ask}</b><small>${num(l.bidQty)} × ${num(l.askQty)}</small></td>`;
}

function bothSidesCell(p: StrikePair): string {
  const k = p.lock;
  if (!k) return '<td class="dim">not priced<small>a book is one-sided or did not answer</small></td>';
  const how = `Yes on ${venueWord(k.yesOn)} at ${px(k.yesAtCents)} + No on ${venueWord(k.noOn)} at ${px(k.noAtCents)} + fees ${cents(k.feesCents, 2)}`;
  const stale = p.freshness === "stale" ? " · read too old to act on" : "";
  // the cost as the pairs page prints it, so the two pages never differ by a rounding
  const cost = Number(k.costCents.toFixed(2));
  if (locksNow(k)) {
    return `<td><b class="ok">locks ${cents(k.edgeCents, 2)}</b><small>both sides for ${cents(cost, 2)}, one of them pays 100¢ · ${esc(how)} · ${num(k.qty)} contracts at that price${stale}</small></td>`;
  }
  // the pairs page's own rule (locksNow): a price with no size behind it is shown, and it is not called a lock
  const what = k.edgeCents > 0 ? "under the 100¢ one of them pays, but a book shows no size at that price, so it is not a lock" : `${cents(cost - 100, 2)} more than the 100¢ one of them pays`;
  return `<td><b>${cents(cost, 2)}</b><small>${what} · ${esc(how)}${stale}</small></td>`;
}

function tenorRow(set: HorizonSet | null, label: string, none: string): string {
  const p = overviewPair(set);
  if (!set || !p) return `<tr><td class="lbl">${esc(label)}</td><td class="dim" colspan="5">${esc(none)}</td></tr>`;
  const gapCls = !has(p.gapCents) ? "dim" : Math.abs(p.gapCents) >= 3 ? "hot" : Math.abs(p.gapCents) >= 1 ? "warm" : "";
  const same = p.persistence && p.persistence.n >= 3 ? `<small>same sign in ${Math.round(p.persistence.sameSign * 100)}% of ${p.persistence.n} readings</small>` : "";
  return `<tr><td class="lbl">${esc(horizonLabel(set.horizon, set.settlesAt))}<small>closes ${etTime(set.settlesAt)} · ${left(set.secondsToClose)} left</small></td>
<td><b>${esc(pickLabel(p))}</b></td>${legCell(p.kalshi)}${legCell(p.poly)}
<td class="${gapCls}">${signed(p.gapCents)}${same}</td>${bothSidesCell(p)}</tr>`;
}

function pairsSection(d: PairsReport | null, on: boolean, href: string): string {
  const head = `<div class="oh"><h2>Bitcoin: one contract on two books</h2><a href="${esc(href)}">Open BTC pairs</a></div>
<p>Kalshi and Polymarket US list the same strike, the same close and the same index. One row per tenor: the strike whose two sides cost least to own across the two books, after both venues' taker fees.</p>`;
  if (!on) return `${head}${wait("This part is switched off on this service.")}`;
  if (!d) return `${head}${wait("First reading in progress. This page refreshes itself.")}`;
  const e = d.lockEpisodes;
  const seen = e.fifteen.episodes + e.hourly.episodes + e.daily.episodes;
  const value = e.fifteen.totalValueCents + e.hourly.totalValueCents + e.daily.totalValueCents;
  const longest = Math.max(e.fifteen.longestDurationSec ?? 0, e.hourly.longestDurationSec ?? 0, e.daily.longestDurationSec ?? 0);
  const today = seen
    ? `<b>${seen}</b> today (UTC): 15-minute ${e.fifteen.episodes}, hourly ${e.hourly.episodes}, daily ${e.daily.episodes}. Longest ${num(longest)} s. At the size on the book they add to ${usd(value / 100, 2)}, measured with no order placed: a floor on what was there, not what a trader would have captured.`
    : "none today (UTC) since this service began reading.";
  // a tenor missing because a venue did not answer is not a tenor with nothing listed
  const down = notAnswering(d.health) !== "";
  const none = (listed: string): string => (down ? "Not read on this reading." : listed);
  const regime = d.regime?.label ? `<span>Index now <b>${esc(d.regime.label)}</b> <small>${esc(d.regime.reading.replace(/^[a-z]+: /, ""))}</small></span>` : "";
  return `${head}
${notAnswering(d.health)}<div class="strip"><span>BRTI <b>${usd(d.settleAvgUsd, 2)}</b> <small>60-second average, what both venues settle on</small></span><span>As of <b>${etTime(d.pricedAt)}</b> <small>read every ${d.intervalSec}s</small></span>${regime}</div>
<div class="tbl"><table><thead><tr><th>Tenor</th><th>Strike</th><th>Kalshi<br>Yes bid / ask · size</th><th>Polymarket US<br>Yes bid / ask · size</th><th>Kalshi − Polymarket US<br>mids</th><th>Both sides<br>after fees</th></tr></thead><tbody>
${tenorRow(d.fifteen, "Next 15 minutes, up or down", none("No 15-minute window is open on either venue. The next opens on the quarter hour."))}
${tenorRow(d.hourly, "Hourly, next close", none("No contract closes within 90 minutes on either venue."))}
${tenorRow(d.daily, "Daily, 5 PM ET", none("No daily contract within 36 hours."))}
</tbody></table></div>
<p class="dim">Locks that held for two readings or more, both books fresh: ${today}</p>`;
}

// ── Bitcoin: the venues against listed options ───────────────────────────────

/** The year-end bucket where a venue's mid sits furthest from the option-implied value. */
export function furthestFromOptions(d: CurveReport): { label: string; venue: "Kalshi" | "Polymarket US"; gapCents: number; modelCents: number } | null {
  const range = d.yearEnd.find((v) => v.id.endsWith("-range")) ?? d.yearEnd[0];
  if (!range) return null;
  let best: ReturnType<typeof furthestFromOptions> = null;
  for (const r of range.rows) {
    if (!has(r.modelCents)) continue;
    for (const [venue, gap] of [["Kalshi", r.kalshiVsModelCents], ["Polymarket US", r.polyVsModelCents]] as const) {
      if (has(gap) && (!best || Math.abs(gap) > Math.abs(best.gapCents))) best = { label: r.label, venue, gapCents: gap, modelCents: r.modelCents };
    }
  }
  return best;
}

function curveSection(d: CurveReport | null, href: string): string {
  const head = `<div class="oh"><h2>Bitcoin: the venues against listed options</h2><a href="${esc(href)}">Open BTC curve</a></div>
<p>The same Bitcoin contracts priced three ways: by Kalshi, by Polymarket US, and by the listed option market (Deribit's smile). Where they agree, and where one sits apart.</p>`;
  if (!d) return `${head}${wait("First snapshot in progress. This page refreshes itself.")}`;
  const v = d.hourlyVol;
  const vol = v
    ? `<div><small>Vol the next hourly close is priced at</small><b>${pct(v.ladderPct)} on the venue</b><small>listed options ${pct(v.smilePct)} · the index moved at ${pct(v.realizedPct)} over the last hour · ${v.minutesToClose} min to the close</small></div>`
    : `<div><small>Vol the next hourly close is priced at</small><b>–</b><small>no hourly ladder this cycle</small></div>`;
  const b = d.basis;
  const basis = b
    ? `<div><small>Year-end forward over the index</small><b>${signed(b.pct, 2, "%")}</b><small>${usd(b.forwardUsd)} against ${usd(b.spotUsd)} · ${b.daysToExpiry} days · ${signed(b.annualisedPct, 1, "%")} a year</small></div>`
    : "";
  const crosses = d.yearEnd.flatMap((l) => l.rows.filter((r) => r.cross));
  const cross = crosses.length
    ? `<div><small>Year-end buckets that cross after fees</small><b class="ok">${crosses.length} now</b><small>widest ${cents(Math.max(...crosses.map((r) => r.cross!.edgeCents)), 2)} a contract · ${usd(crosses.reduce((a, r) => a + (r.cross!.edgeCents * r.cross!.qty) / 100, 0), 2)} at the size resting</small></div>`
    : `<div><small>Year-end buckets that cross after fees</small><b>none now</b><small>the gaps between the two venues are inside the fees</small></div>`;
  const f = furthestFromOptions(d);
  const far = f
    ? `<div><small>Furthest from the option-implied value</small><b>${esc(f.venue)} ${signed(f.gapCents)}</b><small>year-end ${esc(f.label)} · options say ${cents(f.modelCents)}</small></div>`
    : "";
  const range = d.yearEnd.find((l) => l.id.endsWith("-range"));
  const sums =
    range && (has(range.sumKalshi) || has(range.sumPoly))
      ? `<div><small>Year-end buckets, mids added up</small><b>Kalshi ${cents(range.sumKalshi, 0)} · Polymarket US ${cents(range.sumPoly, 0)}</b><small>a full set pays 100¢ · options ${cents(range.sumModel, 0)}</small></div>`
      : "";
  return `${head}${notAnswering(d.health)}<div class="kpis">${vol}${basis}${cross}${far}${sums}</div>
<p class="dim">As of ${etDay(d.at)}. The option-implied value is a model read off listed option prices, not a quote.</p>`;
}

// ── Sports: one game on every book ───────────────────────────────────────────

export interface CheaperSide {
  game: string;
  league: string;
  live: boolean;
  /** the side bought */
  team: string;
  cheapest: Venue;
  cheapestCents: number;
  qty: number;
  kalshiCents: number;
  /** Kalshi's all-in ask minus the cheapest venue's, cents per $1 */
  savingCents: number;
}

/**
 * The sides where another venue sells the same contract for least under Kalshi's own price,
 * both after the venue's taker fee, widest first. Kalshi is the reference because every game on
 * the board is listed there.
 */
export function cheaperThanKalshi(d: SportsReport, keep = 5): CheaperSide[] {
  const out: CheaperSide[] = [];
  for (const g of d.games) {
    for (const side of SIDES) {
      const s = g.sides[side];
      const kalshi = s.quotes.kalshi?.allInAsk;
      if (!has(kalshi)) continue;
      let best: { venue: Venue; ask: number; qty: number } | null = null;
      for (const v of VENUES) {
        const q = s.quotes[v];
        if (v === "kalshi" || !q || !has(q.allInAsk) || !(q.askQty > 0)) continue;
        if (!best || q.allInAsk < best.ask) best = { venue: v, ask: q.allInAsk, qty: q.askQty };
      }
      if (!best || !(kalshi - best.ask > 0)) continue;
      out.push({ game: g.label, league: g.league, live: g.live, team: s.name || s.code, cheapest: best.venue, cheapestCents: best.ask, qty: best.qty, kalshiCents: kalshi, savingCents: Math.round((kalshi - best.ask) * 100) / 100 });
    }
  }
  return out.sort((a, b) => b.savingCents - a.savingCents).slice(0, keep);
}

function sportsSection(d: SportsReport | null, on: boolean, href: string): string {
  const names = VENUES.map((v) => VENUE_NAME[v]);
  const list = `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const head = `<div class="oh"><h2>Sports: one game on every book</h2><a href="${esc(href)}">Open Sports</a></div>
<p>The same game's winner market on ${esc(list)}, each price after that venue's taker fee.</p>`;
  if (!on) return `${head}${wait("This part is switched off on this service.")}`;
  if (!d) return `${head}${wait("First snapshot in progress. This page refreshes itself.")}`;
  const s = d.slate;
  const w = d.window;
  const cross = s.crosses.length
    ? `<div><small>Games that lock across two venues, after fees</small><b class="ok">${s.crosses.length} now</b><small>${usd(s.crossUsd, 2)} at the size resting</small></div>`
    : `<div><small>Games that lock across two venues, after fees</small><b>none now</b><small>seen in ${w.snapshotsWithCross} of ${w.snapshots} snapshots kept${w.widestCrossCents > 0 ? ` · widest ${cents(w.widestCrossCents, 2)}` : ""}</small></div>`;
  const routed = `<div><small>Sides cheaper off Kalshi than on it</small><b>${s.sidesRoutedAway} of ${s.sidesWithChoice}</b><small>mean ${cents(s.meanSavingRoutedCents, 2)} per $1 when another venue is cheaper</small></div>`;
  const board = `<div><small>Games on the board</small><b>${s.games}</b><small>${s.live} live now · ${s.withAll} quoted on every venue here · NFL, NBA, NHL, next three days</small></div>`;
  const rows = cheaperThanKalshi(d);
  const table = rows.length
    ? `<div class="tbl"><table><thead><tr><th>Game</th><th>Buy</th><th>Cheapest, all in</th><th>Kalshi, all in</th><th>Difference</th></tr></thead><tbody>${rows
        .map(
          (r) =>
            `<tr><td class="lbl">${esc(r.game)}<small>${esc(r.league.toUpperCase())}${r.live ? ' · <span class="live">live</span>' : ""}</small></td><td>${esc(r.team)}</td><td><b>${cents(r.cheapestCents, 2)}</b> on ${esc(VENUE_NAME[r.cheapest])}<small>${num(r.qty)} at that price</small></td><td>${cents(r.kalshiCents, 2)}</td><td class="${r.savingCents >= 3 ? "hot" : r.savingCents >= 1 ? "warm" : ""}">${cents(r.savingCents, 2)}</td></tr>`,
        )
        .join("")}</tbody></table></div>`
    : wait(d.games.length ? "No side is cheaper on another venue than on Kalshi this snapshot." : "No game is on the board on this reading.");
  return `${head}${notAnswering(d.health)}<div class="kpis">${board}${cross}${routed}</div>
<h3>The same contract, cheaper on another venue: the widest now</h3>${table}
<p class="dim">As of ${etDay(d.at)}. Best level only; the next level is wider. In play, a cent of difference can be a few seconds between two reads.</p>`;
}

// ── the page ─────────────────────────────────────────────────────────────────

export interface OverviewInput {
  pairs: PairsReport | null;
  curve: CurveReport | null;
  sports: SportsReport | null;
  /** false when the service runs without that part: said as such, not as "warming up" */
  pairsOn: boolean;
  sportsOn: boolean;
  href: { pairs: string; curve: string; sports: string };
  refreshSec?: number;
}

const OVERVIEW_STYLE = `.oh{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;margin:30px 0 4px}.oh h2{margin:0}.oh a{font-size:13px;font-weight:600;white-space:nowrap}
section:first-of-type .oh{margin-top:6px}td small{white-space:normal;max-width:340px}.kpis b{font-size:18px}
`;

/** One sentence in the pages' own frame, before the brand's shell goes round it: a part that has no reading yet. */
export function renderBrandNote(text: string, refreshSec?: number): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">${refreshSec ? `<meta http-equiv="refresh" content="${refreshSec}">` : ""}
<title>Warming up</title>
<style>
${SPORTS_PAGE_STYLE}</style></head><body><main>${wait(text)}</main></body></html>`;
}

/** The page before the brand's shell goes round it (brandWrap). */
export function renderBrandOverview(input: OverviewInput): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">${input.refreshSec ? `<meta http-equiv="refresh" content="${input.refreshSec}">` : ""}
<title>Overview</title>
<style>
${SPORTS_PAGE_STYLE}${OVERVIEW_STYLE}</style></head><body><main>
<section>${pairsSection(input.pairs, input.pairsOn, input.href.pairs)}</section>
<section>${curveSection(input.curve, input.href.curve)}</section>
<section>${sportsSection(input.sports, input.sportsOn, input.href.sports)}</section>
<ul class="limits">
<li><b>What this is.</b> Arithmetic over public order books and listed option prices, read every cycle. The venues are read within one cycle, not at one instant.</li>
<li><b>Fees.</b> Taker fees as each venue publishes them, per $1 contract. Maker fees, rebates and an order's rounding are left out.</li>
<li><b>What it is not.</b> Not a quote, not an offer and not advice. A price shown may be gone by the time an order arrives.</li>
</ul>
</main></body></html>`;
}
