/**
 * Two sections of the play record's page (playHtml.ts): the sportsbooks beside the venues
 * (playRef.ts) and the fair price tested (playFair.ts). Every figure is from the record; where
 * a row stands on too few games to lean on, the row says so.
 */

import { FAIR_FEW_FILLS, FAIR_FEW_GAMES, FAIR_FEW_RESULTS, FAIR_WAYS, type FairRow, type PlayFairSum } from "./playFair";
import type { PlayRefSum } from "./playRef";
import { esc, num } from "./replayHtml";
import { VENUE_NAME, type Venue } from "./types";

const venue = (v: string): string => VENUE_NAME[v as Venue] ?? v;
const wait = (ms: number | null): string => (ms === null ? "n/a" : Math.abs(ms) < 1000 ? `${num(ms)} ms` : `${num(ms / 1000, 1)} s`);
const signed = (c: number | null, places = 2): string => (c === null ? "n/a" : `<span class="${c > 0 ? "ok" : c < 0 ? "bad" : ""}">${c > 0 ? "+" : c < 0 ? "−" : ""}${num(Math.abs(c), places)}¢</span>`);
const pct = (x: number | null): string => (x === null ? "n/a" : `${num(x * 100)}%`);
const giveOrTake = (se: number | null, unit = ""): string => (se === null ? "" : ` <small style="display:inline">± ${num(se, unit === "%" ? 0 : 2)}${unit}</small>`);
const bookName = (id: string): string => id.split("_").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");
/** a way, a venue or a book, as the page names it */
const source = (s: string): string => (s.startsWith("venue:") ? `${venue(s.slice(6))} alone` : s.startsWith("book:") ? `${bookName(s.slice(5))}, margin out` : WAY_WORDS[s] ?? s);
const WAY_WORDS: Record<string, string> = {
  median: "The middle of the others (in use)",
  mean: "Their average",
  tight: "Weighted to the tighter book",
  fresh: "Weighted to the one that last moved",
  keen: "Both of those",
  weights: "By the weights given",
};
const HOW_WORDS: Record<string, string> = { power: "both prices raised to the one power that makes them add to $1", additive: "half the margin off each price", proportional: "each price divided by their sum" };

