/**
 * The hedge of a position, as a page (playHedge.ts): a form for the position, and the plan
 * worked on the prices being read at that moment. Nothing on it places an order.
 */

import { HEDGE_LABEL, type HedgePlan, type HedgeRung, type HedgeSale } from "./playHedge";
import { SPORTS_PAGE_STYLE } from "./reportHtml";
import { esc, num } from "./replayHtml";
import { VENUE_NAME, type Venue } from "./types";

export interface HedgeView {
  /** the key that opened the page, kept in its form */
  key: string;
  /** where the play page is, for the way back */
  back: string;
  games: Array<{ key: string; away: string; home: string }>;
  tradable: readonly Venue[];
  /** what was asked, as it was typed */
  asked: Record<string, string>;
  error: string | null;
  plan: HedgePlan | null;
  game: { key: string; away: string; home: string; begun: boolean } | null;
  /** what the reach rates stand on, in words; null when there is no history on this service */
  history: string | null;
}

const venue = (v: string): string => VENUE_NAME[v as Venue] ?? v;
const cents = (units: number | null): string => (units === null ? "n/a" : `${num(units / 100, 2)}¢`);
const usd = (micro: number): string => `${micro < 0 ? "−" : ""}$${(Math.round(Math.abs(micro) / 10_000) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money = (micro: number | null): string => (micro === null ? "n/a" : `<span class="${micro > 0 ? "ok" : micro < 0 ? "bad" : ""}">${usd(micro)}</span>`);
const count = (qty: number | null): string => (qty === null ? "n/a" : num(qty / 100, 2));
const pct = (x: number | null): string => (x === null ? "n/a" : `${num(x * 100)}%`);

const saleRow = (label: string, s: HedgeSale | null): string =>
  s
    ? `<tr><td class="lbl">${esc(label)}</td><td style="white-space:normal">${s.legs.map((l) => `${l.how === "sell" ? "sell" : "buy the other club"} ${count(l.qty)} at ${cents(l.price)} on ${esc(venue(l.venue))}<small>${cents(l.net)} a contract after the fee</small>`).join("")}${s.short ? `<small class="bad">the books hold too little at their best prices</small>` : ""}</td><td>${count(s.sold)}</td><td>${money(s.ifLoses)}</td><td>${money(s.ifWins)}</td><td>${pct(s.kept)}</td><td>${s.underFair === null ? "n/a" : s.underFair > 0 ? `${money(-s.underFair)}<small>under fair</small>` : `${money(-s.underFair)}<small>at or over fair</small>`}</td></tr>`
    : "";

const rungRow = (r: HedgeRung, label: string): string =>
  r.price === null
    ? `<tr><td class="lbl">${esc(label)}</td><td colspan="7" class="dim">no price that can be rested keeps that much</td></tr>`
    : `<tr><td class="lbl">${esc(label)}</td><td>${cents(r.price)}${r.thereNow ? `<small class="ok">the bid is there now</small>` : r.atOffer ? `<small>the best offer now</small>` : ""}</td><td>${cents(r.net)}</td><td>${count(r.sell)}</td><td>${money(r.ifWins)}</td><td>${r.atOrOverFair === null ? "n/a" : r.atOrOverFair ? `<span class="ok">yes</span>` : `<span class="bad">no</span>`}</td><td>${r.thereNow ? "there" : r.atOffer ? "when a buyer takes it" : pct(r.fairChance)}</td><td style="white-space:normal;min-width:230px">${r.reach ? `traded through in ${pct(r.reach.through)} of ${num(r.reach.games)} ${r.reach.of ? `${esc(r.reach.of)} ` : ""}games${r.stakeLost ? `<br><b>stake lost in ${pct(r.stakeLost.resting)}</b> with it resting, ${pct(r.stakeLost.held)} held to the end` : ""}<small>${r.reach.touched > 0 ? `${pct(r.reach.touched)} more touched it; ` : ""}${r.reach.minutes === null ? "" : `middle wait ${num(r.reach.minutes)} min; `}${r.reach.thenLost === null ? "" : `${pct(r.reach.thenLost)} of those reached then lost; `}from ${num(r.reach.price)}¢ to ${num(r.reach.level)}¢</small>` : r.thereNow || r.atOffer ? "" : `<span class="dim">no history for it</span>`}</td></tr>`;

export function renderHedgeHtml(v: HedgeView): string {
  const a = v.asked;
  const field = (name: string, label: string, hint: string, width = 90): string => `<label style="display:inline-block;margin:0 14px 8px 0">${esc(label)}<br><input name="${name}" value="${esc(a[name] ?? "")}" placeholder="${esc(hint)}" style="width:${width}px;padding:4px"></label>`;
  const p = v.plan;
  const g = v.game;
  const club = p && g ? (p.position.side === "away" ? g.away : g.home) : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer"><title>The hedge of a position</title>
<style>${SPORTS_PAGE_STYLE}</style></head><body><main>
<nav style="font-size:13px;margin:0 0 10px;color:#6b7280"><a href="${esc(v.back)}">In play</a> · <b>The hedge of a position</b></nav>
<h1>The hedge of a position</h1>
<p class="lead">A position held on a venue an order can be placed on, and what it takes now to stop being able to lose: the least sold that brings the stake back, by the route that fetches most, set against the fair price, with the orders a sharp would rest instead and how often the season shows them reached.</p>
<p class="dim">${esc(HEDGE_LABEL)} Nothing can bring the loss to nothing at the moment of the bet: until the price has moved your way only the size of the bet limits it.</p>
<form method="get" style="margin:14px 0">
<input type="hidden" name="k" value="${esc(v.key)}">
<label style="display:inline-block;margin:0 14px 8px 0">Game<br><select name="key" style="padding:4px">${v.games.length ? v.games.map((x) => `<option value="${esc(x.key)}"${x.key === a.key ? " selected" : ""}>${esc(x.away)} at ${esc(x.home)}</option>`).join("") : `<option value="">no game is being read</option>`}</select></label>
<label style="display:inline-block;margin:0 14px 8px 0">Held on<br><select name="venue" style="padding:4px">${v.tradable.map((x) => `<option value="${x}"${x === a.venue ? " selected" : ""}>${esc(venue(x))}</option>`).join("")}</select></label>
${field("side", "Club", "away, home or its code")}${field("contracts", "Contracts", "100")}${field("cost", "Cost of one, ¢, fee in", "33")}${field("fair", "Your fair price, ¢", "the venues' middle")}${field("keep", "Shares of the win to keep, %", "25,50,75", 130)}
<br><button type="submit" style="padding:6px 16px">Work it</button>
</form>
${v.error ? `<p class="bad">${esc(v.error)}</p>` : ""}
${
  p && g
    ? `<h2>${esc(count(p.position.qty))} of ${esc(club)} on ${esc(venue(p.position.venue))} at ${cents(p.position.cost)}</h2>
