/**
 * The internal Combos page: the two standing rules replayed on combos that were really bought
 * (combosReplay.ts), from the records that ship with the code. Two views: Crypto.com's exchange,
 * from the record kept of it as it happened (combosRecord.ts), and Kalshi, from a day of its
 * public history read back whole (kalshiCombosRecord.ts). Server-rendered, no script. It is the
 * company's own page: it says what is the exchange's record and what is an estimate, what the
 * record missed, and what it cannot answer.
 */

import { COMBO_BACK_SHARE, COMBO_BREAK_MS, COMBO_FEE_WORDS, COMBO_LIMIT_PERCENT, COMBO_OVER_AFTER_MS, COMBO_SEEN_FOR_MS, COMBO_TRIP_WITHIN_MS, PICK_BANDS, type ComboFacts, type ComboReport, type ComboStory, type ComboTally, type Spread } from "./combosReplay";
import type { KalshiComboRecord } from "./kalshiCombosRecord";
import { MICRO_PER_CENT, PAYOUT } from "./lockMath";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { contracts, dollars, esc, et, num, pct, usd } from "./replayHtml";

/** A price in hundredths of a cent as cents, to the tenth a combo trades in. */
const cents = (price: number): string => `${(price / 100).toFixed(1).replace(/\.0$/, "")}¢`;
/** Micro-dollars as dollars and cents. */
const money = (micro: number): string => dollars(Math.floor(micro / MICRO_PER_CENT + 1e-9));
/** What comes back on each dollar paid. */
const perDollar = (end: number, stake: number): string => (stake > 0 ? `${((end / stake) * 100).toFixed(0)}¢` : "–");
const ratio = (thousandths: number): string => (thousandths / 1000).toFixed(2);
const spread = (s: Spread): string => (s.n ? `<b>${ratio(s.mid)}</b><small>half are between ${ratio(s.low)} and ${ratio(s.high)} · ${num(s.n)} trades</small>` : "–");
const span = (ms: number): string => {
  const m = Math.round(Math.abs(ms) / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
};
/** A length of time in hours, to the tenth. */
const hours = (ms: number): string => (ms / 3_600_000).toFixed(1).replace(/\.0$/, "");

/** What happened to the counted tickets, by whether their picks share a game. Nothing here is estimated. */
function ticketsTable(r: ComboReport): string {
  const row = (label: string, t: ComboFacts): string =>
    `<tr><td class="lbl">${label}</td><td>${num(t.n)}<small>${pct(t.n, r.all.n)} of the tickets</small></td><td>${usd(t.stake)}<small>${contracts(t.qty)} contracts</small></td><td><b>${pct(t.zero, t.n)}</b><small>${num(t.zero)} tickets${t.part ? ` · ${num(t.part)} settled at a part of $1` : ""}</small></td><td>${perDollar(t.hold, t.stake)}</td></tr>`;
  return `<div class="tbl"><table><tr><th>Combos</th><th>Tickets</th><th>Paid<br><small>price and fee</small></th><th>Finished at $0</th><th>Back on each $1 paid<br><small>held to the end</small></th></tr>${row("Every pick in a different game", r.apartAll)}${row("Picks that share a game", r.same)}${row("All", r.all)}</table></div>`;
}

/** Tickets whose picks are all in different games, by how many picks: what the estimated quote says of them. */
function picksTable(r: ComboReport): string {
  const row = (label: string, t: ComboTally): string =>
    `<tr><td class="lbl">${label}</td><td>${num(t.n)}<small>${pct(t.n, r.apart.n)} of them</small></td><td><b>${pct(t.zero, t.n)}</b><small>${num(t.zero)} tickets</small></td><td>${perDollar(t.hold, t.stake)}</td><td>${perDollar(t.soonWorth, t.soonStake)}</td><td>${pct(t.ahead, t.n)}<small>${pct(t.zeroAhead, t.zero)} of the ones that finished at $0</small></td><td>${pct(t.zeroDouble, t.zero)}<small>${num(t.zeroDouble)} of the ones that finished at $0</small></td><td>${pct(t.back, t.n)}</td><td>${pct(t.limit, t.n)}</td></tr>`;
  return `<div class="tbl"><table><tr><th>Picks in the combo</th><th>Tickets</th><th>Finished at $0</th><th>Back on each $1 paid<br><small>held to the end</small></th><th>Sells for, a minute later<br><small>on each $1 paid, after the fee</small></th><th>Worth more than paid<br><small>at some reading, after the fee</small></th><th>Lost after<br>being worth double</th><th>Stake back<br>reached</th><th>The limit<br>closed it</th></tr>${PICK_BANDS.map((b) => (r.bands[b].n ? row(b === "6" ? "6 or more" : b, r.bands[b]) : "")).join("")}${row("All", r.apart)}</table></div>`;
}

function rulesTable(t: ComboTally): string {
  const nothing = (n: number): string => `<b>${pct(n, t.n)}</b><small>${num(n)} of ${num(t.n)} tickets</small>`;
  const hold = `<tr><td class="rule">Hold to the end<small>no rule: what happened</small></td><td>–</td><td>–</td><td>–</td><td>–</td><td>–</td><td>${nothing(t.zero)}</td><td><b>${perDollar(t.hold, t.stake)}</b></td></tr>`;
  const back = `<tr><td class="rule">Stake back<small>sells just enough to return what the ticket cost, at the first quote where that is ${COMBO_BACK_SHARE}% of it or less; the rest rides</small></td><td><b>${num(t.back)}</b> · ${pct(t.back, t.n)}<small>for ${pct(t.backShut, t.back)} of them the chance had gone again within five minutes · ${pct(t.noBack, t.n)} of all were bought too high for it ever to come</small></td><td><b>${num(t.backZero)}</b> · ${pct(t.backZero, t.back)}<small>had paid ${usd(t.backZeroStake)} and got $0</small></td><td><b class="ok">${usd(t.backZeroCash)}</b><small>instead of $0</small></td><td>${num(t.backFull)}<small>${pct(t.backFull, t.back)} of them</small></td><td>${usd(t.backFullGave)}<small>against riding to the full $1</small></td><td>${nothing(t.backNothing)}</td><td><b>${perDollar(t.backEnd, t.stake)}</b></td></tr>`;
  const limit = `<tr><td class="rule">Loss limit at half<small>sells the whole ticket at the first quote at which it is worth ${COMBO_LIMIT_PERCENT}% of what it cost or less</small></td><td><b>${num(t.limit)}</b> · ${pct(t.limit, t.n)}</td><td><b>${num(t.limitZero)}</b> · ${pct(t.limitZero, t.limit)}<small>had paid ${usd(t.limitZeroStake)} and got $0</small></td><td><b class="ok">${usd(t.limitZeroCash)}</b><small>${perDollar(t.limitZeroCash, t.limitZeroStake)} on each $1 paid</small></td><td>${num(t.limitFull)}<small>${pct(t.limitFull, t.limit)} of them</small></td><td>${usd(t.limitFullGave)}<small>against riding to the full $1</small></td><td>${nothing(t.limitNothing)}</td><td><b>${perDollar(t.limitEnd, t.stake)}</b></td></tr>`;
  const both = `<tr><td class="rule">Both, whichever comes first</td><td><b>${num(t.bothBack + t.bothLimit)}</b> · ${pct(t.bothBack + t.bothLimit, t.n)}<small>stake back first ${num(t.bothBack)} · the limit first ${num(t.bothLimit)}</small></td><td>–</td><td>–</td><td>–</td><td>–</td><td>${nothing(t.bothNothing)}</td><td><b>${perDollar(t.bothEnd, t.stake)}</b></td></tr>`;
  return `<div class="tbl"><table><tr><th>Rule</th><th>Tickets it reaches</th><th>Combo then<br>finished at $0</th><th>Kept by those</th><th>Combo then<br>paid $1</th><th>Given up by those</th><th>End with nothing</th><th>Back on<br>each $1 paid</th></tr>${hold}${back}${limit}${both}</table></div>`;
}

function storyHtml(s: ComboStory): string {
  const won = s.value === PAYOUT;
  const kept = s.qty - s.sold;
  const picks = s.picks.map((p) => `<li>${p.against ? "Against: " : ""}${esc(p.name)}${p.came === null ? ' <span class="dim">not played out when the combo settled</span>' : p.came ? " <b>came in</b>" : ' <b class="bad">missed</b>'}</li>`).join("");
  const held = won ? money(s.qty * PAYOUT) : "$0.00";
  const act =
    s.kind === "back"
      ? `<b>${span(s.atMs - s.openedMs)} later</b> the picks' bids put the ticket at ${cents(s.quote)} a contract. Stake back sells ${num(s.sold / 100, 2)} contracts there: <b>${money(s.cash)}</b> back in cash, ${num(kept / 100, 2)} contracts still riding for ${money(kept * PAYOUT)}.`
      : `<b>${span(s.atMs - s.openedMs)} later</b> the picks' bids put the ticket at ${cents(s.quote)} a contract, half of what it cost or less. The limit sells all of it there: <b>${money(s.cash)}</b> back in cash.`;
  const withRule = s.kind === "back" ? money(s.cash + (won ? kept * PAYOUT : 0)) : money(s.cash);
  return `<div class="opt"><h3>${s.kind === "back" ? "Stake back" : "The loss limit"}, and the combo ${won ? "came in" : "missed"}</h3>
<p>Bought ${et(s.openedMs)}: ${num(s.qty / 100, 2)} contracts of a ${s.picks.length}-pick combo at ${cents(s.price)}. That is <b>${money(s.stake)}</b> with the fee.</p>
<ul>${picks}</ul>
<p>${act}</p>
<p class="then">The combo ${won ? "paid $1 a contract" : "finished at $0"}. Held to the end with nothing set: <b${won ? "" : ' class="bad"'}>${held}</b>. With the rule: <b class="ok">${withRule}</b>.</p></div>`;
}

const STYLE = `.opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin:12px 0}.opt{border:1px solid var(--line);border-radius:8px;padding:12px 14px;background:#fff}.opt h3{margin:0 0 6px;font-size:15px}.opt ul{margin:6px 0 8px 18px;padding:0;font-size:13.5px}.then{background:#f3f8f5;border-left:3px solid #0f6b4a;padding:8px 10px;border-radius:4px}td.rule{white-space:normal;min-width:200px;font-weight:500}`;

/**
 * Kalshi's view: what kind of day it was for the picks. Said when the picks came in three
 * points or more above or below what their prices expected, which a combo multiplies.
 */
function dayNote(k: KalshiComboRecord, r: ComboReport): string {
  const c = k.cameIn ?? null;
  if (!c || !c.picks) return "";
  const expected = c.implied / c.picks;
  const came = c.won / c.picks;
  if (Math.abs(came - expected) < 0.03) return "";
  const up = came > expected;
  const back = perDollar(r.all.hold, r.all.stake);
  return `<div class="note"><b>The kind of day it was.</b> ${up ? "The picks people put in their combos came in more often than their prices said they would." : "The picks people put in their combos came in less often than their prices said they would."} Counting each pick once for every purchase that holds it, the prices at the start of the day expected ${pct(c.implied, c.picks)} to come in and ${pct(c.won, c.picks)} did. A combo multiplies that. So held to the end, the tickets on this page got back ${back} on each $1 paid${up ? ", which is far above what a combo returns over many days" : ", which is far below what a combo returns over many days"}. ${up ? "On a day like this, selling early costs holders as a group: the dollar columns in section 4 show it, and on a day the favourites lose they would show the opposite." : "On a day like this, selling early saves holders as a group: the dollar columns in section 4 show it, and on a day the favourites win they would show the opposite."} Read the counts and the shares. Do not read one day's dollars as what the rules earn or cost.</div>`;
}

/**
 * Kalshi's view: how far the sample leans on its most-bought combo. Said only when that one
 * combo is a hundredth of the tickets counted or more.
 */
function mostNote(k: KalshiComboRecord, r: ComboReport): string {
  const m = k.most ?? null;
  if (!m || m.tickets * 100 < r.all.n) return "";
  const w = m.without;
  const how = m.value === null ? "has not settled" : m.value >= PAYOUT ? "came in" : m.value <= 0 ? "finished at $0" : "settled at part of $1";
  const rules =
    m.group === "apart"
      ? ` Of the tickets with every pick in a different game, ${pct(w.apart.zero, w.apart.n)} finish at $0 held to the end without it (${pct(r.apart.zero, r.apart.n)} with it) and ${pct(w.apart.bothNothing, w.apart.n)} end with nothing under both rules (${pct(r.apart.bothNothing, r.apart.n)} with it). Of those that finished at $0, ${pct(w.apart.zeroAhead, w.apart.zero)} had been worth more than was paid (${pct(r.apart.zeroAhead, r.apart.zero)} with it).`
      : "";
  return `<div class="note"><b>One combo, counted many times.</b> A few combos are bought by thousands. The most bought in this sample, ${esc(m.picks.join(" + "))}, was bought ${num(m.tickets)} times for ${usd(m.stake)}, and it ${how}. A sample of one combo in ${num(k.oneIn)} holds such a combo at ${num(k.oneIn)} times its weight, or not at all. Here it is ${pct(m.tickets, r.all.n)} of the tickets counted and ${pct(m.stake, r.all.stake)} of what was paid, so the shares and above all the dollar figures below lean on it. Without it, ${pct(w.all.zero, w.all.n)} of tickets finish at $0 (${pct(r.all.zero, r.all.n)} with it).${rules} What holders sold by hand is counted only on combos with one ticket, so it does not lean on it.</div>`;
}

/**
 * `nav` is the line of links of the internal pages, `views` the line that switches between the
 * two exchanges. `kalshi` is given for the view of Kalshi's day and carries what is its own: the
 * sample and the day's totals. With no record shipped the page says how one is made.
 */
export function renderCombosHtml(r: ComboReport | null, opts: { nav?: string; views?: string; kalshi?: KalshiComboRecord | null } = {}): string {
  const k = opts.kalshi ?? null;
  const onKalshi = opts.kalshi !== undefined;
  const venue = onKalshi ? "Kalshi" : "Crypto.com's exchange";
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Lock in on combos, replayed on real tickets</title>
<style>
${SPORTS_PAGE_STYLE}${STYLE}</style></head><body><main>
${opts.nav ?? ""}<h1>Lock in on combos, replayed on real tickets${onKalshi ? ": Kalshi" : ""}</h1>
${opts.views ?? ""}${
    onKalshi
      ? `<p class="lead">Kalshi makes a market for every combo a customer asks for and publishes every trade in it: the time, the size, the price, and whether the taker bought or sold. Each buy is a real ticket. Kalshi keeps a combo after it settles, so a day can be read back whole, with no hours missing. This page takes the combos bought on one day, follows one in ${k ? num(k.oneIn) : "so many"} to its settlement and works out what stake back and the loss limit would have done. The tickets, their picks, how they settled and the sales holders made are the exchange's own record. What a ticket could have been sold for at a moment nobody asked is an estimate, checked against the real sales in section 3 and used only where it holds. Read-only.</p>`
      : `<p class="lead">Crypto.com's exchange makes a contract for every combo a customer asks for and publishes every trade in it: the time, the size, the price, and whether the taker bought or sold. Each buy is a real ticket. This page follows the tickets bought while the record was being kept to their settlement and works out what stake back and the loss limit would have done. The record was not kept all the time: the hours it missed, and what that does to each figure, are stated where they matter. The tickets, their picks, how they settled and the sales holders made are the exchange's own record. What a ticket could have been sold for at a moment nobody asked is an estimate, checked against the real sales in section 3 and used only where it holds. Read-only.</p>`
  }`;
  const foot = `<footer><p><b>Source.</b> ${
    onKalshi
      ? "Kalshi's public market-data API (api.elections.kalshi.com/trade-api/v2): every trade of the day, each followed combo's market with its picks and how it settled, each pick's market, and each pick's best bid and offer by the minute. No key, no account"
      : "Crypto.com public market-data API of its US exchange (api.crypto.com/fcm/v1/public): the list of open combos with their picks, the trades of each, the picks' best bid and offer, and the feed of settlement values. No credentials loaded"
  }; nothing here can place an order or ask for a quote.</p></footer>
</main></body></html>`;
  if (!r || !r.all.n) {
    return `${head}
<p class="lead"><b>No record is shipped yet.</b> ${
      onKalshi
        ? "<code>scripts/sportsKalshiCombosBuild.ts</code> reads a day of Kalshi's public history and replays it into the file this page reads."
        : "The exchange's public API forgets a combo the moment it settles: its trades and its picks can no longer be asked for. So the record is kept as it happens by <code>scripts/sportsCombosRecord.ts</code>, and <code>scripts/sportsCombosBuild.ts</code> replays it into the file this page reads."
    }</p>
${foot}`;
  }
  const t = r.all;
  const a = r.apart;
  const s = r.sales;
  const overHours = Math.round(COMBO_OVER_AFTER_MS / 3_600_000);
  const breakMin = Math.round(COMBO_BREAK_MS / 60_000);
  const broken = r.stretches > 1;
  const wholeMs = r.toMs - r.fromMs;
  const feeWords = k ? `${r.fee.theta} × price × (1 − price) a contract` : COMBO_FEE_WORDS;
  // what the rules are replayed on, in the words of each view
  const followedWords = broken ? `every pick in a different game, and followed without a break` : `every pick in a different game`;
  const recordSmall = k
    ? `bought ${et(k.buyFromMs)} to ${et(k.buyToMs)} · the picks' books by the minute, ${num(r.readings)} minutes, none missing`
    : broken
      ? `${num(r.readings)} readings of the picks' books · kept for <b>${hours(r.onMs)} of the ${hours(wholeMs)} hours</b>, in ${num(r.stretches)} stretches`
      : `${num(r.readings)} readings of the picks' books, about a minute apart`;
  const body = `<div class="strip"><span>Record <b>${et(r.fromMs)} to ${et(r.toMs)}</b> <small>${recordSmall}</small></span><span>Tickets counted <b>${num(t.n)}</b> <small>${k ? `on one combo in ${num(k.oneIn)} · ${num(k.day.purchases)} purchases of combos that day in all` : `of ${num(r.tickets.all)} purchases on the record`}</small></span><span>Paid for them <b>${usd(t.stake)}</b> <small>${contracts(t.qty)} contracts${k ? ` · ${usd(k.day.buyMicro)} paid for every combo that day, before fees` : ""}</small></span><span>Finished at $0 <b>${pct(t.zero, t.n)}</b> <small>${num(t.zero)} tickets</small></span><span>Sold by their holder before the end <b>${pct(s.soldAll + s.soldPart, s.alone, 1)}</b> <small>${num(s.soldAll + s.soldPart)} of the ${num(s.alone)} where the tape can tell</small></span></div>
<div class="kpis now">
<div><small>Held to the end, every ticket counted</small><b>${pct(t.zero, t.n)} finish at $0</b><small>${perDollar(t.hold, t.stake)} back on each $1 paid on this record</small></div>
<div><small>Holders already sell combos by hand</small><b>${num(s.soldAll)} sold whole, ${num(s.soldPart)} in part</b><small>of ${num(s.alone)} tickets where the tape can tell · ${num(s.soldUp)} of the whole ones for more than was paid</small></div>
<div><small>The rules are replayed on</small><b>${num(a.n)} tickets</b><small>${pct(a.n, t.n)} of those counted: ${followedWords}, where the estimate holds (section 3)</small></div>
<div><small>Of those that finished at $0</small><b>${pct(a.zeroAhead, a.zero)} had been worth more than was paid</b><small>${pct(a.zeroDouble, a.zero)} had been worth double or more · estimated quote, after the fee</small></div>
<div><small>Stake back could have been taken</small><b>${pct(a.back, a.n)} of them</b><small>${num(a.back)} tickets · ${pct(a.backZero, a.back)} of those then finished at $0 · for ${pct(a.backShut, a.back)} the chance was gone again within five minutes</small></div>
<div><small>With both rules set</small><b>${pct(a.bothNothing, a.n)} end with nothing</b><small>against ${pct(a.zero, a.n)} held to the end · estimated quote</small></div>
</div>
${
  k
    ? `<div class="note"><b>The day, and the sample.</b> Purchases are counted from ${et(k.buyFromMs)} to ${et(k.buyToMs)}. In those hours the exchange's tape has ${num(k.day.trades)} trades, ${num(k.day.comboTrades)} of them on combos: ${num(k.day.purchases)} purchases of combos for ${usd(k.day.buyMicro)} before fees, and ${num(k.day.sales)} sales back for ${usd(k.day.sellMicro)}. Every combo is a market of its own and most are bought once or twice, so following each one is a read apiece. This page follows one combo in ${num(k.oneIn)}, chosen by a hash of its ticker, which is a random string the exchange makes: the choice is blind to what the combo is and how it did. Every figure below is of that sample. It is one day, and the dollar figures of one day follow which combos happened to come in.</div>${dayNote(k, r)}${mostNote(k, r)}`
    : broken
      ? `<div class="note"><b>The hours this record missed.</b> The exchange keeps no history of a combo, so the record is only what our keeper read as it happened, and the keeper ran on a machine that was not always on. From ${et(r.fromMs)} to ${et(r.toMs)} is ${hours(wholeMs)} hours. The keeper ran for <b>${hours(r.onMs)}</b> of them, in ${num(r.stretches)} stretches; the longest time it was off was ${span(r.longestGapMs)}. A wait of more than ${breakMin} minutes between two readings is taken as a break. What that means for the figures: tickets bought during a break are not on this page at all. Tickets bought while it ran are counted for how they settled, which the exchange's settlement feed gives in full. The rules, and what holders sold by hand, are worked out only on tickets followed without a break to the end of their last game: <b>${num(r.tickets.followed)} of the ${num(t.n)}</b> counted. Those lean to tickets bought close to their games, since a ticket bought a day ahead is more likely to cross a break.</div>`
      : ""
}

<h2>1 · The tickets</h2>
<p>${k ? "Every taker buy on a followed combo in the hours counted" : "Every taker buy on a combo contract while the record ran"}: that many contracts, at that price, at that moment. Fills of one purchase are taken together. Paid is the price plus the exchange's fee on a combo, ${esc(feeWords)}. Each ticket is followed to settlement as if held, whoever bought it and whatever they did with it after. A combo pays $1 a contract when every pick comes in and $0 when one misses. Nothing in this table is estimated.</p>
${ticketsTable(r)}
<div class="note"><b>Which tickets are counted.</b> ${
    k
      ? `A ticket bought in the hours counted, whose every pick the exchange expected to be decided before the record ends (${et(r.toMs)}), and that has settled. The rule looks only at the schedule. A combo that loses on its first pick settles early, so counting whatever has settled so far would count the losers first. Not counted: ${num(r.tickets.trips)} sold again within a minute for more than was paid (below), ${num(r.tickets.open)} with a pick due after the record ends (a later game, or a season-long market), ${num(r.tickets.unnamed)} with a pick whose market could not be read, ${num(r.tickets.unread)} whose picks had no prices at the purchase, ${num(r.tickets.unsettled)} due by the schedule and not settled.`
      : `A ticket bought after the record began, while the keeper was running and for at least ${Math.round(COMBO_SEEN_FOR_MS / 60_000)} minutes before it next stopped, whose last pick's game started at least ${overHours} hours before the record ends, and that has settled. The rule looks only at the schedule and at when the keeper ran. A combo that loses on its first pick settles early, so counting whatever has settled so far would count the losers first. Not counted: ${num(r.tickets.before)} bought before the record began, ${num(r.tickets.trips)} sold again within a minute for more than was paid (below), ${num(r.tickets.futures)} with a pick on a season-long market, ${num(r.tickets.open)} with a game still to finish, ${num(r.tickets.unnamed)} with a pick the exchange's list did not name, ${num(r.tickets.unread)} bought while the keeper was off or as it stopped, so with no prices read at the purchase, ${num(r.tickets.unsettled)} over by the schedule and not settled yet.${broken ? " Combos made and settled entirely while the keeper was off were never seen and are in none of these counts." : ""}`
  }</div>
<div class="note"><b>Purchases that are not tickets.</b> ${num(r.tickets.trips)} purchases were sold again within ${Math.round(COMBO_TRIP_WITHIN_MS / 1000)} seconds for more than was paid${k ? "" : ": the same size both ways, seconds apart, about a tenth higher, over and over on the same combos"}. That is an automated account working between two prices, not a customer holding a ticket. The purchase and the sale are both left out everywhere on this page.</div>

<h2>2 · What holders did themselves</h2>
<p>The tape carries the taker's side, so a holder selling a combo back is on it. It names no account. So this looks at the ${num(s.alone)} tickets${broken ? " followed without a break" : ""} that are the only ticket on their combo: every sale on that combo afterwards is that holder's.${k ? ` Sales are read to ${et(r.toMs)}.` : ""}</p>
<div class="tbl"><table><tr><th>Tickets alone on their combo</th><th>Sold whole before settlement</th><th>Of those, for more than was paid</th><th>Of those, for the same or less</th><th>Sold whole, and the combo then</th><th>Sold in part, the rest kept</th></tr>
<tr><td><b>${num(s.alone)}</b><small>of ${num(broken ? r.tickets.followed : t.n)} tickets ${broken ? "followed without a break" : "counted"}</small></td><td><b>${num(s.soldAll)}</b> · ${pct(s.soldAll, s.alone, 1)}</td><td><b>${num(s.soldUp)}</b><small>${s.soldUp ? `middle of them: bought at ${cents(s.upPaid)}, sold at ${cents(s.upSold)}` : "–"}</small></td><td><b>${num(s.soldAll - s.soldUp)}</b><small>${s.soldAll - s.soldUp ? `middle of them: bought at ${cents(s.downPaid)}, sold at ${cents(s.downSold)}` : "–"}</small></td><td>finished at $0: ${num(s.soldThenZero)}<small>paid $1: ${num(s.soldThenFull)}</small></td><td><b>${num(s.soldPart)}</b> · ${pct(s.soldPart, s.alone, 1)}<small>${s.soldPart ? `the middle one sold ${s.partShare}% of the ticket · the combo then finished at $0 for ${num(s.partThenZero)}, paid $1 for ${num(s.partThenFull)}` : "–"}</small></td></tr></table></div>
<div class="note"><b>What this shows.</b> A combo can be sold back on this exchange before it settles, and holders do it by hand, by asking for a quote: no combo has a resting book. ${s.soldPart ? "A sale of part with the rest left to ride is on the tape too, and that is what stake back does. It is rare." : "No sale of part of a ticket is in this cohort, so whether one is filled is the question to put to the exchange or the broker."} What the tape cannot say is how small a part a maker will quote, or what a broker's own app lets a customer do.</div>

<h2>3 · The estimate, checked against the record</h2>
<p>Nobody publishes what a combo would have fetched at a moment nobody asked. The replay takes it as the picks' own best bids multiplied together at that reading (a pick taken against counts for $1 less its offer, a settled pick for what it settled at). The record tests that. Every real purchase is set against the product of its picks' offers at that minute, and every real sale against the product of their bids. A figure of 1.00 means the trade was at exactly the product.</p>
<div class="tbl"><table><tr><th>Combos</th><th>Bought, over the product of the picks' offers</th><th>Sold, over the product of the picks' bids</th><th>So</th></tr>
<tr><td class="lbl">Every pick in a different game</td><td>${spread(r.check.apart.bought)}</td><td>${spread(r.check.apart.sold)}</td><td class="rule">${k ? "Read the two figures: the nearer to 1.00, the nearer the product is to what the makers quote. The rules are replayed on these tickets." : "The product is what the makers quote, both ways. The rules are replayed on these tickets."}</td></tr>
<tr><td class="lbl">Picks that share a game</td><td>${spread(r.check.same.bought)}</td><td>${spread(r.check.same.sold)}</td><td class="rule">${k ? "One pick says something about another, and the makers price that. The rules are not replayed on these tickets." : "The product is not what they trade at. The rules are not replayed on these tickets."}</td></tr></table></div>
<div class="note"><b>How to read it.</b> Where picks share a game one pick says something about another (a player to score 20 and the same player to score 25), the makers price that, and the combo trades away from the product: above it when bought, and once the games are on, often far below it when sold. No public price says by how much. So the ${num(r.same.n)} tickets of that kind are counted in sections 1 and 2 for what happened to them, and left out of the rules. An exchange or a broker holds the quotes that would settle it. Half of the real sales were below the middle figure in the table: a rule's sale at the product is the middle of what holders got, not a floor.${r.sharePercent !== 100 ? ` The quote is taken at ${r.sharePercent}% of the product.` : ""}</div>

<h2>4 · The two rules, on tickets whose picks are all in different games</h2>
<p>${num(a.n)} tickets${broken ? `, each followed without a break from its purchase to ${overHours} hours after its last game started. The ${num(r.apartAll.n - a.n)} other tickets of this kind crossed a break and are left out: across a break a rule would act late, at whatever the price was when the keeper came back, and stake back taken late is taken at a better price than a standing rule would have had` : ""}. The same two rules as on a single contract, each set when the ticket is bought and taken at the first reading that meets it, so neither uses hindsight. A quote counts from 1¢ to 99¢. The exchange's fee is taken off every sale.</p>
${rulesTable(a)}
<div class="note"><b>How to read it.</b> The counts and shares are the result. The dollar columns follow which combos came in ${k ? "that day" : "while the record ran"} and will move from ${k ? "day to day" : "night to night"}: a handful of long tickets that came in can move "back on each $1 paid" by many cents. No rule here makes money for holders as a group: every sale is at the market's price less the fee. What a rule changes is who ends the night with nothing. A combo with picks in several games is worth more each time a pick comes in, which is when stake back is reached, and it fades as a pick goes wrong, which is when the limit closes it.</div>
<h3>By the number of picks</h3>
<p>The fifth column is what turning round costs: the quote at the first reading after the purchase, less the fee, on each dollar paid. It is the picks' spreads multiplied together and two fees. Stake back has to climb out of that first.</p>
${picksTable(r)}

${r.stories.length ? `<h2>5 · Tickets from the record</h2>
<p>Real tickets of an ordinary size, every pick in a different game, with what the rule would have done. The prices at which the rule acts are the estimate of section 3.</p>
<div class="opts">${r.stories.map(storyHtml).join("")}</div>` : ""}

<h2>Notes and limits</h2>
<ul class="limits">
${
  k
    ? `<li><b>One day.</b> Purchases from ${et(k.buyFromMs)} to ${et(k.buyToMs)}, a Sunday of the NFL season. Another day has other games and other results. Kalshi keeps its history, so any day can be read the same way.</li>
<li><b>A sample.</b> One combo in ${num(k.oneIn)}, chosen by a hash of its ticker. The shares on this page are of the sample and carry a sample's error; the counts are of the sample, not of the exchange. The day's totals over every combo are in the note at the top.</li>
<li><b>Whose tickets.</b> The whole exchange: Kalshi's own app and every broker that sends orders to it. The tape does not say which trade came from which.</li>
<li><b>What a ticket is.</b> A taker's buy on a combo's market: the fills of one moment taken together.</li>
<li><b>The quote is an estimate.</b> It is the product of the picks' best bids at the end of each minute, as the exchange's own minute lines give them. A pick with no bid at a minute means no quote there. Within a minute a price can pass a level and come back unseen, and a limit taken at a minute's end is taken at that price, which can be under the level.</li>
<li><b>Tickets under a cent or two.</b> Combos on Kalshi trade below 1¢ a contract. The estimate counts only from 1¢ to 99¢, so a rule never acts on a quote under 1¢: the limit on a ticket bought for under about 2¢ does not close it, and that ticket is counted as held. This leaves the rules doing less than they might, not more.</li>
<li><b>When a ticket is over.</b> The exchange does not publish when a game starts. It gives the time it expects each pick to be decided, set from the schedule, and that is what the counting rule uses.</li>`
    : `<li><b>Why the record is short.</b> The exchange's public API forgets a combo the moment it settles: its trades and its picks can no longer be asked for, and only a line in the settlement feed is left. There is no public history to go back over. This record began ${et(r.fromMs)} and holds what the keeper read while it ran${broken ? `: ${hours(r.onMs)} of ${hours(wholeMs)} hours` : ""}.</li>
${broken ? `<li><b>What the missed hours do.</b> Games played while the keeper was off have tickets missing: the ones bought in those hours. So this is not every ticket of the week, and no figure here should be read as the week's total. The shares are of the tickets the keeper saw bought. The rules and the holders' own sales use only tickets followed without a break, which is why they stand on fewer tickets than section 1.</li>` : ""}
<li><b>Whose tickets.</b> The whole exchange: every broker and app that sends orders to it. The tape does not say which trade came from which, so a broker's own share is a question for that broker.</li>
<li><b>What a ticket is.</b> A taker's buy on a combo contract. The same combo asked for by two customers is one contract with two buys, and each buy is a ticket.</li>
<li><b>The quote is an estimate.</b> It is the product of the picks' best bids, read about once a minute while the keeper ran. A pick with no bid at a reading means no quote there. Between readings a price can pass a level and come back unseen, and a limit taken at a reading is taken at that reading's price, which can be under the level.</li>`
}
<li><b>Size.</b> The picks' bids are for the size resting on their books. A large ticket would be quoted lower than shown.</li>
<li><b>Fees.</b> The exchange's published fee on a combo, ${esc(feeWords)}, on the purchase and on each sale before settlement, nothing at settlement. A broker's own commission is not public and is not counted.</li>
<li><b>Picks cancelled or tied.</b> The exchange settles such a pick at a part of $1 and the combo carries on, so a few combos settle between $0 and $1. They are counted at what they paid.</li>
${k ? "" : `<li><b>The last seconds of a combo.</b> A combo's trades are read about every half minute. One made in the seconds before it settles can be missed, since the exchange no longer gives them once it has.</li>`}
<li><b>What this is not.</b> A count of how many holders would set a rule. That needs the product in front of customers.</li>
</ul>`;
  return `${head}
${body}
${foot}`;
}
