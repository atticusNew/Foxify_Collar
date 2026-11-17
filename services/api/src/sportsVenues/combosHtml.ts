/**
 * The internal Combos page: the two standing rules replayed on combos that were really bought on
 * Crypto.com's exchange (combosReplay.ts), from the record that ships with the code
 * (combosRecord.ts). Server-rendered, no script. It is the company's own page: it says what is
 * the exchange's record and what is an estimate, and what the record cannot answer.
 */

import { COMBO_BACK_SHARE, COMBO_FEE_WORDS, COMBO_LIMIT_PERCENT, COMBO_OVER_AFTER_MS, COMBO_TRIP_WITHIN_MS, PICK_BANDS, type ComboFacts, type ComboReport, type ComboStory, type ComboTally, type Spread } from "./combosReplay";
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

/** What happened to the counted tickets, by whether their picks share a game. Nothing here is estimated. */
function ticketsTable(r: ComboReport): string {
  const row = (label: string, t: ComboFacts): string =>
    `<tr><td class="lbl">${label}</td><td>${num(t.n)}<small>${pct(t.n, r.all.n)} of the tickets</small></td><td>${usd(t.stake)}<small>${contracts(t.qty)} contracts</small></td><td><b>${pct(t.zero, t.n)}</b><small>${num(t.zero)} tickets${t.part ? ` · ${num(t.part)} settled at a part of $1` : ""}</small></td><td>${perDollar(t.hold, t.stake)}</td></tr>`;
  return `<div class="tbl"><table><tr><th>Combos</th><th>Tickets</th><th>Paid<br><small>price and fee</small></th><th>Finished at $0</th><th>Back on each $1 paid<br><small>held to the end</small></th></tr>${row("Every pick in a different game", r.apart)}${row("Picks that share a game", r.same)}${row("All", r.all)}</table></div>`;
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

/** `nav` is the line of links of the internal pages. With no record shipped the page says how one is made. */
export function renderCombosHtml(r: ComboReport | null, opts: { nav?: string } = {}): string {
  const head = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Lock in on combos, replayed on real tickets</title>
<style>
${SPORTS_PAGE_STYLE}${STYLE}</style></head><body><main>
${opts.nav ?? ""}<h1>Lock in on combos, replayed on real tickets</h1>
<p class="lead">Crypto.com's exchange makes a contract for every combo a customer asks for and publishes every trade in it: the time, the size, the price, and whether the taker bought or sold. Each buy is a real ticket. This page follows every ticket bought while the record was running to its settlement and works out what stake back and the loss limit would have done. The tickets, their picks, how they settled and the sales holders made are the exchange's own record. What a ticket could have been sold for at a moment nobody asked is an estimate, checked against the real sales in section 3 and used only where it holds. Read-only.</p>`;
  const foot = `<footer><p><b>Source.</b> Crypto.com public market-data API of its US exchange (api.crypto.com/fcm/v1/public): the list of open combos with their picks, the trades of each, the picks' best bid and offer, and the feed of settlement values. No credentials loaded; nothing here can place an order or ask for a quote.</p></footer>
</main></body></html>`;
  if (!r || !r.all.n) {
    return `${head}
<p class="lead"><b>No record is shipped yet.</b> The exchange's public API forgets a combo the moment it settles: its trades and its picks can no longer be asked for. So the record is kept as it happens by <code>scripts/sportsCombosRecord.ts</code>, and <code>scripts/sportsCombosBuild.ts</code> replays it into the file this page reads.</p>
${foot}`;
  }
  const t = r.all;
  const a = r.apart;
  const s = r.sales;
  const overHours = Math.round(COMBO_OVER_AFTER_MS / 3_600_000);
  const body = `<div class="strip"><span>Record <b>${et(r.fromMs)} to ${et(r.toMs)}</b> <small>${num(r.readings)} readings of the picks' books, about a minute apart</small></span><span>Tickets counted <b>${num(t.n)}</b> <small>of ${num(r.tickets.all)} purchases on the record</small></span><span>Paid for them <b>${usd(t.stake)}</b> <small>${contracts(t.qty)} contracts</small></span><span>Finished at $0 <b>${pct(t.zero, t.n)}</b> <small>${num(t.zero)} tickets</small></span><span>Sold by their holder before the end <b>${pct(s.soldAll + s.soldPart, s.alone, 1)}</b> <small>${num(s.soldAll + s.soldPart)} of the ${num(s.alone)} where the tape can tell</small></span></div>
<div class="kpis now">
<div><small>Held to the end, every ticket</small><b>${pct(t.zero, t.n)} finish at $0</b><small>${perDollar(t.hold, t.stake)} back on each $1 paid while the record ran</small></div>
<div><small>Holders already sell combos by hand</small><b>${num(s.soldAll)} sold whole, ${num(s.soldPart)} in part</b><small>of ${num(s.alone)} tickets where the tape can tell · ${num(s.soldUp)} of the whole ones for more than was paid</small></div>
<div><small>The rules are replayed on</small><b>${num(a.n)} tickets</b><small>${pct(a.n, t.n)} of those counted: every pick in a different game, where the estimate holds (section 3)</small></div>
<div><small>Of those that finished at $0</small><b>${pct(a.zeroAhead, a.zero)} had been worth more than was paid</b><small>${pct(a.zeroDouble, a.zero)} had been worth double or more · estimated quote, after the fee</small></div>
<div><small>Stake back could have been taken</small><b>${pct(a.back, a.n)} of them</b><small>${num(a.back)} tickets · ${pct(a.backZero, a.back)} of those then finished at $0 · for ${pct(a.backShut, a.back)} the chance was gone again within five minutes</small></div>
<div><small>With both rules set</small><b>${pct(a.bothNothing, a.n)} end with nothing</b><small>against ${pct(a.zero, a.n)} held to the end</small></div>
</div>

<h2>1 · The tickets</h2>
<p>Every taker buy on a combo contract while the record ran: that many contracts, at that price, at that moment. Fills of one purchase are taken together. Paid is the price plus the exchange's fee on a combo, ${esc(COMBO_FEE_WORDS)}. Each ticket is followed to settlement as if held, whoever bought it and whatever they did with it after. A combo pays $1 a contract when every pick comes in and $0 when one misses. Nothing in this table is estimated.</p>
${ticketsTable(r)}
<div class="note"><b>Which tickets are counted.</b> A ticket bought after the record began, whose last pick's game started at least ${overHours} hours before the record ends, and that has settled. The rule looks only at the schedule. A combo that loses on its first pick settles early, so counting whatever has settled so far would count the losers first. Not counted: ${num(r.tickets.before)} bought before the record began, ${num(r.tickets.trips)} sold again within a minute for more than was paid (below), ${num(r.tickets.futures)} with a pick on a season-long market, ${num(r.tickets.open)} with a game still to finish, ${num(r.tickets.unnamed)} with a pick the exchange's list did not name, ${num(r.tickets.unread)} whose picks had no prices read at the purchase, ${num(r.tickets.unsettled)} over by the schedule and not settled yet.</div>
<div class="note"><b>Purchases that are not tickets.</b> ${num(r.tickets.trips)} purchases were sold again within ${Math.round(COMBO_TRIP_WITHIN_MS / 1000)} seconds for more than was paid: the same size both ways, seconds apart, about a tenth higher, over and over on the same combos. That is an automated account working between two prices, not a customer holding a ticket. The purchase and the sale are both left out everywhere on this page.</div>

<h2>2 · What holders did themselves</h2>
<p>The tape carries the taker's side, so a holder selling a combo back is on it. It names no account. So this looks at the ${num(s.alone)} counted tickets that are the only ticket on their combo: every sale on that combo afterwards is that holder's.</p>
<div class="tbl"><table><tr><th>Tickets alone on their combo</th><th>Sold whole before settlement</th><th>Of those, for more than was paid</th><th>Of those, for the same or less</th><th>Sold whole, and the combo then</th><th>Sold in part, the rest kept</th></tr>
<tr><td><b>${num(s.alone)}</b><small>of ${num(t.n)} tickets counted</small></td><td><b>${num(s.soldAll)}</b> · ${pct(s.soldAll, s.alone, 1)}</td><td><b>${num(s.soldUp)}</b><small>${s.soldUp ? `middle of them: bought at ${cents(s.upPaid)}, sold at ${cents(s.upSold)}` : "–"}</small></td><td><b>${num(s.soldAll - s.soldUp)}</b><small>${s.soldAll - s.soldUp ? `middle of them: bought at ${cents(s.downPaid)}, sold at ${cents(s.downSold)}` : "–"}</small></td><td>finished at $0: ${num(s.soldThenZero)}<small>paid $1: ${num(s.soldThenFull)}</small></td><td><b>${num(s.soldPart)}</b> · ${pct(s.soldPart, s.alone, 1)}<small>${s.soldPart ? `the middle one sold ${s.partShare}% of the ticket · the combo then finished at $0 for ${num(s.partThenZero)}, paid $1 for ${num(s.partThenFull)}` : "–"}</small></td></tr></table></div>
<div class="note"><b>What this shows.</b> A combo can be sold back on this exchange before it settles, and holders do it by hand, by asking for a quote: no combo has a resting book. ${s.soldPart ? "A sale of part with the rest left to ride is on the tape too, and that is what stake back does. It is rare." : "No sale of part of a ticket is in this cohort, so whether one is filled is the question to put to the exchange or the broker."} What the tape cannot say is how small a part a maker will quote, or what a broker's own app lets a customer do.</div>

<h2>3 · The estimate, checked against the record</h2>
<p>Nobody publishes what a combo would have fetched at a moment nobody asked. The replay takes it as the picks' own best bids multiplied together at that reading (a pick taken against counts for $1 less its offer, a settled pick for what it settled at). The record tests that. Every real purchase is set against the product of its picks' offers at that minute, and every real sale against the product of their bids. A figure of 1.00 means the trade was at exactly the product.</p>
<div class="tbl"><table><tr><th>Combos</th><th>Bought, over the product of the picks' offers</th><th>Sold, over the product of the picks' bids</th><th>So</th></tr>
<tr><td class="lbl">Every pick in a different game</td><td>${spread(r.check.apart.bought)}</td><td>${spread(r.check.apart.sold)}</td><td class="rule">The product is what the makers quote, both ways. The rules are replayed on these tickets.</td></tr>
<tr><td class="lbl">Picks that share a game</td><td>${spread(r.check.same.bought)}</td><td>${spread(r.check.same.sold)}</td><td class="rule">The product is not what they trade at. The rules are not replayed on these tickets.</td></tr></table></div>
<div class="note"><b>How to read it.</b> Where picks share a game one pick says something about another (a player to score 20 and the same player to score 25), the makers price that, and the combo trades away from the product: above it when bought, and once the games are on, often far below it when sold. No public price says by how much. So the ${num(r.same.n)} tickets of that kind are counted in sections 1 and 2 for what happened to them, and left out of the rules. An exchange or a broker holds the quotes that would settle it.${r.sharePercent !== 100 ? ` The quote is taken at ${r.sharePercent}% of the product.` : ""}</div>

<h2>4 · The two rules, on tickets whose picks are all in different games</h2>
<p>${num(a.n)} tickets. The same two rules as on a single contract, each set when the ticket is bought and taken at the first reading that meets it, so neither uses hindsight. A quote counts from 1¢ to 99¢. The exchange's fee is taken off every sale.</p>
${rulesTable(a)}
<div class="note"><b>How to read it.</b> The counts and shares are the result. The dollar columns follow which combos came in while the record ran and will move from night to night. No rule here makes money for holders as a group: every sale is at the market's price less the fee. What a rule changes is who ends the night with nothing. A combo with picks in several games is worth more each time a pick comes in, which is when stake back is reached, and it fades as a pick goes wrong, which is when the limit closes it.</div>
<h3>By the number of picks</h3>
<p>The fifth column is what turning round costs: the quote at the first reading after the purchase, less the fee, on each dollar paid. It is the picks' spreads multiplied together and two fees. Stake back has to climb out of that first.</p>
${picksTable(r)}

${r.stories.length ? `<h2>5 · Tickets from the record</h2>
<p>Real tickets of an ordinary size, every pick in a different game, with what the rule would have done. The prices at which the rule acts are the estimate of section 3.</p>
<div class="opts">${r.stories.map(storyHtml).join("")}</div>` : ""}

<h2>Notes and limits</h2>
<ul class="limits">
<li><b>Why the record is short.</b> The exchange's public API forgets a combo the moment it settles: its trades and its picks can no longer be asked for, and only a line in the settlement feed is left. There is no public history to go back over. This record began ${et(r.fromMs)} and holds what has been kept since. Every night kept adds to it.</li>
<li><b>Whose tickets.</b> The whole exchange: every broker and app that sends orders to it. The tape does not say which trade came from which, so a broker's own share is a question for that broker.</li>
<li><b>What a ticket is.</b> A taker's buy on a combo contract. The same combo asked for by two customers is one contract with two buys, and each buy is a ticket.</li>
<li><b>The quote is an estimate.</b> It is the product of the picks' best bids, read about once a minute (the longest wait between two readings was ${span(r.longestGapMs)}). A pick with no bid at a reading means no quote there. Between readings a price can pass a level and come back unseen, and a limit taken at a reading is taken at that reading's price, which can be under the level.</li>
<li><b>Size.</b> The picks' bids are for the size resting on their books. A large ticket would be quoted lower than shown.</li>
<li><b>Fees.</b> The exchange's published fee on a combo, ${esc(COMBO_FEE_WORDS)}, on the purchase and on each sale before settlement, nothing at settlement. A broker's own commission is not public and is not counted.</li>
<li><b>Picks cancelled or tied.</b> The exchange settles such a pick at a part of $1 and the combo carries on, so a few combos settle between $0 and $1. They are counted at what they paid.</li>
<li><b>The last seconds of a combo.</b> A combo's trades are read about every half minute. One made in the seconds before it settles can be missed, since the exchange no longer gives them once it has.</li>
<li><b>What this is not.</b> A count of how many holders would set a rule. That needs the product in front of customers.</li>
</ul>`;
  return `${head}
${body}
${foot}`;
}