<div class="strip"><span>Stake <b>${usd(p.stake)}</b></span><span>Pays if it wins <b>${usd(p.fullWin)}</b></span><span>${esc(venue(p.position.venue))} now <b>${p.now ? `${cents(p.now.bid)} bid, ${cents(p.now.ask)} offered` : "not being read"}</b></span><span>Fair price <b>${cents(p.fair)}</b> <small>${a.fair ? "yours" : "the middle of the venues being read"}</small></span><span>The game <b>${g.begun ? "is under way" : "has not begun"}</b></span></div>
<h2>What a sharp would do</h2>
${p.words.map((w) => `<p>${esc(w)}</p>`).join("")}
${
  p.stakeBack || p.out
    ? `<h2>Taking a price that is there</h2>
<div class="tbl"><table><thead><tr><th>Sale</th><th>How</th><th>Contracts sold</th><th>If it loses</th><th>If it wins</th><th>Of the win kept</th><th>Against the fair price</th></tr></thead><tbody>${p.stakeBack && p.stakeBack.covers ? saleRow("The least that brings the stake back", p.stakeBack) : p.stakeBack && p.stakeBack.short ? saleRow("What the books hold at their best prices: the stake is not back", p.stakeBack) : ""}${saleRow(p.out && !p.out.covers ? "Everything: the stake is not back" : "Everything", p.out)}</tbody></table></div>
${p.hold ? `<p class="dim">Held to the end, the position is worth ${money(p.hold.worth)} over its cost on average at the fair price, and the whole stake is lost ${pct(p.hold.loses)} of the time.</p>` : ""}`
    : ""
}
${
  p.routes.length
    ? `<h3>The routes, the one that fetches most first</h3>
<div class="tbl"><table><thead><tr><th>Route</th><th>Venue</th><th>Price</th><th>A contract of yours fetches</th><th>Contracts there</th><th>Read</th></tr></thead><tbody>${p.routes.map((r) => `<tr><td class="lbl">${r.how === "sell" ? "Sell it" : "Buy the other club"}</td><td>${esc(venue(r.venue))}</td><td>${cents(r.price)}</td><td>${cents(r.net)}</td><td>${count(r.size)}</td><td>${r.ageMs === null ? "n/a" : `${num(r.ageMs / 1000, 1)} s ago`}</td></tr>`).join("")}</tbody></table></div>
<p class="dim">Buying the other club leaves one contract of each, which pay $1 between them whoever wins. Across two venues that dollar comes when both have settled, and both must settle the game the same way.</p>`
    : ""
}
<h2>Orders to rest instead</h2>
<p class="dim">Each rung is an order to sell on ${esc(venue(p.position.venue))}, sized to bring the whole stake back when it is filled, and named by the share of the win it leaves riding. "A fair price gets there" is the fair price now over the level: how often a price that was fair and moved without jumps would reach it. The season's column is how often Kalshi's one-minute bars show a level that far off traded through from a price like this one${v.history ? ` (${esc(v.history)})` : ""}: under the fair figure, the price tends to jump over the rung or fall short of it. With it, the point of the order: in how many of those games the stake was lost with it resting, beside how many held to the end.${p.position.venue === "kalshi" ? " Kalshi cancels resting orders when a market it paused reopens: a rung has to be put back." : ""} A sportsbook taking the game off its board is a reason to pull a rung until the price is back.</p>
<div class="tbl"><table><thead><tr><th>Rung</th><th>Rest at</th><th>Fetches after the maker's fee</th><th>Contracts</th><th>If it wins after</th><th>At or over fair</th><th>A fair price gets there</th><th>The season</th></tr></thead><tbody>${p.rest ? rungRow(p.rest, `The stake back at the least price not under fair (${pct(p.rest.keep)} kept)`) : ""}${p.ladder.map((r) => rungRow(r, `Keep ${pct(r.keep)} of the win`)).join("")}</tbody></table></div>`
    : ""
}
</main></body></html>`;
}