/** Section: the sportsbooks beside the venues. `jumps`: where the page it is on shows the jumps. */
export function booksSection(r: PlayRefSum | undefined, jumps = "section 2"): string {
  if (!r || !r.games) return `<p class="dim">No game in this window holds a sportsbook price: the reference feed was off, or these games were recorded before it was on. The books are a reference only: nothing here reaches a signal that is sent.</p>`;
  const sec = r.windowMs / 1000;
  const rows = r.books;
  const pairs = rows.flatMap((b) => b.pairs.map((p) => ({ book: b.book, ...p })));
  const offs = rows.filter((b) => b.off.count > 0);
  return `<p><b>${num(r.games)}</b> of ${num(r.of)} game${r.of === 1 ? "" : "s"} in this window ${r.games === 1 ? "holds" : "hold"} the sportsbooks' prices. A book's two prices add to more than $1; the margin is taken out by ${esc(HOW_WORDS[r.how] ?? r.how)}. The books are a reference only: nothing here reaches a signal that is sent.</p>
<div class="tbl"><table><thead><tr><th>Book</th><th>Games</th><th>Prices kept</th><th>The feed reads it every</th><th>On its board</th><th>Its margin</th><th>The three ways of taking it out, apart by at most</th><th>Its price less the venues' middle</th><th>Apart, whichever way</th></tr></thead><tbody>${rows
    .map(
      (b) =>
        `<tr><td class="lbl">${esc(bookName(b.book))}</td><td>${num(b.games)}</td><td>${num(b.prices)}<small>${num(b.stream)} by the stream</small></td><td>${b.gapMs === null ? "not measured" : wait(b.gapMs)}</td><td>${pct(b.onBoardShare)}</td><td>${b.marginCents === null ? "n/a" : `${num(b.marginCents, 2)}¢`}</td><td>${b.waysApartCents === null ? "n/a" : `${num(b.waysApartCents, 2)}¢`}</td><td>${signed(b.vsVenuesCents)}</td><td>${b.vsVenuesAbsCents === null ? "n/a" : `${num(b.vsVenuesAbsCents, 2)}¢`}</td></tr>`,
    )
    .join("")}</tbody></table></div>
<h3>Who moved first, the books included</h3>
<p class="dim">Each jump of ${esc(jumps)}, with each book timed by the first thing it said of the move. A book that kept the game on its board: where its price, margin out, went past halfway of its own move and stayed, its move measured from the moment the venues' is. A book that took the game off its board for the move: the moment it came off, which is before it has a new price to give. How long it then stayed off is given apart. A book off its board when a jump's window ends, or just after, is waited for, and its move is taken to the price it comes back with; a spell that began long before the first venue moved was for something else and is counted apart. A book's time is when the feed brought it here, late by the feed's reading of the book and never early, so a book ahead is ahead by at least what is shown, and a book behind by less than the feed's reading of it may not have been behind. A book is first of a venue only when its first word came before the venue began to move (its middle a cent the jump's way and staying there), not before the venue was past halfway: a venue that hears first and moves in steps is past halfway late. A venue that went the other way first had not begun: first means first toward the price the move ended at. A venue is first of a book when it was ahead at both ends: it began before the book began, and was past halfway before the book's first word. A quote pulled wide (both its sides gone apart by more than a cent) is not a venue's move; one side taken away with the other left within a cent is. When two jumps the same way come back to back and a book had not made the first, its move in the second may be its late answer to the first: it is counted as owing the move before, and is not timed.</p>
<div class="tbl"><table><thead><tr><th>Book</th><th>Jumps it was priced across</th><th>It made</th><th>With its first word timed</th><th>Before any venue began to move</th><th>By more than that venue's read gap</th><th>Its first word less the first venue's time</th><th>Came off its board for the move</th><th>That, less the first venue's time</th><th>Before any venue began to move</th><th>Then off its board for</th><th>Off its board already, for something else</th><th>Owing the move before, not timed</th></tr></thead><tbody>${rows
    .map(
      (b) =>
        `<tr><td class="lbl">${esc(bookName(b.book))}</td><td>${num(b.jumps.seen)}</td><td>${num(b.jumps.made)}</td><td>${num(b.jumps.timed)}${b.jumps.timed > 0 && b.jumps.timed < FAIR_FEW_FILLS ? `<small>too few to read</small>` : ""}</td><td>${num(b.jumps.first)}</td><td>${num(b.jumps.firstClear)}</td><td>${b.jumps.behindFirstMs === null ? "n/a" : `${b.jumps.behindFirstMs < 0 ? "ahead by " : "behind by "}${wait(Math.abs(b.jumps.behindFirstMs))}`}</td><td>${num(b.jumps.offTimed)}</td><td>${b.jumps.offBehindFirstMs === null ? "n/a" : `${b.jumps.offBehindFirstMs < 0 ? "ahead by " : "behind by "}${wait(Math.abs(b.jumps.offBehindFirstMs))}`}</td><td>${num(b.jumps.offFirst)}${b.jumps.offAheadMs === null ? "" : `<small>by ${wait(b.jumps.offAheadMs)}</small>`}</td><td>${b.jumps.offForMs === null ? "n/a" : wait(b.jumps.offForMs)}</td><td>${num(b.jumps.offAlready)}</td><td>${num(b.jumps.owed)}</td></tr>`,
    )
    .join("")}</tbody></table></div>
${
  pairs.length
    ? `<div class="tbl"><table><thead><tr><th>Book and venue</th><th>Jumps both made, the book's first word timed</th><th>The book first: before the venue began to move, by more than its read gap</th><th>The venue first: it began before the book began and was past halfway before the book's first word, each by more than the feed's reading of the book</th><th>Too close to call</th><th>Middle wait of the venue after the book's first word</th></tr></thead><tbody>${pairs
        .map((p) => `<tr><td class="lbl">${esc(bookName(p.book))} and ${esc(venue(p.venue))}</td><td>${num(p.both)}${p.both < FAIR_FEW_FILLS ? `<small>too few to read</small>` : ""}</td><td>${num(p.bookFirst)}</td><td>${num(p.venueFirst)}</td><td>${num(p.tooClose)}</td><td>${p.venueBehindMs === null ? "n/a" : `${p.venueBehindMs < 0 ? "−" : ""}${wait(Math.abs(p.venueBehindMs))}`}</td></tr>`)
        .join("")}</tbody></table></div>`
    : `<p class="dim">No jump yet that a book and a venue an order can be placed on both made.</p>`
}
<h3>Off the board</h3>
<p class="dim">A book takes a game off its board when something is happening and puts it back at the new price. It does not say which way, so it is no signal to buy; it is a reason to pull an order that is resting. Each venue's column: of the spells it was read across, how many it had already moved a cent or more in the ${num(sec)} seconds before, how many it moved in the ${num(sec)} seconds after, and how often it moves that far in any ${num(sec)} seconds in play.</p>
${
  offs.length
    ? `<div class="tbl"><table><thead><tr><th>Book</th><th>Spells in play</th><th>Middle length</th><th>Came back a cent or more from where it left</th><th>The venues an order can be placed on</th></tr></thead><tbody>${offs
        .map(
          (b) =>
            `<tr><td class="lbl">${esc(bookName(b.book))}</td><td>${num(b.off.count)}</td><td>${wait(b.off.lifeMs)}</td><td>${num(b.off.cameBackMoved)} of ${num(b.off.cameBack)}</td><td style="white-space:normal">${b.off.venues.map((v) => `${esc(venue(v.venue))}: moved before ${num(v.movedBefore)} of ${num(v.known)}, after ${num(v.movedAfter)} of ${num(v.known)}, in any such window ${pct(v.usualShare)}`).join(" · ") || "none read across them"}</td></tr>`,
        )
        .join("")}</tbody></table></div>`
    : `<p class="dim">No book took a game off its board in play in this window.</p>`
}`;
}

