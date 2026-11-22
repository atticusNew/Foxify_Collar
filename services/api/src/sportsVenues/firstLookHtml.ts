/**
 * A first look: the page and the card sent to a reader who has not been met yet. One for each
 * exchange there is a replay of: Novig, DKeX, Rothera, Kalshi and UDX from the records shipped with
 * the code, Crypto.com's exchange from the tape kept on the service.
 *
 * It gives results and nothing of how they are produced. The full pages (novigHtml.ts,
 * draftkingsHtml.ts, robinhoodHtml.ts, underdogHtml.ts, prospectHtml.ts) name the choices a customer is given and the rules a
 * customer can set; this one names none of them. It says the one thing that has been shown in
 * public, that a customer takes cash off an open position and keeps the rest riding, and that
 * there is more to Lock in than that. Every figure "with Lock in" is the replay with all of it
 * on every retail ticket, and the page says so, since no single button gives those figures.
 *
 * What it must not say is in FIRST_LOOK_HELD, and a test holds every view to it.
 *
 * Each first look has a key of its own (audiences.ts), so a reader given it cannot open the
 * full page by changing the address.
 */

import { SMALL_USD, contracts, esc, league, num, pct, usd } from "./replayHtml";
import { atticusMarkSvg } from "../btcCurve/atticusMark";
import { PAGE_STYLE } from "./prospectHtml";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { DKEX_FEE_WORDS, dkexLeague, type DkexRecord } from "./dkexRecord";
import { kalshiFeeWords, type KalshiRecord } from "./kalshiRecord";
import type { NovigRecord } from "./novigRecord";
import { ROTHERA_READING } from "./rothera";
import { ROTHERA_FEE_WORDS, type RotheraRecord } from "./rotheraRecord";
import { lockTallyOf, openTallyOf, type ReplayCounts, type ReplayReport, type ReplayTotals } from "./tapeReplay";
import { UNDERDOG_FEE_WORDS, UNDERDOG_LEAGUE_WORDS, type UnderdogRecord } from "./underdogRecord";

/** Words a first look never uses: the choices and rules the full pages name, and how a lock is made. */
export const FIRST_LOOK_HELD = /stake back|stake-back|whole stake|half back|take it all|loss limit|\blimits?\b|set once|in advance|\brules?\b|\bfloor\b|\bcap\b|\bsell|\bsold\b|\bsale|\bbids?\b|taker|\bAPI\b/i;

export interface FirstVenue {
  /** the exchange in running text: "Novig", "DKeX", "Crypto.com's exchange" */
  exchange: string;
  /** under the heading: what the figures are read from */
  by: string;
  /** after "worked out from": where the trades are */
  source: string;
  /** the reader owns the exchange (Novig, DraftKings, Robinhood, Underdog); false for a platform that sends its orders to one */
  own: boolean;
  /** a league as the page names it */
  league: (l: string) => string;
  /** what this exchange's record cannot tell, beyond what every first look says: list items, already HTML */
  notes: string[];
}

export interface FirstLookInput {
  /** `name` is who the page is made for, "" when it is made for no one reader */
  audience: { name: string; short: string; base: string };
  key: string;
  venue: FirstVenue;
  /** the replay's totals and its leagues; null when there is nothing to read */
  report: { all: ReplayTotals; byLeague: Record<string, ReplayTotals> } | null;
  /** what the figures cover, in words: "Aug 3, 2026 to Nov 16, 2026" */
  span: string;
}