function wayTable(rows: FairRow[], few: boolean): string {
  if (!rows.length) return "";
  const horizons = rows[0].at.map((a) => a.horizonMs);
  const at10 = Math.min(1, horizons.length - 1);
  return `<div class="tbl"><table><thead><tr><th>The price it is set against</th><th>Games</th><th>Moments</th>${horizons.map((h) => `<th>Share of the distance covered in ${h / 1000} s</th>`).join("")}<th>Moments a cent or more apart</th><th>Then moved toward it in ${horizons[at10] / 1000} s</th></tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr><td class="lbl">${esc(source(r.source))}</td><td>${num(r.games)}${few ? `<small>too few to read</small>` : ""}</td><td>${num(r.at[at10]?.moments ?? 0)}</td>${r.at.map((a) => `<td>${a.closed === null ? "n/a" : `${num(a.closed * 100)}%`}${giveOrTake(a.closedSe === null ? null : a.closedSe * 100, "%")}</td>`).join("")}<td>${num(r.at[at10]?.apart ?? 0)}</td><td>${signed(r.at[at10]?.towardCents ?? null)}${giveOrTake(r.at[at10]?.towardSe ?? null, "¢")}</td></tr>`,
    )
    .join("")}</tbody></table></div>`;
}

/** Section: the fair price, tested. `signals`: where the page it is on says the signal rule. */
export function fairSection(f: PlayFairSum | undefined, signals = "section 4"): string {
  if (!f || !f.games || !f.rules) return `<p class="dim">No game in this window has been tested yet.</p>`;
  const few = f.games < FAIR_FEW_GAMES;
  const targets = [...new Set(f.rows.filter((r) => !r.target.startsWith("book:")).map((r) => r.target))];
  const isWay = (s: string): boolean => (FAIR_WAYS as readonly string[]).includes(s);
  const perTarget = targets
    .map((t) => {
      const play = f.rows.filter((r) => r.target === t && r.phase === "play");
      const before = f.rows.filter((r) => r.target === t && r.phase === "before");
      return `<h3>${esc(venue(t))}'s price, in play</h3>
${play.length ? `${wayTable(play.filter((r) => isWay(r.source)), few)}<p class="dim">The same test on one price at a time, which is who it follows:</p>${wayTable(play.filter((r) => !isWay(r.source)), few)}` : `<p class="dim">No moment in play yet.</p>`}
${before.length ? `<h3>${esc(venue(t))}'s price, before the start</h3>${wayTable(before.filter((r) => isWay(r.source)), few)}` : ""}`;
    })
    .join("");
  const round = f.rows.filter((r) => r.target.startsWith("book:") && r.phase === "play");
  const turned = round.length ? `<h3>The test turned round: ${esc(bookName(round[0].target.slice(5)))}'s price as the one that moves</h3>${wayTable(round, few)}` : "";
  const delays = f.rules.delaysMs;
  const marks = f.rules.markHorizonsMs;
  const d0 = 0;
  const d1 = Math.max(0, delays.findIndex((d) => d >= 1000));
  const h10 = Math.min(1, marks.length - 1);
  const h60 = marks.length - 1;
  const late = (ms: number): string => (ms === 0 ? "at once" : ms < 1000 ? `${num(ms)} ms late` : `${num(ms / 1000, 1)} s late`);
  const cell = (t: PlayFairSum["trades"][number], d: number): string => {
    const row = t.byDelay[d];
    if (!row || !row.known) return `<td>not known</td><td>n/a</td><td>n/a</td>`;
    return `<td>${num(row.filled)} of ${num(row.known)}${row.filled > 0 && row.filled < FAIR_FEW_FILLS ? `<small>too few to read</small>` : ""}</td><td>${signed(row.toFairCents[h10] ?? null)}${giveOrTake(row.toFairSe[h10] ?? null, "¢")}</td><td>${signed(row.toExitCents[h60] ?? null)}${giveOrTake(row.toExitSe[h60] ?? null, "¢")}</td>`;
  };
  const kindWords: Record<string, string> = { stale: "stale: the offer stayed", moved: "moved: the offer came down", level: "level: neither moved" };
  const trades = f.trades.length
    ? `<div class="tbl"><table><thead><tr><th>Fair price</th><th>Kind</th><th>Signals</th><th colspan="3">An order ${late(delays[d0] ?? 0)}</th><th colspan="3">An order ${late(delays[d1] ?? 0)}</th><th>Held to the result</th></tr><tr><th></th><th></th><th></th>${[0, 1].map(() => `<th>Still there</th><th>${(marks[h10] ?? 0) / 1000} s after, against every venue's middle</th><th>${(marks[h60] ?? 0) / 1000} s after, to leave on its own bid</th>`).join("")}<th></th></tr></thead><tbody>${f.trades
        .map((t) => `<tr><td class="lbl">${esc(source(t.source))}</td><td>${esc(kindWords[t.kind] ?? t.kind)}</td><td>${num(t.count)}</td>${cell(t, d0)}${cell(t, d1)}<td>${t.result.count ? `${signed(t.result.meanCents)}${giveOrTake(t.result.seCents, "¢")}<small>${num(t.result.count)} in games that are over</small>` : "n/a"}</td></tr>`)
        .join("")}</tbody></table></div>`
    : `<p class="dim">No way raised a signal on a venue an order can be placed on.</p>`;
  const results = f.results.filter((r) => r.games > 0);
  const resultTable = results.length
    ? `<div class="tbl"><table><thead><tr><th>Venue</th><th>The price</th><th>Games that are over</th><th>Its squared miss</th><th>The venue's own middle's</th><th>The price's less the venue's</th></tr></thead><tbody>${results
        .map((r) => `<tr><td class="lbl">${esc(venue(r.target))}</td><td>${esc(source(r.source))}</td><td>${num(r.games)}${r.games < FAIR_FEW_RESULTS ? `<small>too few to read</small>` : ""}</td><td>${r.way === null ? "n/a" : num(r.way, 4)}</td><td>${r.own === null ? "n/a" : num(r.own, 4)}</td><td>${r.less === null ? "n/a" : `${r.less > 0 ? "+" : r.less < 0 ? "−" : ""}${num(Math.abs(r.less), 5)}`}${r.lessSe === null ? "" : ` <small style="display:inline">± ${num(r.lessSe, 5)}</small>`}</td></tr>`)
        .join("")}</tbody></table></div>`
    : `<p class="dim">No game tested is over yet, so there is no result to set a price against.</p>`;
  return `<p>The live engine calls an offer cheap when it is under the middle of the other venues' middles. That is one way of saying what a club is worth; these are the others, each set against what the venue's own price did next. <b>${num(f.games)}</b> game${f.games === 1 ? "" : "s"}, a moment every ${num(f.rules.stepMs / 1000)} s: ${num(f.moments.play)} in play and ${num(f.moments.before)} before the start.</p>
${f.reading.length ? `<ul>${f.reading.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>` : ""}
<p class="dim">The share of the distance covered: how much of the way from the venue's own middle to the price named its middle went in that time, worked inside each game. A price that leads the venue has a high share. Then, over the moments the two stood ${num(f.rules.towardCents, 1)}¢ or more apart, how far the venue's middle moved toward the price: the worth of knowing it, with no fee in it. Every give or take is worked game by game, since moments a second apart are not separate evidence.</p>
${perTarget}
${turned}
<h3>The same as a trade</h3>
<p class="dim">The signal rule of ${esc(signals)} with each way as the fair price, on the venues an order can be placed on: an offer ${num(f.rules.signalCents, 1)}¢ or more under it after the fee, filled only if still there when the order arrives.</p>
${trades}
<h3>Against how the game ended</h3>
<p class="dim">The square of each price less the result, in play, beside the venue's own middle's at the same moments: lower is better. One game is one coin; this says little under some hundreds of games.</p>
${resultTable}`;
}