/** What a first look is drawn from: the exchange's words, its replay, and what the replay covers. */
export type FirstSource = Pick<FirstLookInput, "venue" | "report" | "span">;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-08-03" as "Aug 3, 2026" */
const dayOf = (ymd: string): string => {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
const dayOfMs = (ms: number): string => new Date(ms).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" });

export function novigFirst(rec: NovigRecord | null): FirstSource {
  const x = rec?.exchange;
  return {
    venue: {
      exchange: "Novig",
      by: "From Novig's daily trade files",
      source: "Novig's own daily trade files",
      own: true,
      league: dkexLeague,
      notes: rec && x
        ? [
            `<b>Source.</b> Novig's daily trade files, ${num(rec.days)} days of them, and Novig's market history for each game's teams, start and result.`,
            `<b>What is covered.</b> Markets on a team to win a game: ${pct(x.winnerContracts, x.contracts, 1)} of the contracts in those files. Combos are ${pct(x.comboContracts, x.contracts)} of the contracts and are not covered, nor is any other market.`,
            `<b>Trades under $1.</b> Left out, as tickets and as prices: ${pct(x.underTakes, x.winnerTakes)} of the trades on these markets and ${pct(x.underContracts, x.winnerContracts, 1)} of the contracts. Nearly all are about a quarter of a contract, the same size at the same price many times a second before a game.`,
            "<b>Trades that look made by a program.</b> Some runs of one size at one price, a few seconds apart for days, are counted, as nothing in the files sets them apart.",
          ]
        : [],
    },
    report: rec?.report ?? null,
    span: rec ? `${dayOf(rec.firstDay)} to ${dayOf(rec.lastDay)}` : "",
  };
}

export function dkexFirst(rec: DkexRecord | null): FirstSource {
  const x = rec?.exchange;
  return {
    venue: {
      exchange: "DKeX",
      by: "From DKeX's public daily files",
      source: "DKeX's own public daily files",
      own: true,
      league: dkexLeague,
      notes: rec && x
        ? [
            `<b>Source.</b> DKeX's public daily files of trades, markets and settlements, ${num(rec.days)} days of them.`,
            `<b>What is covered.</b> Contracts on a team to win a game: ${pct(x.winnerContracts, x.contracts, 1)} of the contracts in those files. Combos are ${pct(x.comboContracts, x.contracts)} of the contracts and are not covered, nor is any other market.`,
            "<b>Which way a trade went.</b> The files give a trade's minute, price and size, not which way it went. It is read from the price. Checked on 58 games of a public tape that does say: read this way, the tickets counted came out 12% under the true count, and the share of losing tickets that had been ahead 2 points over.",
            `<b>Fees.</b> The customer's fee is counted as ${esc(DKEX_FEE_WORDS)}.`,
          ]
        : [],
    },
    report: rec?.report ?? null,
    span: rec ? `${dayOf(rec.firstDay)} to ${dayOf(rec.lastDay)}` : "",
  };
}

export function rotheraFirst(rec: RotheraRecord | null): FirstSource {
  const x = rec?.exchange;
  return {
    venue: {
      exchange: "Rothera",
      by: "From Rothera's public daily files",
      source: "Rothera's own public daily files",
      own: true,
      league: dkexLeague,
      notes: rec && x
        ? [
            `<b>Source.</b> Rothera's public daily files of trades and markets, ${num(rec.days)} days of them. Each game's start is from ESPN's public schedule.`,
            `<b>What is covered.</b> Contracts on a team to win a game in ${esc(listOf(rec.leagues))}: ${pct(x.winnerContracts, x.contracts, 1)} of the contracts in those files. College football games and every other market are not covered.`,
            `<b>Which way a trade went.</b> The files give a trade's time, price and size, not which way it went. It is read from the price. Checked on ${num(ROTHERA_READING.games)} games of a public tape that does say: read this way, the tickets counted came out ${ROTHERA_READING.ticketsUnder}% under the true count, and the share of losing tickets that had been ahead ${ROTHERA_READING.aheadUnder} points under.`,
            `<b>Fees.</b> The customer's fee is counted as ${esc(ROTHERA_FEE_WORDS)}, the most it comes to.`,
          ]
        : [],
    },
    report: rec?.report ?? null,
    span: rec ? `${dayOf(rec.firstDay)} to ${dayOf(rec.lastDay)}` : "",
  };
}

const listOf = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

export function underdogFirst(rec: UnderdogRecord | null): FirstSource {
  const x = rec?.exchange;
  return {
    venue: {
      exchange: "UDX",
      by: "From UDX's public daily files",
      source: "UDX's own public daily files",
      own: true,
      league: dkexLeague,
      notes: rec && x
        ? [
            `<b>Source.</b> UDX's public daily files of trades and markets, ${num(rec.days)} days with trades. The files give no result: each game's winner and its start are from ESPN's public schedule.`,
            `<b>What is covered.</b> Contracts on a team to win a game in ${esc(listOf(rec.leagues.map((l) => UNDERDOG_LEAGUE_WORDS[l] ?? l)))}: ${pct(x.winners.usd, x.all.usd)} of the money traded in those files. Combos are ${pct(x.combos.prints, x.all.prints)} of the trades and ${pct(x.combos.usd, x.all.usd)} of the money. The files give a combo a number and not what it is made of, so combos are counted and not followed. No other market is covered.`,
            `<b>Which way a trade went.</b> The files give a trade's time, price and size, not which way it went. It is read from the price. Checked on ${num(ROTHERA_READING.games)} games of a public tape that does say: read this way, the tickets counted came out ${ROTHERA_READING.ticketsUnder}% under the true count, and the share of losing tickets that had been ahead ${ROTHERA_READING.aheadUnder} points under.`,
            `<b>Fees.</b> The exchange's fee on an order that takes the price is counted, ${esc(UNDERDOG_FEE_WORDS)}.`,
          ]
        : [],
    },
    report: rec?.report ?? null,
    span: rec ? `${dayOf(rec.firstDay)} to ${dayOf(rec.lastDay)}` : "",
  };
}

export function kalshiFirst(rec: KalshiRecord | null): FirstSource {
  const x = rec?.exchange;
  const t = rec?.report.all;
  const out = rec ? rec.listed - (t?.games ?? 0) : 0;
  return {
    venue: {
      exchange: "Kalshi",
      by: "From Kalshi's public trade data",
      source: "Kalshi's own public trade data",
      own: true,
      league: dkexLeague,
      notes: rec && x
        ? [
            `<b>Source.</b> Kalshi's public market data: every trade of each game's two markets, ${num(x.fills)} trades for ${num(x.contracts)} contracts, and each market's result. Each game's start is from ESPN's public schedule.`,
            `<b>What is covered.</b> Markets on a team to win a game in ${esc(listOf(rec.leagues))}, preseason games among them: the ${num(rec.listed)} games Kalshi's public list had as finished, which reaches back about two months.${out > 0 ? ` ${num(out)} of them are not counted: a tie, a game played on another day than first scheduled, ${rec.short > 0 ? "one the schedule has no match for, or one whose trades do not add up to the contracts Kalshi gives for it" : "or one the schedule has no match for"}.` : ""} College games, combos and every other market are not covered.`,
            "<b>Which way a trade went.</b> Kalshi's data says which order took the price, so it is not read from the price. An order that took the price for a team to win is a ticket, and its fills of one instant are one ticket.",
            "<b>Tickets not counted.</b> A team backed by taking No on the other team's market. Those orders cannot be told from customers leaving a position, so the count of tickets is under the true one.",
            ...(x.blocks > 0 ? [`<b>Block trades.</b> Left out: ${num(x.blocks)} trades for ${num(x.blockContracts)} contracts.`] : []),
            `<b>Fees.</b> Kalshi's fee is counted as ${esc(kalshiFeeWords(rec.fees))}, as its series give it.`,
          ]
        : [],
    },
    report: rec?.report ?? null,
    span: rec && rec.firstDay && rec.lastDay ? `${dayOf(rec.firstDay)} to ${dayOf(rec.lastDay)}` : "",
  };
}

export function cryptocomFirst(report: ReplayReport | null, feeWords: string): FirstSource {
  const t = report?.all;
  return {
    venue: {
      exchange: "Crypto.com's exchange",
      by: "From the public trade tape of Crypto.com's US exchange",
      source: "the exchange's public trade tape",
      own: false,
      league,
      notes: [
        "<b>Source.</b> The public trades of Crypto.com's US exchange, kept from the moment a game is listed, since the exchange stops publishing a finished game's trades within a few days.",
        "<b>What is covered.</b> Contracts on a team to win a game. No other market is covered.",
        `<b>Fees.</b> The exchange's fee is counted as ${esc(feeWords)}.`,
      ],
    },
    report,
    span: t && t.firstStartMs !== null && t.lastStartMs !== null ? `${dayOfMs(t.firstStartMs)} to ${dayOfMs(t.lastStartMs)}` : "",
  };
}

/** The figures a first look gives, of one set of games. "With" is Lock in, all of it, on every retail ticket. */
export function firstFigures(c: ReplayCounts) {
  const retail = openTallyOf(c, "all", "small");
  const all = lockTallyOf(c, "live_back_or_limit", "all", "small");
  return {
    retail,
    /** retail tickets that finish at $0 as it is, and with Lock in */
    zero: retail.lost,
    zeroWith: retail.lost - all.lost,
    /** tickets that used it and whose team then lost: what they had paid, and what they keep */
    lostUsed: all.lost,
    lostPaid: all.lostStake,
    kept: all.lostCash,
    /** tickets that used it and went on to win, and what they collect less */
    wonUsed: all.won,
    gaveUp: all.wonGaveUp,
    /** every ticket that used it, and the contracts traded in those orders, hundredths */
    used: all.n,
    traded: all.sold,
  };
}

/** The card's words, each already as it is shown. */
export interface FirstCard {
  exchange: string;
  games: string;
  tickets: string;
  span: string;
  zero: string;
  ahead: string;
  withLock: string;
  source: string;
}

export function firstCardOf(input: FirstLookInput): FirstCard | null {
  const t = input.report?.all;
  if (!t || !t.games) return null;
  const f = firstFigures(t);
  if (!f.retail.n) return null;
  return {
    exchange: input.venue.exchange,
    games: num(t.games),
    tickets: num(f.retail.n),
    span: input.span,
    zero: pct(f.zero, f.retail.n),
    ahead: pct(f.retail.lostAheadEver, f.zero),
    withLock: pct(f.zeroWith, f.retail.n),
    source: input.venue.source,
  };
}

const HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">`;

/** the card's size, as an image: the size a link preview is shown at */
export const FIRST_CARD_SIZE = { width: 1200, height: 630 };

const CARD_STYLE = `*{box-sizing:border-box}html,body{margin:0;background:#0b0f17}
.card{width:${FIRST_CARD_SIZE.width}px;height:${FIRST_CARD_SIZE.height}px;padding:54px 64px 34px;display:flex;flex-direction:column;justify-content:space-between;background:#0b0f17;color:#fff;font:20px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
.top b{display:block;font-size:34px;letter-spacing:-.01em}.top span{display:block;color:#9aa4b2;font-size:21px;margin-top:6px}
.nums{display:grid;grid-template-columns:repeat(3,1fr);gap:36px}.nums b{display:block;font-size:112px;line-height:1;letter-spacing:-.03em;font-variant-numeric:tabular-nums}.nums span{display:block;font-size:24px;line-height:1.3;color:#d5dbe3;margin-top:14px}
.nums .with b{color:#d9ab01}.nums .with span{color:#fff}
.foot{display:flex;justify-content:space-between;align-items:center;gap:24px;color:#9aa4b2;font-size:17px;border-top:1px solid #263041;padding-top:14px}.foot .mark{flex:none;display:block;height:46px;width:auto;margin-right:-11px}`;

/** The card: three numbers, sized as an image. A screenshot of it at its own size is the picture to send. */
export function renderFirstCardHtml(card: FirstCard | null): string {
  const body = card
    ? `<div class="card">
<div class="top"><b>Lock in on ${esc(card.exchange)}</b><span>${esc(card.games)} games · ${esc(card.tickets)} retail tickets on a team to win · ${esc(card.span)}</span></div>
<div class="nums">
<div><b>${esc(card.zero)}</b><span>of retail tickets finished at $0</span></div>
<div><b>${esc(card.ahead)}</b><span>of those were ahead at some point in the game</span></div>
<div class="with"><b>${esc(card.withLock)}</b><span>finish at $0 with Lock in on the same tickets</span></div>
</div>
<div class="foot"><span>Worked out from ${esc(card.source)}, each ticket followed to the result. Nothing is simulated.</span>${atticusMarkSvg()}</div>
</div>`
    : `<div class="card"><div class="top"><b>Lock in</b><span>The record of these games is not on this service yet.</span></div></div>`;
  return `<!doctype html><html lang="en"><head>${HEAD}
<title>Lock in${card ? ` on ${esc(card.exchange)}` : ""}</title>
<style>${CARD_STYLE}</style></head><body>${body}</body></html>`;
}

/** The full pages' sheet. Their notes list is named for its heading, "Notes and limits": here it is `notes`, so the source says no more than the page. */
const SHARED_STYLE = `${SPORTS_PAGE_STYLE}\n${PAGE_STYLE}`.replaceAll(".limits", ".notes");

const FIRST_STYLE = `.tag{display:inline-block;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--k);background:#e8f0fb;border-radius:4px;padding:2px 8px;margin:0 0 10px}
.kpis.now .with b{color:var(--ok)}.contact{font-size:16px}
/* an amount of nine figures does not fit a tile at the size of the rest */
.kpis.now b.long{font-size:23px;line-height:32px}@media print{.kpis.now b.long{font-size:15.5px;line-height:22px}}`;

export function renderFirstLookHtml(input: FirstLookInput): string {
  const v = input.venue;
  const ex = esc(v.exchange);
  const reader = esc(input.audience.short);
  const made = input.audience.name ? `Prepared for ${esc(input.audience.name)} by Atticus` : "Prepared by Atticus";
  const head = `<p class="tag">A first look</p><h1>Lock in on ${ex}</h1>
<p class="by">${esc(v.by)} · ${made}</p>`;
  const t = input.report?.all;
  const f = t && t.games ? firstFigures(t) : null;
  if (!t || !f || !f.retail.n) return page(input, `${head}<p class="lead">The record of these games is not on this service yet.</p>`);

  const r = f.retail;
  const leagues = Object.entries(input.report?.byLeague ?? {})
    .filter(([, c]) => c.games > 0)
    .sort(([, a], [, b]) => openTallyOf(b, "all", "small").n - openTallyOf(a, "all", "small").n);
  const h2 = (n: number, title: string): string => `<h2><span class="n">${n}</span>${title}</h2>`;
  const perDollar = r.lostStake > 0 ? Math.round((f.kept / r.lostStake) * 100) : 0;
  const perGame = (n: number): string => num(Math.round(n / t.games));

  const leagueRows = leagues
    .map(([l, c]) => {
      const x = firstFigures(c);
      return `<tr><td class="lbl">${esc(v.league(l))}<small>${num(c.games)} games</small></td><td>${num(x.retail.n)}<small>${usd(x.retail.stake)} paid</small></td><td>${pct(x.zero, x.retail.n)}</td><td><b class="ok">${pct(x.zeroWith, x.retail.n)}</b></td><td><b class="ok">${usd(x.kept)}</b><small>instead of $0</small></td></tr>`;
    })
    .join("");

  const order = v.own
    ? `For ${reader} it is one more order on its own exchange, with the fee on it that every order carries. Atticus takes no side of it.`
    : "For the platform the customer trades on, it is one more order, sent to the exchange like any other. Nobody takes the other side: not the platform, not Atticus.";
  const adds = v.own ? `What it adds for ${reader}` : "What it adds";
  const share = v.own ? "" : `<p class="dim">These are counts for the whole exchange. A platform's part of them is its share of the exchange's retail tickets.</p>`;
  const next = v.own
    ? `<li><b>After that.</b> The same count on ${reader}${input.audience.short.endsWith("s") ? "'" : "'s"} own records, where a customer can be told from every other trader. Nothing changes in the product for that, and nothing is shown to a customer.</li>`
    : "<li><b>After that.</b> The same count on a platform's own customers, where they can be told from every other trader on the exchange. Nothing changes in the product for that, and nothing is shown to a customer.</li>";

  const body = `${head}
<p class="lead">Across ${num(t.games)} games on ${ex}, ${pct(f.zero, r.n)} of retail tickets on a team to win finished at $0, and ${pct(r.lostAheadEver, f.zero)} of those were ahead at some point in the game. With Lock in on the same tickets, ${pct(f.zeroWith, r.n)} finish at $0.</p>
<p class="sub dim">Every number here is worked out from ${esc(v.source)}, ${esc(input.span)}, each ticket followed to the result. Nothing is simulated. This page gives the results. How Lock in gets them is for a conversation.</p>
<div class="tools"><button type="button" onclick="window.print()">Print or save as PDF</button></div>
<div class="strip facts"><span>Games counted <b>${num(t.games)}</b> <small>${num(leagues.length)} leagues · ${esc(input.span)}</small></span><span>Retail tickets, $${num(SMALL_USD)} or less <b>${num(r.n)}</b> <small>on a team to win</small></span><span>Paid for them <b>${usd(r.stake)}</b></span></div>
<div class="kpis now">
<div><small>Retail tickets that finished at $0</small><b>${pct(f.zero, r.n)}</b><small>${num(f.zero)} tickets · ${usd(r.lostStake)} paid</small></div>
<div><small>Of those, ahead at some point</small><b>${pct(r.lostAheadEver, f.zero)}</b><small>${num(r.lostAheadEver)} tickets · worth more than was paid, fees included</small></div>
<div class="with"><small>Finish at $0 with Lock in</small><b>${pct(f.zeroWith, r.n)}</b><small>${num(f.zeroWith)} tickets · counted with Lock in on every retail ticket</small></div>
<div class="with"><small>Kept by customers whose team lost</small><b${usd(f.kept).length > 11 ? ' class="long"' : ""}>${usd(f.kept)}</b><small>instead of $0 · ${perDollar}¢ of each $1 that retail tickets lost</small></div>
<div><small>For every 10 in 100 who use it</small><b>${num(Math.round(f.used / 10))} <i>orders</i></b><small>${contracts(f.traded / 10)} contracts on ${ex}</small></div>
</div>

<section>${h2(1, "Where customers are lost")}
<p>Over these ${num(t.games)} games, ${num(r.n)} tickets of $${num(SMALL_USD)} or less were opened on a team to win, for ${usd(r.stake)}. <span class="hl">${num(f.zero)} of them, ${pct(f.zero, r.n)}, finished at $0</span>, having paid ${usd(r.lostStake)}.</p>
<p><span class="hl">${num(r.lostAheadEver)} of those losing tickets (${pct(r.lostAheadEver, f.zero)}) were ahead at some point</span>: after they bought, there was a price at which the ticket was worth more than had been put in, fees included. They had paid ${usd(r.lostAheadStake)}. They were right for part of the game and still left with nothing.</p>
<p>A customer whose ticket goes to $0 has nothing left to trade with.</p>
</section>

<section>${h2(2, "What Lock in is")}
<p>On an open position, during the game, the customer takes cash now and keeps the rest of the position riding. It is done on ${ex}, from the customer's own account, at the market's price. ${order}</p>
<p>That much has been shown in public. Lock in is more than that one button, and the figures on this page count all of it. The rest is not described here.</p>
</section>

<section>${h2(3, "The same tickets, with Lock in")}
<p>Each retail ticket is followed from its purchase to the result, with Lock in used the first moment a real price makes it possible. No hindsight picks the moment.</p>
<p><span class="hl">Retail tickets that finish at $0: ${pct(f.zero, r.n)} as it is today, ${pct(f.zeroWith, r.n)} with Lock in.</span></p>
<p>${num(f.lostUsed)} tickets used it and their team then lost. They had paid ${usd(f.lostPaid)} and got $0. <span class="hl">With Lock in they keep ${usd(f.kept)}.</span></p>
<div class="tbl narrow"><table><tr><th>League</th><th>Retail tickets</th><th>Finish at $0 today</th><th>With Lock in</th><th>Kept by those whose team lost</th></tr>${leagueRows}</table></div>
<div class="note"><b>What it costs.</b> Lock in creates no money. The ${num(f.wonUsed)} tickets that used it and went on to win collect ${usd(f.gaveUp)} less than by riding to the end. It moves money from the games a customer wins to the games they lose. What changes is how many customers end a night with nothing.</div>
</section>

<section>${h2(4, adds)}
<p>Every use of Lock in is one more order on ${ex}. Nobody knows how many customers use it until it is in front of them, so the count here is for 10 in every 100 tickets that could.</p>
<div class="tbl narrow"><table><tr><th>Over ${num(t.games)} games, at 10 in 100</th><th>Total</th><th>Per game, mean</th></tr>
<tr><td class="lbl">Orders<small>each one the customer's own, on ${ex}</small></td><td><b>${num(Math.round(f.used / 10))}</b></td><td>${perGame(f.used / 10)}</td></tr>
<tr><td class="lbl">Contracts traded in them<small>volume on ${ex}</small></td><td><b>${contracts(f.traded / 10)}</b></td><td>${perGame(f.traded / 1000)}</td></tr>
<tr><td class="lbl">Customers who finish with cash instead of $0<small>their team lost after they used it</small></td><td><b>${num(Math.round(f.lostUsed / 10))}</b></td><td>${perGame(f.lostUsed / 10)}</td></tr>
</table></div>${share}
</section>

<section>${h2(5, "The next step")}
<ol><li><b>Twenty minutes.</b> The full replay on ${ex}'s trades, ticket by ticket and league by league, and how Lock in works.</li>
${next}</ol>
<p class="contact">Michael William, Atticus Trade, Inc. · <a href="mailto:michael@atticustrade.com">michael@atticustrade.com</a></p>
</section>

<h2>Notes</h2>
<ul class="notes">
<li><b>Whose trades.</b> Every trader on the exchange, market makers among them. Nothing public says which trades are customers'.</li>
<li><b>Retail.</b> A ticket that cost $${num(SMALL_USD)} or less. Larger ones would move the price and are left out.</li>
<li><b>A ticket.</b> A purchase of a team to win, between 5¢ and 95¢, followed to the result as if held. One person's three purchases are three tickets.</li>
<li><b>With Lock in.</b> Counted as if every retail ticket used it, at the first price that really traded where it could. The exchange's fee is counted on the purchase and again on the order Lock in places.</li>
${v.notes.map((n) => `<li>${n}</li>`).join("\n")}
<li><b>What this is not.</b> A forecast of how many customers use it, or of whether a customer who keeps something comes back sooner.</li>
</ul>`;
  return page(input, body);
}

function page(input: FirstLookInput, body: string): string {
  return `<!doctype html><html lang="en"><head>${HEAD}
<title>Lock in on ${esc(input.venue.exchange)} · a first look</title>
<style>
${SHARED_STYLE}
${FIRST_STYLE}
</style></head><body><main>
${body}
<footer><p>Nothing on this page places an order. Prepared by Atticus Trade, Inc.</p></footer>
</main></body></html>`;
}
